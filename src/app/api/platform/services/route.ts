import { NextResponse } from "next/server";
import { requirePlatformCapability, withPlatformScope } from "@/lib/platform-auth";
import { readServiceAdminCatalogue } from "@/lib/service-activation/catalogue-view";

/**
 * The super-admin «راه‌اندازی سرویس و نرخ ساعتی» catalogue (issue #1041 §E.1):
 * every service identity with its current published tariff, its setup fee and
 * its retention policy, plus every price version for the history column.
 *
 * Read rides `billing.view` like the rest of the billing console; publishing a
 * price and editing retention are separate, separately-audited writes.
 */
export const GET = withPlatformScope(async () => {
  const { error } = await requirePlatformCapability("billing.view");
  if (error) return error;

  return NextResponse.json(await readServiceAdminCatalogue());
});
