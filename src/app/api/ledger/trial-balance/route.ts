import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { isValidIsoDate } from "@/lib/iso-date";
import { isUuid } from "@/lib/uuid";
import { getTrialBalance } from "@/lib/ledger-reports-service";
import { parseDimensionFilter } from "@/lib/accounting-dimensions";
import { parseLedgerBalanceScope } from "@/lib/ledger-hierarchy";
import { accessibleLocationIdsForUserIncludingInactive } from "@/lib/setup-state";

/**
 * Period-scoped trial balance. A caller must name either an inclusive custom
 * period (`dateFrom` + `dateTo`) or a compact closing date (`asOf`); an
 * accidental no-filter request must never mean "all time".
 *
 * Issue #1319: `?scope=direct|consolidated` selects whether a parent account
 * reports only its own postings (`direct`, the default) or its own plus every
 * descendant's (`consolidated`). Optional `locationId` / `projectId` narrow the
 * same ledger lines.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;

  const params = request.nextUrl.searchParams;
  const dateFrom = params.get("dateFrom");
  const dateTo = params.get("dateTo");
  const asOf = params.get("asOf");
  const hasPeriod = dateFrom !== null || dateTo !== null;

  if (
    (asOf !== null && (hasPeriod || !isValidIsoDate(asOf))) ||
    (asOf === null &&
      (dateFrom === null || dateTo === null || !isValidIsoDate(dateFrom) || !isValidIsoDate(dateTo)))
  ) {
    return NextResponse.json({ error: "invalid_report_scope" }, { status: 400 });
  }
  if (dateFrom !== null && dateTo !== null && dateFrom > dateTo) {
    return NextResponse.json({ error: "invalid_date_range" }, { status: 400 });
  }
  // Issue #1319: absent means direct — existing callers keep their semantics.
  const scope = parseLedgerBalanceScope(params.get("scope"));
  if (!scope) return NextResponse.json({ error: "invalid_scope" }, { status: 400 });
  // Issue #868: `?dimension=cost_center&value=<id|unassigned>` restricts the
  // whole report to one value of one kind. Absent means the whole ledger.
  const dimension = parseDimensionFilter(params.get("dimension"), params.get("value"));
  if (!dimension.ok) return NextResponse.json({ error: "invalid_dimension" }, { status: 400 });

  const locationId = params.get("locationId") ?? undefined;
  if (locationId !== undefined) {
    if (!isUuid(locationId)) return NextResponse.json({ error: "invalid_location" }, { status: 400 });
    const allowed = await accessibleLocationIdsForUserIncludingInactive(session.businessId, session.sub);
    if (!allowed.includes(locationId)) {
      return NextResponse.json({ error: "location_not_permitted" }, { status: 403 });
    }
  }
  const projectId = params.get("projectId") ?? undefined;
  if (projectId !== undefined && !isUuid(projectId)) {
    return NextResponse.json({ error: "invalid_project" }, { status: 400 });
  }

  try {
    const report = await getTrialBalance(
      session.businessId,
      {
        ...(asOf !== null ? { asOf } : { dateFrom: dateFrom!, dateTo: dateTo! }),
        ...(dimension.filter ? { dimension: dimension.filter } : {}),
        ...(params.get("scope") !== null ? { scope } : {}),
        ...(locationId ? { locationId } : {}),
        ...(projectId ? { projectId } : {}),
      },
    );
    return NextResponse.json(report);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "invalid_trial_balance_scope") {
      return NextResponse.json({ error: "invalid_report_scope" }, { status: 400 });
    }
    if (cause instanceof Error && cause.message === "invalid_project") {
      return NextResponse.json({ error: "invalid_project" }, { status: 400 });
    }
    if (cause instanceof Error && cause.message === "invalid_location") {
      return NextResponse.json({ error: "invalid_location" }, { status: 400 });
    }
    throw cause;
  }
});
