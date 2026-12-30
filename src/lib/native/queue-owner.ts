import { detectNativeRuntime, NATIVE_STORAGE_KEY } from "./native-environment";

export interface QueueOwner {
  businessId: string;
  userId: string;
  sessionId: string;
  locationId: string;
  deviceId: string;
  installationId: string;
  generation: number;
}

// undefined = regular browser; null = Android registration not verified yet.
let current: QueueOwner | null | undefined;
export function queueOwner() {
  if (current !== undefined || typeof window === "undefined") return current;
  // Fail closed during the first render, before NativeProvider attaches the bridge.
  let remembered = null;
  try { remembered = window.sessionStorage.getItem(NATIVE_STORAGE_KEY); } catch { /* Storage is optional. */ }
  return detectNativeRuntime({ referrer: document.referrer, remembered }).kind === "android-twa" ? null : undefined;
}
export function setQueueOwner(owner?: QueueOwner | null) { current = owner; }

export function ownsAction(owner: ReturnType<typeof queueOwner>, row: { androidOwner?: QueueOwner }) {
  const saved = row.androidOwner;
  if (!owner || !saved) return owner === undefined && saved === undefined;
  return !!owner.sessionId && !!owner.locationId && saved.sessionId === owner.sessionId &&
    saved.locationId === owner.locationId && saved.businessId === owner.businessId && saved.userId === owner.userId &&
    saved.deviceId === owner.deviceId && saved.installationId === owner.installationId &&
    saved.generation === owner.generation;
}
