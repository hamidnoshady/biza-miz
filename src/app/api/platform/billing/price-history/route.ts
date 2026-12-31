import { NextResponse } from "next/server";
import { requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import {
  readPriceHistory,
  validatePriceHistoryQuery,
} from "@/lib/billing/price-history";

/**
 * #1379 — read-only current/historical price versions and an affected-business
 * preview for one canonical price target.
 *
 * Guarded by `billing.view` (the read half of the billing console). The handler
 * only performs SELECTs through `readPriceHistory`; it never publishes a price,
 * rewrites a historical row, re-rates usage or invoices, reserves a coupon,
 * activates a service or debits a wallet.
 */
export const GET = withPlatformScope(async (req: Request) => {
  const { error } = await requirePlatformCapability("billing.view");
  if (error) return error;

  const url = new URL(req.url);
  const parsed = validatePriceHistoryQuery({
    targetType: url.searchParams.get("targetType"),
    targetKey: url.searchParams.get("targetKey"),
    termMonths: url.searchParams.get("termMonths"),
  });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const result = await readPriceHistory(parsed.value);
  return NextResponse.json(result);
});
