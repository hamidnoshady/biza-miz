import { NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { readCommercialSettings } from "@/lib/billing/runtime";
import { listCreditPackages } from "@/lib/wallet-service";

/** Active top-up packages offered to the business on the billing page. */
export const GET = withTenantScope(async () => {
  const { error } = await requirePermission(PERMISSIONS.billingView);
  if (error) return error;
  const [packages, settings] = await Promise.all([listCreditPackages(true), readCommercialSettings()]);
  return NextResponse.json({ packages, minimumTopUpRial: Number(settings.minimum_top_up_rial ?? 100_000) });
});
