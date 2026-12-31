/**
 * Adapter that bridges Bizamiz's canonical printing client (`src/lib/printing/client.ts`)
 * to the Android TWA `printer.discover` and `printer.print` commands (issue #884).
 *
 * By implementing `DesktopPrintingBridge`, every existing Bizamiz print flow
 * (`printSaleReceipt`, `printSaleInvoice`, `printKitchenTicket`, `printLabel`,
 * `printTemplateSample`, `testPrintDraft`) reuses the server-rendered templates,
 * routing rules, and job history without a second print template engine.
 *
 * Bluetooth permissions are requested ONLY when the user explicitly triggers
 * Bluetooth discovery (`requestBluetoothPermission: true`) or prints to a
 * `bt:` printer target.
 */
import type { DesktopDiscoveredPrinter, DesktopPrintingBridge, DesktopWindowsPrinter } from "../desktop-bridge";
import type { PrinterTarget } from "../printing/types";
import type { NativePrinterDiscoverResult, NativePrinterPrintResult, NativePrinterTransport } from "./bridge-contract";
import type { NativeRequest } from "@/components/native/native-provider";
import { NativeBridgeError } from "./bridge";

export interface AndroidPrintingBridge extends DesktopPrintingBridge {
  discoverAndroidPrinters(options?: {
    requestBluetoothPermission?: boolean;
    includeNetwork?: boolean;
  }): Promise<NativePrinterDiscoverResult>;
  printAndroidDocument(input: {
    transport: NativePrinterTransport;
    targetAddress: string | null;
    dataBase64: string;
    delivery: "raw" | "page";
    jobName?: string;
    paperWidthMm?: 58 | 80 | 210;
  }): Promise<NativePrinterPrintResult>;
}

let activeAndroidPrintingBridge: AndroidPrintingBridge | null = null;

export function getActiveAndroidPrintingBridge(): AndroidPrintingBridge | null {
  return activeAndroidPrintingBridge;
}

export function setActiveAndroidPrintingBridge(bridge: AndroidPrintingBridge | null): void {
  activeAndroidPrintingBridge = bridge;
}

function parseHostPort(address: string | null): { ip: string; port: number } | null {
  if (!address) return null;
  const idx = address.lastIndexOf(":");
  if (idx <= 0) return { ip: address, port: 9100 };
  const ip = address.slice(0, idx);
  const port = Number(address.slice(idx + 1)) || 9100;
  return { ip, port };
}

