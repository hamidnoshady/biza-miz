import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { getAccountStatement } from "@/lib/reports-service";
import { isValidIsoDate } from "@/lib/iso-date";
import { isUuid } from "@/lib/uuid";
import { parseLedgerBalanceScope } from "@/lib/ledger-hierarchy";
import { parseDimensionFilter } from "@/lib/accounting-dimensions";
import { accessibleLocationIdsForUserIncludingInactive } from "@/lib/setup-state";

interface Ctx {
  params: Promise<{ id: string }>;
}

/**
 * One account's دفتر معین/گردش حساب — opening balance, every movement in
 * the given range with a running balance, closing balance. Same read access
 * as the rest of the ledger surface (Phase 16), reached from the
 * chart-of-accounts tab rather than only via a report-line drill-down.
 *
 * Issue #1319 adds an explicit `?scope=direct|consolidated` (default `direct`,
 * preserving every existing caller) and optional branch/project/dimension
 * filters. A requested branch must be one this member may actually reach.
 */
export const GET = withTenantScope(async (request: NextRequest, ctx: Ctx) => {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;

  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "account_not_found" }, { status: 404 });

  const { searchParams } = new URL(request.url);
  const dateFrom = searchParams.get("dateFrom") ?? undefined;
  const dateTo = searchParams.get("dateTo") ?? undefined;
  if (
    (dateFrom !== undefined && !isValidIsoDate(dateFrom)) ||
    (dateTo !== undefined && !isValidIsoDate(dateTo)) ||
    (dateFrom && dateTo && dateFrom > dateTo)
  ) {
    return NextResponse.json({ error: "invalid_date_range" }, { status: 400 });
  }

  const scope = parseLedgerBalanceScope(searchParams.get("scope"));
  if (!scope) return NextResponse.json({ error: "invalid_scope" }, { status: 400 });

  const dimension = parseDimensionFilter(searchParams.get("dimension"), searchParams.get("value"));
  if (!dimension.ok) return NextResponse.json({ error: "invalid_dimension" }, { status: 400 });

  const locationId = searchParams.get("locationId") ?? undefined;
  if (locationId !== undefined) {
    if (!isUuid(locationId)) return NextResponse.json({ error: "invalid_location" }, { status: 400 });
    const allowed = await accessibleLocationIdsForUserIncludingInactive(session.businessId, session.sub);
    if (!allowed.includes(locationId)) {
      return NextResponse.json({ error: "location_not_permitted" }, { status: 403 });
    }
  }
  const projectId = searchParams.get("projectId") ?? undefined;
  if (projectId !== undefined && !isUuid(projectId)) {
    return NextResponse.json({ error: "invalid_project" }, { status: 400 });
  }

  try {
    const statement = await getAccountStatement(
      session.businessId,
      id,
      { dateFrom, dateTo, scope, locationId, projectId },
      dimension.filter,
    );
    if (!statement) return NextResponse.json({ error: "account_not_found" }, { status: 404 });
    return NextResponse.json(statement);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "invalid_project") {
      return NextResponse.json({ error: "invalid_project" }, { status: 400 });
    }
    if (cause instanceof Error && cause.message === "invalid_location") {
      return NextResponse.json({ error: "invalid_location" }, { status: 400 });
    }
    if (cause instanceof Error && cause.message === "invalid_statement_scope") {
      return NextResponse.json({ error: "invalid_scope" }, { status: 400 });
    }
    if (cause instanceof Error && cause.message === "invalid_date_range") {
      return NextResponse.json({ error: "invalid_date_range" }, { status: 400 });
    }
    throw cause;
  }
});
