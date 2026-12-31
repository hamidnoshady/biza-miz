import { afterEach, describe, expect, it, vi } from "vitest";
import { platformAiAuditMeta } from "./platform-ai-audit-meta";

afterEach(() => vi.unstubAllEnvs());

const request = (headers?: HeadersInit) => new Request("https://admin.example.com", { headers });

describe("platform AI audit metadata", () => {
  it("uses the configured proxy hop and bounds the user agent", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    vi.stubEnv("TRUST_X_REAL_IP", "false");
    expect(platformAiAuditMeta(request({
      "x-forwarded-for": "203.0.113.1, 2001:db8::1",
      "x-real-ip": "203.0.113.2",
      "user-agent": "a".repeat(1025),
    }))).toEqual({ ipAddress: "2001:db8::1", userAgent: "a".repeat(1024) });
  });

  it("omits missing or malformed client IPs without rejecting the request", () => {
    expect(platformAiAuditMeta(request())).toEqual({ ipAddress: null, userAgent: null });
    expect(platformAiAuditMeta(request({ "x-forwarded-for": "not an IP", "user-agent": "Browser" })))
      .toEqual({ ipAddress: null, userAgent: "Browser" });
  });
});
