/**
 * Issue #1507 (G1) — which «ارز و تسعیر» actions this member may take, as the
 * screen draws them. Framework-free: each flag reads the same permission key
 * its API route enforces, so a hidden control and a refused request cannot
 * disagree about who is allowed.
 *
 * - `post`: rate create/void, foreign document, settlement, revaluation and
 *   reversal (`ledger.post`).
 * - `manageSettings`: switching which transaction currencies are enabled
 *   (`settings.manage`).
 * - `exportReports`: downloading a report file (`reports.export`), alongside
 *   the shared report-export route's own grants.
 */
import { PERMISSIONS } from "@/lib/permissions";

export interface MulticurrencyCapabilities {
  view: boolean;
  post: boolean;
  manageSettings: boolean;
  exportReports: boolean;
}

export function multicurrencyCapabilitiesFor(permissions: readonly string[]): MulticurrencyCapabilities {
  const has = (permission: string) => permissions.includes(permission);
  return {
    view: has(PERMISSIONS.ledgerView),
    post: has(PERMISSIONS.ledgerPost),
    manageSettings: has(PERMISSIONS.settingsManage),
    exportReports: has(PERMISSIONS.reportsExport),
  };
}
