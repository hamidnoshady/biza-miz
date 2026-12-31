// @vitest-environment jsdom

/**
 * S3 destination copy regression (#1359): the Persian labels stay aligned with
 * the media console's vocabulary, while the credential inputs keep their LTR
 * direction and stored-secret behavior unchanged.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ platformFetch: vi.fn() }));

vi.mock("@/lib/platform-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/platform-client")>();
  return { ...actual, platformFetch: mocks.platformFetch };
});

import { CapabilityContext } from "@/app/platform/_lib/capability-context";
import { BackupManager } from "./backup-manager";

const CAPABILITIES = [
  "backup.run",
  "backup.manage",
  "backup.verify",
  "backup.configure",
  "backup.share",
  "backup.peer.manage",
  "backup.restore",
] as const;

function config(hasSecretAccessKey: boolean) {
  return {
    enabled: false,
    intervalHours: 24,
    anchorTime: "03:00",
    timezone: "Asia/Tehran",
    directory: "/var/backups/platform",
    secondaryDirectory: "",
    localRetention: 7,
    encryptLocal: true,
    passphrase: "",
    hasPassphrase: true,
    servingEnabled: false,
    allowInsecurePeers: false,
    warnings: [],
    cloud: {
      enabled: true,
      endpoint: "https://s3.example.test",
      region: "ir-thr-at1",
      bucket: "platform-backups",
      prefix: "backups/",
      accessKeyId: "ACCESSKEY",
      secretAccessKey: "",
      hasSecretAccessKey,
      retention: 14,
    },
  };
}

function mockLoad(hasSecretAccessKey: boolean) {
  const data: Record<string, unknown> = {
    "/api/platform/backup/status": {
      health: {
        enabled: false,
        cloudEnabled: true,
        servingEnabled: false,
        intervalHours: 24,
        anchorTime: "03:00",
        timezone: "Asia/Tehran",
        localLastSuccessAt: null,
        localLastError: null,
        cloudLastSuccessAt: null,
        cloudLastError: null,
        alert: { level: "ok" },
        artifactsOnDisk: 0,
        newestArtifact: null,
      },
      runs: [],
      local: [],
      cloud: [],
      restores: [],
    },
    "/api/platform/backup/config": { config: config(hasSecretAccessKey) },
    "/api/platform/backup/tokens": { tokens: [], servingEnabled: false },
    "/api/platform/backup/peers": { peers: [] },
    "/api/platform/backup/restore": { confirmPhrase: "RESTORE" },
  };
  mocks.platformFetch.mockImplementation(async (url: string) => ({
    ok: true,
    status: 200,
    data: data[url] ?? {},
    code: undefined,
  }));
}

function renderManager() {
  return render(
    <CapabilityContext.Provider value={[...CAPABILITIES]}>
      <BackupManager />
    </CapabilityContext.Provider>,
  );
}

async function expandS3Fields() {
  await screen.findByText("ارسال نسخه‌ها به فضای ابری (S3)");
  const toggle = screen.getByText("ارسال نسخه‌ها به فضای ابری (S3)").closest("label")?.querySelector("input");
  expect(toggle).toBeTruthy();
  fireEvent.click(toggle!);
}

afterEach(() => cleanup());
beforeEach(() => vi.clearAllMocks());

describe("backup S3 destination copy", () => {
  it("shows Persian technical labels and preserves LTR credential inputs", async () => {
    mockLoad(false);
    renderManager();
    await expandS3Fields();

    for (const label of [
      "آدرس سرویس (Endpoint)",
      "باکت (Bucket)",
      "ناحیه (Region)",
      "کلید دسترسی (Access Key)",
      "کلید محرمانه (Secret Key)",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    for (const oldLabel of ["Endpoint", "Bucket", "Region", "Access key id", "Secret key"]) {
      expect(screen.queryByText(oldLabel)).toBeNull();
    }

    await waitFor(() => expect(screen.getByDisplayValue("https://s3.example.test")).toBeTruthy());
    const s3Inputs = [
      screen.getByDisplayValue("https://s3.example.test"),
      screen.getByDisplayValue("platform-backups"),
      screen.getByDisplayValue("ir-thr-at1"),
      screen.getByDisplayValue("backups/"),
      screen.getByDisplayValue("ACCESSKEY"),
      document.querySelector('input[type="password"]'),
    ];
    for (const input of s3Inputs) {
      expect(input?.getAttribute("dir")).toBe("ltr");
    }
  });

  it("keeps the existing-secret wording and stored-secret placeholder when a secret is already saved", async () => {
    mockLoad(true);
    renderManager();
    await expandS3Fields();

    expect(screen.getByText("کلید محرمانه (برای تغییر، نو را بنویسید)")).toBeTruthy();
    expect(screen.queryByText("Secret key (برای تغییر، نو را بنویسید)")).toBeNull();
    const secret = document.querySelector('input[type="password"]');
    expect(secret?.getAttribute("placeholder")).toBe("••••••••  (ذخیره شده)");
    expect(secret?.getAttribute("dir")).toBe("ltr");
  });
});
