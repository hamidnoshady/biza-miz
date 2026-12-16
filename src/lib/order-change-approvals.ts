/**
 * POS #1461 / ESH-250 — the client-safe vocabulary of the order-change
 * approval queue. No database or Node imports: the routes, services and the
 * orders UI all read the same statuses, Persian labels and messages.
 */
import type { ControlledOrderAction } from "./order-controls";

export type OrderChangeApprovalStatus = "pending" | "approved" | "rejected" | "cancelled" | "expired";

export const ORDER_CHANGE_APPROVAL_STATUSES: readonly OrderChangeApprovalStatus[] = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
  "expired",
];

export const ORDER_CHANGE_APPROVAL_STATUS_LABELS: Record<OrderChangeApprovalStatus, string> = {
  pending: "در انتظار تأیید مدیر",
  approved: "تأییدشده و اعمال‌شده",
  rejected: "ردشده",
  cancelled: "لغوشده",
  expired: "منقضی‌شده",
};

export const ORDER_CHANGE_APPROVAL_ACTION_LABELS: Record<ControlledOrderAction, string> = {
  discount: "اعمال/تغییر تخفیف",
  order_void: "ابطال کل سفارش",
  item_quantity: "تغییر تعداد قلم",
  item_change: "ویرایش قلم",
  item_void: "ابطال قلم",
};

/** The Persian next step shown to a staff member whose change was queued. */
export const ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE =
  "درخواست تأیید ثبت شد و در انتظار تأیید مدیر است. پس از تأیید مدیر، تغییر به‌طور خودکار روی سفارش اعمال می‌شود.";

/** The Persian next step for a controlled action that was refused with no request. */
export const MANAGER_APPROVAL_REQUIRED_MESSAGE =
  "این تغییر نیازمند تأیید مدیر است؛ از مدیر بخواهید آن را انجام دهد یا دسترسی «ویرایش سفارش پس از شروع آشپزخانه» را برای شما فعال کند.";

export const ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE =
  "درخواست تأیید شد و تغییر روی سفارش اعمال شد.";

export const ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE = "درخواست تغییر رد شد.";

export const ORDER_CHANGE_APPROVAL_CANCELLED_MESSAGE = "درخواست تغییر لغو شد.";

export const ORDER_CHANGE_APPROVAL_STATUS_MESSAGES: Record<OrderChangeApprovalStatus, string> = {
  pending: ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE,
  approved: ORDER_CHANGE_APPROVAL_APPROVED_MESSAGE,
  rejected: ORDER_CHANGE_APPROVAL_REJECTED_MESSAGE,
  cancelled: ORDER_CHANGE_APPROVAL_CANCELLED_MESSAGE,
  expired: "درخواست تغییر منقضی شد؛ سفارش یا قلم از زمان ثبت درخواست تغییر کرده است. درخواست تازه ثبت کنید.",
};

/** Persian messages for every refusal the approval queue can return. */
export const ORDER_CHANGE_APPROVAL_ERROR_MESSAGES: Record<string, string> = {
  approval_requested: ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE,
  approval_request_not_found: "درخواست تأیید پیدا نشد یا به این شعبه تعلق ندارد.",
  approval_not_pending: "این درخواست قبلاً بررسی شده است و دوباره قابل تأیید یا رد نیست.",
  approval_manager_role_required: "فقط مالک، مدیر کل یا مدیر می‌تواند درخواست تغییر سفارش را تأیید یا رد کند.",
  self_approval_forbidden: "نمی‌توانید درخواست تأیید خودتان را تأیید یا رد کنید؛ آن را لغو کنید یا از مدیر دیگری بخواهید.",
  approval_cancel_forbidden: "فقط ثبت‌کنندهٔ درخواست یا مدیر می‌تواند این درخواست را لغو کند.",
  approval_stale: "سفارش از زمان ثبت درخواست تغییر کرده است؛ درخواست منقضی شد. تغییر را دوباره ثبت کنید.",
  approval_expired: "این درخواست منقضی شده است؛ تغییر را دوباره ثبت کنید.",
  approval_reason_too_long: "توضیح درخواست بیش از حد مجاز طولانی است.",
  approval_request_conflict: "ثبت درخواست تأیید با تعارض هم‌زمان روبه‌رو شد؛ دوباره تلاش کنید.",
  approval_requester_required: "برای ثبت درخواست تأیید باید با حساب کاربری وارد شده باشید.",
  invalid_approval_action: "نوع تغییر برای ثبت درخواست تأیید معتبر نیست.",
  invalid_approval_decision: "تصمیم درخواست تأیید معتبر نیست.",
  invalid_approval_status: "وضعیت درخواست تأیید معتبر نیست.",
  order_approvals_load_failed: "فهرست درخواست‌های تأیید بارگذاری نشد؛ دوباره تلاش کنید.",
  order_approval_decision_failed: "ثبت تصمیم درخواست تأیید انجام نشد؛ دوباره تلاش کنید.",
  order_not_open: "این سفارش دیگر باز نیست؛ درخواست تغییر منقضی شد.",
  item_already_voided: "این قلم قبلاً باطل شده است؛ درخواست تغییر منقضی شد.",
  approval_change_not_applicable: "این تغییر دیگر روی سفارش قابل اعمال نیست؛ درخواست منقضی شد.",
};

