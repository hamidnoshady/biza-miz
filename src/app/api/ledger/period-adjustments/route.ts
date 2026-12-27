import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { branchAccessForSession } from "@/lib/automotive-access";
import { PERMISSIONS } from "@/lib/permissions";
import {
  createPeriodAdjustment,
  listPeriodAdjustments,
  previewPeriodAdjustment,
  PeriodAdjustmentError,
  type AdjustmentScheduleInput,
  type AdjustmentType,
  type AdjustmentScheduleStatus,
} from "@/lib/period-adjustments-service";
import {
  ADJUSTMENT_TYPES,
  ADJUSTMENT_SCHEDULE_STATUSES,
} from "@/lib/period-adjustments";

/**
 * «تسویه‌های پایان دوره» — the period-end adjustment register.
 *
 * Reading is `ledger.view` — the same door every other ledger read uses, so
 * an auditor can see what the business has scheduled. Creating a schedule is
 * `ledger.propose`: a schedule proposes recognitions, it does not post them,
 * and activation requires `ledger.post`.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;

  const typeParam = request.nextUrl.searchParams.get("type");
  const statusParam = request.nextUrl.searchParams.get("status");
  const startDateOrder = request.nextUrl.searchParams.get("startDateOrder") ?? "desc";
  if (startDateOrder !== "asc" && startDateOrder !== "desc") {
    return NextResponse.json({ error: "invalid_sort" }, { status: 400 });
  }
  const limitParam = request.nextUrl.searchParams.get("limit") ?? "50";
  const offsetParam = request.nextUrl.searchParams.get("offset") ?? "0";
  const limit = Number(limitParam);
  const offset = Number(offsetParam);
  if (!/^\d+$/.test(limitParam) || !Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
      !/^\d+$/.test(offsetParam) || !Number.isSafeInteger(offset)) {
    return NextResponse.json({ error: "invalid_pagination" }, { status: 400 });
  }

  const type =
    typeParam && (ADJUSTMENT_TYPES as readonly string[]).includes(typeParam)
      ? (typeParam as AdjustmentType)
      : null;
  const status =
    statusParam &&
    (ADJUSTMENT_SCHEDULE_STATUSES as readonly string[]).includes(statusParam)
      ? (statusParam as AdjustmentScheduleStatus)
      : null;

  const result = await listPeriodAdjustments({
    locationIds: (await branchAccessForSession(session)).allowedLocationIds,
    businessId: session.businessId,
    type,
    status,
    limit,
    offset,
    startDateOrder,
  });
  return NextResponse.json(result);
});

/**
 * Create a new period-end adjustment schedule.
 *
 * The body is the schedule input (type, name, frequency, dates, approved
 * total, resolved GL account ids). The plan is computed and returned with
 * the created schedule so the client can show the recognition preview.
 */
export const POST = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerPropose);
  if (error) return error;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  const input = body as unknown as AdjustmentScheduleInput;

  try {
    const schedule = await createPeriodAdjustment({
      businessId: session.businessId,
      input,
      createdBy: session.sub,
      idempotencyKey: request.headers.get("Idempotency-Key")?.trim() || null,
    });
    const preview = await previewPeriodAdjustment({
      businessId: session.businessId,
      input,
    });
    return NextResponse.json({ schedule, plan: preview }, { status: 201 });
  } catch (err) {
    if (err instanceof PeriodAdjustmentError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
});

/**
 * Preview a schedule's plan without creating it. The recognition preview the
 * create/edit wizard shows before the accountant commits.
 */
export const PUT = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.ledgerView);
  if (error) return error;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  try {
    const plan = await previewPeriodAdjustment({
      businessId: session.businessId,
      input: body as unknown as AdjustmentScheduleInput,
    });
    return NextResponse.json({ plan });
  } catch (err) {
    if (err instanceof PeriodAdjustmentError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
});
