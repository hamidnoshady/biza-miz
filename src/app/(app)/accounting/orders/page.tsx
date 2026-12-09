import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getBusinessIndustry, requireModuleForPage } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { canUsePos, PERMISSIONS } from "@/lib/permissions";
import { OrdersV19 } from "./orders-v19";

export default async function OrdersPage({
  searchParams,
}: {
  /** `?order=<id>` opens that order's left-edge drawer straight away. */
  searchParams: Promise<{ order?: string }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  await requireModuleForPage(session.businessId, "orders");
  const access = await memberAccessFor(session);
  const permissions = access?.permissions ?? new Set<string>();
  if (!permissions.has(PERMISSIONS.ordersView)) redirect("/accounting");

  const [industry, { order }] = await Promise.all([
    getBusinessIndustry(session.businessId),
    searchParams,
  ]);
  const isCafe = industry === "food_service";

  return (
    <OrdersV19
      isCafe={isCafe}
      canUsePos={canUsePos(permissions)}
      permissions={{
        canEdit: permissions.has(PERMISSIONS.ordersCreate),
        canTakePayment: permissions.has(PERMISSIONS.paymentsTake),
        canAmendClosed: permissions.has(PERMISSIONS.ordersAmendClosed),
        canRefund: permissions.has(PERMISSIONS.paymentsRefund),
        canDiscount: permissions.has(PERMISSIONS.ordersDiscount),
        canVoid: permissions.has(PERMISSIONS.ordersVoid),
        canVoidItem: permissions.has(PERMISSIONS.ordersVoidItem),
      }}
      initialOrderId={order ?? null}
    />
  );
}
