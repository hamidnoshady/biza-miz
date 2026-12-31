import { NextResponse } from "next/server";
import { requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { parseSafeIntInput } from "@/lib/platform-money";
import { isPlanTermMonths, type QuoteCoupon } from "@/lib/billing/quote/plan-quote";
import { runCommercialSimulation } from "@/lib/billing/quote/commercial-simulator";
import { isServiceKey, isServiceKind } from "@/lib/service-activation/catalog";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

/**
 * #1379 — read-only canonical commercial simulator.
 *
 * POST only because the inputs are structured objects, not because anything is
 * written. The guard is `billing.view` (the read half of the billing console)
 * and the handler only calls the simulator's read-only composition.
 */
export const POST = withPlatformScope(async (req: Request) => {
  const { error } = await requirePlatformCapability("billing.view");
  if (error) return error;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return bad("bad_request");

  if (body.mode === "plan") {
    const planKey = typeof body.planKey === "string" ? body.planKey.trim() : "";
    if (!planKey || planKey.length > 128) return bad("invalid_plan");
    if (!isPlanTermMonths(body.termMonths)) return bad("invalid_term");

    let policyVersion = 0;
    if (body.policyVersion !== undefined && body.policyVersion !== null && body.policyVersion !== "") {
      const parsed = parseSafeIntInput(body.policyVersion, { min: 0, max: 1_000_000 });
      if (parsed === null) return bad("invalid_policy_version");
      policyVersion = parsed;
    }

    let coupon: QuoteCoupon | null = null;
    if (body.coupon !== undefined && body.coupon !== null) {
      const raw = body.coupon;
      if (typeof raw !== "object" || Array.isArray(raw)) return bad("invalid_coupon");
      const row = raw as Record<string, unknown>;
      const code = typeof row.code === "string" ? row.code.trim() : "";
      const kind = row.kind === "percent" || row.kind === "fixed" ? row.kind : null;
      const value = parseSafeIntInput(row.value, {
        min: 1,
        max: kind === "percent" ? 10_000 : Number.MAX_SAFE_INTEGER,
      });
      if (!code || code.length > 64 || !kind || value === null) return bad("invalid_coupon");
      coupon = { code, kind, value };
    }

    let couponCode: string | undefined;
    let businessId: string | undefined;
    if (body.couponCode !== undefined && body.couponCode !== null && body.couponCode !== "") {
      if (typeof body.couponCode !== "string") return bad("invalid_coupon");
      const code = body.couponCode.trim();
      if (coupon) return bad("invalid_coupon");
      if (!code || code.length > 64) return bad("invalid_coupon");
      const business = typeof body.businessId === "string" ? body.businessId.trim() : "";
      if (!UUID_PATTERN.test(business)) return bad("invalid_business");
      couponCode = code;
      businessId = business;
    }

    const simulation = await runCommercialSimulation({
      mode: "plan",
      planKey,
      termMonths: body.termMonths,
      policyVersion,
      coupon,
      ...(couponCode ? { couponCode, businessId } : {}),
    });
    return NextResponse.json({ simulation });
  }

  if (body.mode === "payg") {
    const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
    if (!UUID_PATTERN.test(businessId)) return bad("invalid_business");
    const meterKey = typeof body.meterKey === "string" ? body.meterKey.trim() : "";
    if (!meterKey || meterKey.length > 128) return bad("invalid_meter");
    const quantity = parseSafeIntInput(body.quantity, { min: 0 });
    if (quantity === null) return bad("invalid_quantity");
    const capabilityKey =
      typeof body.capabilityKey === "string" && body.capabilityKey.trim()
        ? body.capabilityKey.trim()
        : undefined;

    const simulation = await runCommercialSimulation({
      mode: "payg",
      businessId,
      meterKey,
      quantity,
      capabilityKey,
    });
    return NextResponse.json({ simulation });
  }

  if (body.mode === "hybrid") {
    const businessId = typeof body.businessId === "string" ? body.businessId.trim() : "";
    if (!UUID_PATTERN.test(businessId)) return bad("invalid_business");
    const kind = isServiceKind(body.kind) ? body.kind : null;
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!kind || !isServiceKey(kind, key)) return bad("invalid_service");
    const seconds = parseSafeIntInput(body.seconds, { min: 0 });
    if (seconds === null) return bad("invalid_seconds");

    const simulation = await runCommercialSimulation({
      mode: "hybrid",
      businessId,
      identity: { kind, key },
      seconds,
    });
    return NextResponse.json({ simulation });
  }

  return bad("invalid_mode");
});
