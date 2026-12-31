import { NextRequest, NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAudit, requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { requireRecentAuth } from "@/lib/recent-auth";
import { isServiceKey, isServiceKind } from "@/lib/service-activation/catalog";

/**
 * Versioned prepaid service offers (1, 3 and 12 calendar months).
 *
 * The route path stays `monthly-pricing` for existing console/monitoring
 * clients and the seeded one-month pilot flow; `termMonths` defaults to 1.
 * Each term is its own version stream with an independent open interval,
 * optimistic version token, advisory lock and audit payload. Publishing a new
 * version closes the previous open interval at the new instant without
 * rewriting immutable history, and only a published offer is sellable by the
 * canonical `quoteServiceTerm` pricing path.
 */
const SERVICE_TERM_MONTHS = [1, 3, 12] as const;
type ServiceTermMonths = (typeof SERVICE_TERM_MONTHS)[number];

interface MonthlyPriceRow {
  id: string;
  termMonths: number;
  version: number;
  priceRial: string | number;
  published: boolean;
  independentApp?: boolean;
  effectiveFrom: Date | string;
}

const PRICE_COLUMNS = `id, term_months AS "termMonths", version,
  price_rial AS "priceRial", published, independent_app AS "independentApp",
  effective_from AS "effectiveFrom"`;

const LATEST_PRICE = `SELECT ${PRICE_COLUMNS}
  FROM service_term_offers
  WHERE service_kind = $1 AND service_key = $2 AND term_months = $3
  ORDER BY version DESC LIMIT 1`;

/**
 * The service-level independent-app classification. The pilot seeds only a
 * one-month offer, so a new 3/12-month stream must inherit the classification
 * from an existing term offer; otherwise the canonical quote treats it as an
 * activated-service offer and refuses standalone purchase with `no_activation`.
 */
const SERVICE_INDEPENDENT_APP = `SELECT independent_app AS "independentApp"
  FROM service_term_offers
  WHERE service_kind = $1 AND service_key = $2
  ORDER BY (term_months = 1) DESC, version DESC, effective_from DESC
  LIMIT 1`;

function parseTermMonths(value: unknown): ServiceTermMonths | null {
  if (value === undefined) return 1;
  const numeric =
    typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (
    typeof numeric !== "number" ||
    !Number.isInteger(numeric) ||
    !(SERVICE_TERM_MONTHS as readonly number[]).includes(numeric)
  ) {
    return null;
  }
  return numeric as ServiceTermMonths;
}

function serializePrice(row: MonthlyPriceRow) {
  return {
    ...row,
    termMonths: Number(row.termMonths ?? 1),
    priceRial: Number(row.priceRial),
  };
}

export const GET = withPlatformScope(async (request: NextRequest) => {
  const { error } = await requirePlatformCapability("billing.manage");
  if (error) return error;
  const kind = request.nextUrl.searchParams.get("kind");
  const key = request.nextUrl.searchParams.get("key");
  if (!isServiceKind(kind) || !key || !isServiceKey(kind, key)) {
    return NextResponse.json({ error: "unknown_service" }, { status: 404 });
  }
  const termParam = request.nextUrl.searchParams.get("termMonths");
  const termMonths = parseTermMonths(termParam ?? undefined);
  if (termMonths === null) {
    return NextResponse.json({ error: "invalid_term" }, { status: 400 });
  }

  const price = await withoutTenantScopeTransaction("platform", async (client) => {
    const { rows: [current] } = await client.query<MonthlyPriceRow>(
      LATEST_PRICE,
      [kind, key, termMonths],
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
  const { kind, key, priceRial, expectedVersion, published, termMonths: rawTermMonths } =
    body as Record<string, unknown>;
  if (!isServiceKind(kind) || typeof key !== "string" || !isServiceKey(kind, key)) {
    return NextResponse.json({ error: "unknown_service" }, { status: 404 });
  }
  const termMonths =
    rawTermMonths === undefined
      ? 1
      : typeof rawTermMonths === "number"
        ? parseTermMonths(rawTermMonths)
        : null;
  if (termMonths === null) {
    return NextResponse.json({ error: "invalid_term" }, { status: 400 });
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
      `service_term_offer:${kind}:${key}:${termMonths}`,
    ]);
    const { rows: [current] } = await client.query<MonthlyPriceRow>(
      LATEST_PRICE,
      [kind, key, termMonths],
    );
    const currentVersion = current?.version ?? 0;
    if (expectedVersion !== currentVersion) {
      return { conflict: true, currentVersion } as const;
    }

    let independentApp = current?.independentApp === true;
    if (!current) {
      const { rows: [serviceOffer] } = await client.query<{ independentApp: boolean }>(
        SERVICE_INDEPENDENT_APP,
        [kind, key],
      );
      independentApp = serviceOffer?.independentApp === true;
    }

    // Capture the cutover after the lock. Both statements use exactly the same
    // instant, including PostgreSQL's microseconds.
    const { rows: [{ effectiveFrom }] } = await client.query<{ effectiveFrom: string }>(
      `SELECT clock_timestamp()::text AS "effectiveFrom"`,
    );
    const cutoff = await client.query(
      `UPDATE service_term_offers SET effective_until = $4::timestamptz
        WHERE service_kind = $1 AND service_key = $2 AND term_months = $3
          AND effective_until IS NULL AND effective_from < $4::timestamptz`,
      [kind, key, termMonths, effectiveFrom],
    );
    if (current && cutoff.rowCount === 0) {
      return { conflict: true, currentVersion } as const;
    }
    const { rows: [next] } = await client.query<MonthlyPriceRow>(
      `INSERT INTO service_term_offers
         (service_kind, service_key, term_months, version, price_rial,
          published, effective_from, created_by, independent_app)
       VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9)
       RETURNING ${PRICE_COLUMNS}`,
      [
        kind,
        key,
        termMonths,
        currentVersion + 1,
        priceRial,
        published,
        effectiveFrom,
        session.padmin,
        independentApp,
      ],
    );
    await platformAudit({
      adminId: session.padmin,
      action: termMonths === 1 ? "service.monthly_price.publish" : "service.prepaid_term.publish",
      entity: "service_term_offer",
      entityId: next.id,
      payload: {
        kind,
        key,
        termMonths,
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