export function createAndroidPrintingBridge(request: NativeRequest): AndroidPrintingBridge {
  async function discoverAndroidPrinters(
    options: { requestBluetoothPermission?: boolean; includeNetwork?: boolean; probeAddress?: string; probeBluetoothId?: string } = {},
  ): Promise<NativePrinterDiscoverResult> {
    return request("printer.discover", {
      requestBluetoothPermission: options.requestBluetoothPermission === true,
      includeNetwork: options.includeNetwork !== false,
      ...(options.probeAddress ? { probeAddress: options.probeAddress, includeBluetooth: false } : {}),
      ...(options.probeBluetoothId ? { probeBluetoothId: options.probeBluetoothId } : {}),
    });
  }

  async function printAndroidDocument(input: {
    transport: NativePrinterTransport;
    targetAddress: string | null;
    dataBase64: string;
    delivery: "raw" | "page";
    jobName?: string;
    paperWidthMm?: 58 | 80 | 210;
  }): Promise<NativePrinterPrintResult> {
    if (input.delivery !== "raw" || (input.transport !== "network_tcp" && input.transport !== "bluetooth")) {
      throw new NativeBridgeError("unsupported_capability", "Android supports only raw TCP and paired Bluetooth printing.");
    }
    const bytes = atob(input.dataBase64).length;
    if (!bytes) throw new NativeBridgeError("invalid_payload", "The print job is empty.");
    const result = await request("printer.print", {
      transport: input.transport,
      targetAddress: input.targetAddress,
      dataBase64: input.dataBase64,
      delivery: input.delivery,
      jobName: input.jobName ?? "Bizamiz Print Job",
      paperWidthMm: input.paperWidthMm ?? 80,
    });
    if (!result.printed || result.transport !== input.transport || result.bytesSent !== bytes) {
      throw new NativeBridgeError("native_failure", "Android did not confirm the requested byte handoff.");
    }
    return result;
  }

  return {
    discoverAndroidPrinters,
    printAndroidDocument,

    async listWindowsPrinters() {
      try {
        const discovered = await discoverAndroidPrinters({
          requestBluetoothPermission: false,
          includeNetwork: false,
        });
        const printers: DesktopWindowsPrinter[] = discovered.printers
          .filter((p) => p.transport === "bluetooth")
          .map((p) => ({
            name: p.id,
            driver: `${p.name} (${p.transport})`,
            isDefault: false,
            likelyThermal: p.paperWidthMm <= 80,
          }));
        return { ok: true, printers };
      } catch (err) {
        return {
          ok: false,
          error: "print_failed",
          detail: err instanceof Error ? err.message : "android_printer_discovery_failed",
        };
      }
    },

    async discoverNetworkPrinters() {
      try {
        const discovered = await discoverAndroidPrinters({
          requestBluetoothPermission: false,
          includeNetwork: true,
        });
        const printers: DesktopDiscoveredPrinter[] = [];
        for (const p of discovered.printers) {
          if (p.transport !== "network_tcp") continue;
          const parsed = parseHostPort(p.address);
          if (!parsed) continue;
          printers.push({
            ip: parsed.ip,
            port: parsed.port,
            latencyMs: 12,
          });
        }
        return { ok: true, printers };
      } catch (err) {
        return {
          ok: false,
          error: "print_failed",
          detail: err instanceof Error ? err.message : "android_network_discovery_failed",
        };
      }
    },

    async probe(target: PrinterTarget) {
      try {
        const systemName = target.type === "windows" ? (target.systemName ?? "") : "";
        const isBluetooth = target.type === "windows" && systemName.startsWith("bt:");
        if (target.type !== "network" && !isBluetooth) return { ok: true, reachable: false };
        const expected = target.type === "network" ? `${target.ip}:${target.port}` : null;
        const discovered = await discoverAndroidPrinters({
          requestBluetoothPermission: false,
          includeNetwork: expected !== null,
          probeAddress: expected ?? undefined,
          probeBluetoothId: isBluetooth ? systemName : undefined,
        });
        const match = discovered.printers.find((p) => expected !== null
          ? p.transport === "network_tcp" && p.id === `probe:${expected}` && p.address === expected
          : p.transport === "bluetooth" && p.id === `probe:${systemName}`);
        return {
          ok: true,
          reachable: match?.online ?? false,
        };
      } catch (err) {
        return {
          ok: false,
          reachable: false,
          error: "printer_offline",
          detail: err instanceof Error ? err.message : "android_probe_failed",
        };
      }
    },

    async sendRaw(target: PrinterTarget, dataBase64: string) {
      try {
        const systemName = target.type === "windows" ? (target.systemName ?? "") : "";
        const transport: NativePrinterTransport =
          target.type === "network"
            ? "network_tcp"
            : systemName.startsWith("bt:")
              ? "bluetooth"
              : systemName === "pdf_share"
                ? "pdf_share"
                : "system_print";
        const targetAddress =
          target.type === "network" ? `${target.ip}:${target.port}` : (systemName || null);
        if (transport !== "network_tcp" && transport !== "bluetooth") {
          return { ok: false, error: "incompatible_printer", detail: "android_raw_transport_unsupported" };
        }
        await printAndroidDocument({ transport, targetAddress, dataBase64, delivery: "raw" });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof NativeBridgeError && err.code === "timeout" ? "job_timeout" : "print_failed",
          ambiguous: true,
          detail: err instanceof Error ? err.message : "android_raw_print_failed",
        };
      }
    },

    async sendPage() {
      return { ok: false, error: "page_geometry_unsupported", detail: "android_page_print_unsupported" };
    },
  };
}