export function orderChangeApprovalErrorMessage(code: string | undefined): string {
  return (code && ORDER_CHANGE_APPROVAL_ERROR_MESSAGES[code]) || "انجام این عملیات ممکن نشد؛ دوباره تلاش کنید.";
}

export interface OrderChangeApprovalPayload {
  quantity?: number;
  note?: string | null;
  modifierIds?: string[];
  modifiers?: { id: string; quantity?: number }[];
  void?: { reason?: string };
  discount?: { type: "percent" | "amount" | null; value?: number };
  [key: string]: unknown;
}

export interface OrderChangeApprovalView {
  id: string;
  orderId: string;
  orderNumber: string;
  orderItemId: string | null;
  itemName: string | null;
  action: ControlledOrderAction;
  actionLabel: string;
  payload: OrderChangeApprovalPayload;
  reason: string | null;
  status: OrderChangeApprovalStatus;
  statusLabel: string;
  requestedBy: string | null;
  requestedByName: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  appliedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  canDecide: boolean;
  canCancel: boolean;
}

/** Canonical JSON: object keys sorted recursively, undefined members omitted. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(",")}}`;
}

/**
 * The material facts of a requested change, used both for duplicate detection
 * and for a human-readable line in the approval list.
 */
export function approvalPayloadDetails(
  payload: OrderChangeApprovalPayload,
  formatAmountRial?: (value: number) => string,
): string[] {
  const parts: string[] = [];
  if (payload.quantity !== undefined) parts.push(`تعداد جدید: ${String(payload.quantity)}`);
  if (payload.note !== undefined) {
    parts.push(payload.note ? `یادداشت: ${payload.note}` : "یادداشت قلم پاک شود");
  }
  if (payload.modifiers !== undefined || payload.modifierIds !== undefined) {
    const count = (payload.modifiers ?? payload.modifierIds ?? []).length;
    parts.push(`تغییر افزودنی‌ها (${String(count)} مورد)`);
  }
  if (payload.void) parts.push(payload.void.reason ? `دلیل ابطال: ${payload.void.reason}` : "ابطال با دلیل ثبت‌شده");
  if (payload.discount) {
    const type = payload.discount.type;
    const value = payload.discount.value ?? 0;
    if (type === null) parts.push("حذف تخفیف");
    else if (type === "percent") parts.push(`تخفیف ${String(value)}٪`);
    else if (type === "amount") {
      parts.push(`تخفیف مبلغ ${formatAmountRial ? formatAmountRial(value) : String(value)}`);
    }
  }
  return parts;
}

export function isOrderChangeApprovalStatus(value: unknown): value is OrderChangeApprovalStatus {
  return typeof value === "string" && (ORDER_CHANGE_APPROVAL_STATUSES as string[]).includes(value);
}

export function isControlledOrderAction(value: unknown): value is ControlledOrderAction {
  return (
    value === "discount" ||
    value === "order_void" ||
    value === "item_quantity" ||
    value === "item_change" ||
    value === "item_void"
  );
}
