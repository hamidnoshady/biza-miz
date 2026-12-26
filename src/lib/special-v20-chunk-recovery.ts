import { isSpecialV20Pathname } from "./special-v20-shell";

const RETRY_COOLDOWN_MS = 60_000;

type RecoveryDecision = "not-applicable" | "reload" | "cooldown" | "storage-unavailable";

/** The scope includes the dashboard entry where staging saw the same failure. */
export function specialChunkRecoveryPath(pathname: string, error: { name: string; message: string }) {
  const path = pathname.replace(/\/+$/, "");
  if (path !== "/dashboard" && path !== "/accounting/cheques" && !isSpecialV20Pathname(path)) return null;
  return error.name === "ChunkLoadError" || /\bLoading chunk [\w-]+ failed\b/i.test(error.message) ? path : null;
}

/** Claim at most one user-initiated document reload per route, tab and minute. */
export function claimSpecialChunkReload(
  path: string | null,
  getStorage: () => Pick<Storage, "getItem" | "setItem">,
  now = Date.now(),
): RecoveryDecision {
  if (path === null) return "not-applicable";
  try {
    const storage = getStorage();
    const key = `bizamiz:special-chunk-retry:${path}`;
    const raw = storage.getItem(key);
    const previous = raw === null ? NaN : Number(raw);
    if (Number.isFinite(previous) && now - previous < RETRY_COOLDOWN_MS) return "cooldown";
    storage.setItem(key, String(now));
    return "reload";
  } catch {
    // Do not reload if we cannot persist the guard across the document load.
    return "storage-unavailable";
  }
}
