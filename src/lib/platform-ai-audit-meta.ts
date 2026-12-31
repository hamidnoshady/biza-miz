import { isIP } from "node:net";
import { clientIpFrom } from "@/lib/rate-limit";

/** Request diagnostics for platform AI audit rows, never an auth input. */
export function platformAiAuditMeta(request: Request) {
  const trustedHops = Number(process.env.TRUSTED_PROXY_HOPS ?? "1");
  const ip = clientIpFrom(request.headers, trustedHops);
  return {
    ipAddress: isIP(ip) ? ip : null,
    userAgent: request.headers.get("user-agent")?.slice(0, 1024) ?? null,
  };
}
