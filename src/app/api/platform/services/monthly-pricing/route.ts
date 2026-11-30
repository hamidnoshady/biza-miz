import { NextRequest, NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import { isServiceKey, isServiceKind } from "@/lib/service-activation/catalog";

interface MonthlyPriceRow {
  id: string;
  version: number;
  priceRial: string | number;
  published: boolean;
  independentApp?: boolean;
  effectiveFrom: Date | string;
}

const PRICE_COLUMNS = `id, version, price_rial AS "priceRial", published, independent_app AS "independentApp",
  effective_from AS "effectiveFrom"`;

const LATEST_PRICE = `SELECT ${PRICE_COLUMNS}
  FROM service_term_offers
  WHERE service_kind = $1 AND service_key = $2 AND term_months = 1
  ORDER BY version DESC LIMIT 1`;

function serializePrice(row: MonthlyPriceRow) {
  return { ...row, priceRial: Number(row.priceRial) };
}

export const GET = withPlatformScope(async (request: NextRequest) => {
  const { error } = await requirePlatformCapability("billing.manage");
  if (error) return error;
  const kind = request.nextUrl.searchParams.get("kind");
  const key = request.nextUrl.searchParams.get("key");
  if (!isServiceKind(kind) || !key || !isServiceKey(kind, key)) {
    return NextResponse.json({ error: "unknown_service" }, { status: 404 });
  }

  const price = await withoutTenantScopeTransaction("platform", async (client) => {
    const { rows: [current] } = await client.query<MonthlyPriceRow>(
      LATEST_PRICE,
      [kind, key],
    );
    return current ? serializePrice(current) : null;
  });
  return NextResponse.json({ price });
});

export const POST = withPlatformScope(async (request: NextRequest) => {
  const { session, error } = await requirePlatformCapability("billing.manage");
  if (error) return error;
  const recentError = requireRecentAuth(session);
  if (recentError) return recentError;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const { kind, key, priceRial, expectedVersion, published } = body as Record<string, unknown>;
  if (!isServiceKind(kind) || typeof key !== "string" || !isServiceKey(kind, key)) {
    return NextResponse.json({ error: "unknown_service" }, { status: 404 });
  }
  if (
    typeof priceRial !== "number" || !Number.isSafeInteger(priceRial) || priceRial < 0 ||
    typeof expectedVersion !== "number" || !Number.isSafeInteger(expectedVersion) ||
    expectedVersion < 0 || typeof published !== "boolean"
  ) {
    return NextResponse.json({ error: "invalid_monthly_price" }, { status: 400 });
  }

  const result = await withoutTenantScopeTransaction("platform", async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1)::bigint)", [
      `service_term_offer:${kind}:${key}:1`,
    ]);
    const { rows: [current] } = await client.query<MonthlyPriceRow>(
      LATEST_PRICE,
      [kind, key],
    );
    const currentVersion = current?.version ?? 0;
    if (expectedVersion !== currentVersion) {
      return { conflict: true, currentVersion } as const;
    }

    // Capture the cutover after the lock. Both statements use exactly the same
    // instant, including PostgreSQL's microseconds.
    const { rows: [{ effectiveFrom }] } = await client.query<{ effectiveFrom: string }>(
      `SELECT clock_timestamp()::text AS "effectiveFrom"`,
    );
    const cutoff = await client.query(
      `UPDATE service_term_offers SET effective_until = $3::timestamptz
        WHERE service_kind = $1 AND service_key = $2 AND term_months = 1
          AND effective_until IS NULL AND effective_from < $3::timestamptz`,
      [kind, key, effectiveFrom],
    );
    if (current && cutoff.rowCount === 0) {
      return { conflict: true, currentVersion } as const;
    }
    const { rows: [next] } = await client.query<MonthlyPriceRow>(
      `INSERT INTO service_term_offers
         (service_kind, service_key, term_months, version, price_rial,
          published, effective_from, created_by, independent_app)
       VALUES ($1, $2, 1, $3, $4, $5, $6::timestamptz, $7, $8)
       RETURNING ${PRICE_COLUMNS}`,
      [kind, key, currentVersion + 1, priceRial, published, effectiveFrom, session.padmin, current?.independentApp === true],
    );
    await platformAudit({
      adminId: session.padmin,
      action: "service.monthly_price.publish",
      entity: "service_term_offer",
      entityId: next.id,
      payload: {
        kind,
        key,
        before: current ? serializePrice(current) : null,
        after: serializePrice(next),
      },
    }, client);
    return { conflict: false, price: serializePrice(next) } as const;
  });

  if (result.conflict) {
    return NextResponse.json(
      { error: "price_version_conflict", currentVersion: result.currentVersion },
      { status: 409 },
    );
  }
  return NextResponse.json({ price: result.price }, { status: 201 });
});
