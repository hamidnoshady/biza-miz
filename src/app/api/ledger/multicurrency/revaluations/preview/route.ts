import { NextRequest, NextResponse } from "next/server";
import { requirePermission, withTenantScope } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { MulticurrencyError, previewFxRevaluation } from "@/lib/multicurrency-service";
import { revaluationScopeError } from "../access";

/**
 * The revaluation confirmation screen's preview: exactly what a run for this
 * currency and as-of date WOULD post — per-account restatement lines, gains
 * and losses — without posting it. The run itself is POST /revaluations; the
 * preview never writes.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, membership, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;
  const scopeError = await revaluationScopeError(session, membership);
  if (scopeError) return scopeError;

  const url = new URL(request.url);
  const currencyCode = url.searchParams.get("currency");
  const asOf = url.searchParams.get("asOf");
  // Preview and confirmation both use the canonical as-of rate.
  if (url.searchParams.has("rateId")) {
    return NextResponse.json({ error: "stale_revaluation_preview" }, { status: 409 });
  }
  if (!currencyCode || !asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  try {
    const preview = await previewFxRevaluation({
      businessId: session.businessId,
      currencyCode,
      asOf,
      actorId: session.sub,
      rateId: null,
    });
    return NextResponse.json(preview, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    if (err instanceof MulticurrencyError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
});
