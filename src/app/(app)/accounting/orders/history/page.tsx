import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getBusinessIndustry, requireModuleForPage } from "@/lib/industry-guard";
import { memberAccessFor } from "@/lib/member-access";
import { PERMISSIONS } from "@/lib/permissions";
import { OrdersHistoryV19 } from "./orders-history-v19";

export default async function OrdersHistoryPage({
  searchParams,
}: {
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

  return (
    <OrdersHistoryV19
      isCafe={industry === "food_service"}
      canReviewShifts={permissions.has(PERMISSIONS.reportsView)}
      initialOrderId={order ?? null}
      permissions={{
        canEdit: permissions.has(PERMISSIONS.ordersCreate),
        canTakePayment: permissions.has(PERMISSIONS.paymentsTake),
        canAmendClosed: permissions.has(PERMISSIONS.ordersAmendClosed),
        canRefund: permissions.has(PERMISSIONS.paymentsRefund),
        canDiscount: permissions.has(PERMISSIONS.ordersDiscount),
        canVoid: permissions.has(PERMISSIONS.ordersVoid),
        canVoidItem: permissions.has(PERMISSIONS.ordersVoidItem),
      }}
    />
  );
}
