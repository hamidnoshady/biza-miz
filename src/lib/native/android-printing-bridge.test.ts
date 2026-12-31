import { describe, expect, it, vi } from "vitest";
import { createAndroidPrintingBridge } from "./android-printing-bridge";
import type { NativeRequest } from "@/components/native/native-provider";
import { NativeBridgeError } from "./bridge";
import { classifyDeliveryOutcome, type PrinterErrorCode } from "@/lib/printing/errors";

const tcp = { type: "network", ip: "192.168.1.50", port: 9100 } as const;

it.each([null, "192.168.1.50", "192.168.1.50:9101", "192.168.1.50:9100"])("requires evidence for the exact TCP endpoint (%s)", async (address) => {
  const request = vi.fn(async () => ({
    printers: address ? [{ id: `probe:${address}`, address, transport: "network_tcp", online: true }] : [],
  })) as unknown as NativeRequest;
  const result = await createAndroidPrintingBridge(request).probe(tcp);
  expect(result.reachable).toBe(address === "192.168.1.50:9100");
  expect(request).toHaveBeenCalledWith("printer.discover", expect.objectContaining({
    probeAddress: "192.168.1.50:9100", requestBluetoothPermission: false, includeBluetooth: false,
  }));
});

it.each([new NativeBridgeError("timeout"), new NativeBridgeError("channel_closed"),
  { printed: true, transport: "network_tcp", bytesSent: 2 }, { printed: true, transport: "bluetooth", bytesSent: 3 },
])("never reroutes an unconfirmed print (%j)", async (reply) => {
  const request = vi.fn(async () => { if (reply instanceof Error) throw reply; return reply; }) as unknown as NativeRequest;
  const result = await createAndroidPrintingBridge(request).sendRaw(tcp, "AQID");
  expect(classifyDeliveryOutcome({ ok: result.ok, error: result.error as PrinterErrorCode })).toBe("ambiguous");
});

it("does not write page images to a paired raw socket", async () => {
  const request = vi.fn() as NativeRequest;
  expect((await createAndroidPrintingBridge(request).sendPage!("bt:AA:BB:CC:DD:EE:FF", "AQID")).ok).toBe(false);
  expect(request).not.toHaveBeenCalled();
});

describe("createAndroidPrintingBridge", () => {
  it("lists paired Bluetooth without advertising unsupported legacy transports or prompting", async () => {
    const request = vi.fn(async () => ({
      printers: [
        {
          id: "system_print",
          name: "Android Print Manager",
          transport: "system_print" as const,
          address: null,
          paperWidthMm: 80 as const,
          online: true,
        },
        {
          id: "bt:AA:BB:CC:DD:EE:FF",
          name: "Bixolon SPP-R200III",
          transport: "bluetooth" as const,
          address: "AA:BB:CC:DD:EE:FF",
          paperWidthMm: 58 as const,
          online: true,
        },
      ],
      bluetoothPermission: "granted" as const,
    })) as unknown as NativeRequest;

    const bridge = createAndroidPrintingBridge(request);
    const res = await bridge.listWindowsPrinters();
    expect(res.ok).toBe(true);
    expect(res.printers).toEqual([
      {
        name: "bt:AA:BB:CC:DD:EE:FF",
        driver: "Bixolon SPP-R200III (bluetooth)",
        isDefault: false,
        likelyThermal: true,
      },
    ]);
    expect(request).toHaveBeenCalledWith("printer.discover", {
      requestBluetoothPermission: false,
      includeNetwork: false,
    });
  });

  it.each(["system_print", "pdf_share"])("does not report %s reachable when the Android app omits it", async (systemName) => {
    const request = vi.fn(async () => ({ printers: [], bluetoothPermission: "denied" })) as unknown as NativeRequest;
    const bridge = createAndroidPrintingBridge(request);
    await expect(bridge.probe({ type: "windows", systemName })).resolves.toEqual({ ok: true, reachable: false });
  });

  it("routes raw ESC/POS bytes to network TCP and Bluetooth printers via printer.print", async () => {
    const request = vi.fn(async (_command: string, payload: { transport: string }) => ({
      printed: true,
      transport: payload.transport,
      jobId: "job-101",
      bytesSent: 3,
    })) as unknown as NativeRequest;

    const bridge = createAndroidPrintingBridge(request);
    const networkRes = await bridge.sendRaw({ type: "network", ip: "192.168.1.50", port: 9100 }, "AQID");
    expect(networkRes.ok).toBe(true);
    expect(request).toHaveBeenCalledWith(
      "printer.print",
      expect.objectContaining({
        transport: "network_tcp",
        targetAddress: "192.168.1.50:9100",
        dataBase64: "AQID",
        delivery: "raw",
      }),
    );

    const btRes = await bridge.sendRaw({ type: "windows", systemName: "bt:AA:BB:CC:DD:EE:FF" }, "BAUG");
    expect(btRes.ok).toBe(true);
    expect(request).toHaveBeenCalledWith(
      "printer.print",
      expect.objectContaining({
        transport: "bluetooth",
        targetAddress: "bt:AA:BB:CC:DD:EE:FF",
        dataBase64: "BAUG",
        delivery: "raw",
      }),
    );
  });
});
