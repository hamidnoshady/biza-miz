"use client";

/**
 * `/growth/torob/[shopId]` — retained export for the route page.
 *
 * Issue #1755 replaced the old single-scroll publication screen with the
 * approved tabbed workspace; the route keeps the same `TorobShopDetail` name
 * and permission contract, and the implementation lives in
 * `torob-workspace.tsx`.
 */

import { TorobWorkspace } from "./torob-workspace";

export function TorobShopDetail({ shopId, canConfigure }: { shopId: string; canConfigure: boolean }) {
  return <TorobWorkspace shopId={shopId} canConfigure={canConfigure} />;
}
