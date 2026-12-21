import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { getBusinessIndustry, requireModuleForPage } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { canUsePos, PERMISSIONS } from "@/lib/permissions";
import { industryProfile } from "@/lib/industry-profile";
import { getBusinessVatPercent } from "@/lib/vat-policy-service";
import { readPosUiSettings } from "@/lib/pos-ui-settings";
import { parsePosDiscountPresets } from "@/lib/pos-discount-presets";
import { getSetting, SETTING_KEYS } from "@/lib/settings";
import { PosV19 } from "./pos-v19";

/**
 * The one public selling screen.
 *
 * Both hospitality and every retail/service trade enter through
 * `/accounting/pos`; the industry decides the catalogue and the invoice line
 * kind, never a second public route. The old café ticket screen and the
 * separate retail invoice screen were two presentations of the same sale and
 * have been replaced by this one component.
 */
export default async function PosPage({
  searchParams,
}: {
  /** `?table=<id>` starts a hospitality sale already seated at that table. */
  searchParams: Promise<{ table?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  await requireModuleForPage(session.businessId, "pos");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set<string>();
  if (!canUsePos(permissions)) redirect("/accounting");

  const { table } = await searchParams;
  // Every DB read runs inside an explicit `withTenant` scope: `getSession()`
  // uses AsyncLocalStorage.enterWith(), which can be lost when background work
  // interleaves under RLS (see src/lib/auth.ts), silently returning null/defaults.
  const tenantScope = { locationId: session.locationId, userId: session.sub };
  const { industry, defaultVatPercent, uiSettings, rawDiscountPresets } = await withTenant(
    session.businessId,
    async () => {
      const resolvedIndustry = (await getBusinessIndustry(session.businessId)) ?? "food_service";
      const [vatPercent, posUi, rawPresets] = await Promise.all([
        getBusinessVatPercent(session.businessId),
        readPosUiSettings(session.businessId, resolvedIndustry),
        getSetting<unknown>(session.businessId, SETTING_KEYS.posDiscountPresets),
      ]);
      return {
        industry: resolvedIndustry,
        defaultVatPercent: vatPercent,
        uiSettings: posUi,
        rawDiscountPresets: rawPresets,
      };
    },
    tenantScope,
  );
  const discountPresets = parsePosDiscountPresets(rawDiscountPresets);
  const profile = industryProfile(industry);

  return (
    <PosV19
      industry={industry}
      isCafe={profile.salesModel === "order_ticket"}
      initialTableId={table ?? null}
      uiSettings={uiSettings}
      defaultVatPercent={defaultVatPercent}
      canDiscount={permissions.has(PERMISSIONS.ordersDiscount)}
      discountPresets={discountPresets}
      canManageCustomers={permissions.has(PERMISSIONS.partiesManage)}
      canManageDelivery={permissions.has(PERMISSIONS.deliveryManage)}
      goldDefaults={{
        wage: profile.retailDefaults?.goldMakingChargePercent ?? 7,
        profit: profile.retailDefaults?.goldProfitPercent ?? 7,
      }}
    />
  );
}
