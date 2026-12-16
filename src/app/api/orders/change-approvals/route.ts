import { NextRequest, NextResponse } from "next/server";
import { withTenantScope, requirePermission } from "@/lib/auth";
import { PERMISSIONS } from "@/lib/permissions";
import { resolveActiveLocation } from "@/lib/setup-state";
import { listOrderChangeApprovals } from "@/lib/order-approval-service";
import { isManagerRole } from "@/lib/order-controls";
import {
  isOrderChangeApprovalStatus,
  orderChangeApprovalErrorMessage,
  type OrderChangeApprovalStatus,
} from "@/lib/order-change-approvals";

const isUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());

export const dynamic = "force-dynamic";

/**
 * POS #1461 — the branch's order-change approval queue. Visible to every
 * member who can read orders (a blocked waiter sees their pending request; a
 * manager sees everything waiting in this branch). Tenant and branch come
 * from the session and active location, never from the query string.
 */
export const GET = withTenantScope(async (request: NextRequest) => {
  const { session, error } = await requirePermission(PERMISSIONS.ordersView);
  if (error) return error;
  const location = await resolveActiveLocation(session);
  if (!location) return NextResponse.json({ error: "no_location" }, { status: 409 });

  const params = new URL(request.url).searchParams;
  const rawStatus = params.get("status");
  let status: OrderChangeApprovalStatus | "all" = "pending";
  if (rawStatus === "all") status = "all";
  else if (rawStatus) {
    if (!isOrderChangeApprovalStatus(rawStatus)) {
      return NextResponse.json(
        { error: "invalid_approval_status", message: orderChangeApprovalErrorMessage("invalid_approval_status") },
        { status: 400 },
      );
    }
    status = rawStatus;
  }
  const rawOrderId = params.get("orderId");
  if (rawOrderId && !isUuid(rawOrderId)) {
    return NextResponse.json({ error: "invalid_order_id" }, { status: 400 });
  }
  const rawLimit = Number(params.get("limit") ?? 50);
  const limit = Number.isFinite(rawLimit) ? rawLimit : 50;

  try {
    const approvals = await listOrderChangeApprovals({
      businessId: session.businessId,
      locationId: location.id,
      actor: { userId: session.sub, role: session.role },
      status,
      orderId: rawOrderId,
      limit,
    });
    return NextResponse.json({
      approvals,
      pendingCount: approvals.filter((row) => row.status === "pending").length,
      timeZone: location.timezone,
      viewer: {
        userId: session.sub,
        role: session.role,
        canApprove: isManagerRole(session.role),
      },
    });
  } catch (caught) {
    console.error("order change approval list failed:", caught);
    return NextResponse.json(
      { error: "order_approvals_load_failed", message: orderChangeApprovalErrorMessage("order_approvals_load_failed") },
      { status: 500 },
    );
  }
});
