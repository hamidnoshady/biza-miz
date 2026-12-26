import { describe, expect, it } from "vitest";
import { claimSpecialChunkReload, specialChunkRecoveryPath } from "./special-v20-chunk-recovery";

const observed = new Error("Loading chunk 42561 failed.\n(error: /_next/static/chunks/42561.2965e59a0ce23c09.js)");

function createStorage() {
  const values = new Map<string, string>();
  return () => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  });
}

describe("Special V20 chunk recovery", () => {
  it("recognizes the staging error at the affected pages and dashboard entry only", () => {
    expect(specialChunkRecoveryPath("/accounting/jewelry/", observed)).toBe("/accounting/jewelry");
    expect(specialChunkRecoveryPath("/accounting/cosmetics", observed)).toBe("/accounting/cosmetics");
    expect(specialChunkRecoveryPath("/dashboard", observed)).toBe("/dashboard");
    expect(specialChunkRecoveryPath("/accounting/pos", observed)).toBeNull();
    expect(specialChunkRecoveryPath("/login", observed)).toBeNull();
    expect(specialChunkRecoveryPath("/accounting/jewelry", new Error("Failed to fetch"))).toBeNull();
  });

  it("allows cheque chunk recovery only once per minute", () => {
    const tab = createStorage();
    const path = "/accounting/cheques";
    expect(specialChunkRecoveryPath(path, observed)).toBe(path);
    expect(specialChunkRecoveryPath(path, new Error("Failed to fetch"))).toBeNull();
    expect(claimSpecialChunkReload(path, tab, 100)).toBe("reload");
    expect(claimSpecialChunkReload(path, tab, 60_099)).toBe("cooldown");
    expect(claimSpecialChunkReload(path, tab, 60_100)).toBe("reload");
  });

  it("limits retries across remounts but leaves other routes and tabs independent", () => {
    const tab = createStorage();
    const path = "/accounting/jewelry";
    expect(claimSpecialChunkReload(path, tab, 100)).toBe("reload");
    expect(claimSpecialChunkReload(path, tab, 101)).toBe("cooldown");
    expect(claimSpecialChunkReload("/accounting/cosmetics", tab, 101)).toBe("reload");
    expect(claimSpecialChunkReload(path, createStorage(), 101)).toBe("reload");
    expect(claimSpecialChunkReload(path, tab, 60_100)).toBe("reload");
  });

  it("leaves ordinary errors alone and refuses to reload if the guard cannot be saved", () => {
    const unavailable = () => { throw new Error("Storage denied"); };
    expect(claimSpecialChunkReload(null, unavailable)).toBe("not-applicable");
    expect(claimSpecialChunkReload("/dashboard", unavailable)).toBe("storage-unavailable");
    expect(claimSpecialChunkReload("/dashboard", () => ({ getItem: () => null, setItem: unavailable }))).toBe("storage-unavailable");
  });
});
