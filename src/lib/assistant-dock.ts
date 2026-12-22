/**
 * Routes whose working area sits under the floating assistant at laptop width
 * (<=1366px): the dashboard chart, the POS control surface, and the order
 * history tabs/filters. On those screens the dock starts as a small corner
 * trigger instead of a centered bar over the controls.
 */
export function isDenseAssistantRoute(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return (
    normalized === "/dashboard" ||
    normalized === "/accounting/pos" ||
    normalized.startsWith("/accounting/pos/") ||
    normalized === "/accounting/orders/history" ||
    normalized.startsWith("/accounting/orders/history/")
  );
}
