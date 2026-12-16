"use client";

/**
 * The V19 order inspector — one left-edge RTL drawer shared by the live queue
 * and the archive. Every mutation goes through the same route the POS uses:
 * pay, hold/resume, discount, whole-order void, line void and print. The
 * settled-order amendment and the customer return keep their existing
 * financial panels; those are posted by their own real services.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  HistoryIcon,
  PauseIcon,
  PlayIcon,
  PrinterIcon,
  ReceiptTextIcon,
  RotateCcwIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { api, errorMessage } from "@/app/dashboard/ui";
import { usePaymentMethods } from "@/app/dashboard/payment-ways";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { V18Button, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { useOverlayEscape } from "@/app/(app)/accounting/use-overlay-escape";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits, toLatinDigits } from "@/lib/digits";
import { printKitchenTicket, printSaleReceipt } from "@/lib/printing/client";
import { ClosedOrderAmendment } from "@/app/dashboard/orders/closed-order-amendment";
import { CustomerReturnPanel } from "@/app/dashboard/orders/customer-return-panel";
import { ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE } from "@/lib/order-change-approvals";
import { OrderChangeApprovalsPanel } from "./order-change-approvals";
import styles from "./orders-v19.module.css";
import {
  MoneyValue,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  paymentMethodLabel,
  type OrderStatus,
  type OrderType,
} from "./orders-v19-shared";

interface DetailOrder {
  id: string;
  order_number: string | number;
  type: OrderType;
  status: OrderStatus;
  table_name: string | null;
  customer_id: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  guest_count: number | null;
  subtotal: string;
  discount: string;
  discount_type: "percent" | "amount" | null;
  discount_value: string | null;
  service_charge: string;
  tax: string;
  total: string;
  tip_amount: string;
  note: string | null;
  opened_at: string;
  closed_at: string | null;
  voided_reason: string | null;
}

interface DetailItem {
  id: string;
  name_snapshot: string;
  unit_price: string;
  quantity: number;
  status: string;
  note: string | null;
  void_reason: string | null;
  menu_item_id: string | null;
  returnable_quantity?: string | null;
}

interface DetailModifier {
  order_item_id: string;
  name_snapshot: string;
  price_delta: string;
  quantity: number;
}

interface DetailPayment {
  id: string;
  method: string;
  amount: string;
  reference: string | null;
  payment_method_name: string | null;
}

interface DetailResponse {
  order: DetailOrder;
  items: DetailItem[];
  modifiers: DetailModifier[];
  payments: DetailPayment[];
  error?: string;
}

export interface OrderDrawerPermissions {
  canEdit: boolean;
  canTakePayment: boolean;
  canAmendClosed: boolean;
  canRefund: boolean;
  canDiscount: boolean;
  canVoid: boolean;
  canVoidItem: boolean;
}

function money(value: string | number): bigint {
  try {
    return BigInt(String(value));
  } catch {
    return 0n;
  }
}

function itemLineTotal(item: DetailItem, modifiers: DetailModifier[]): bigint {
  const extras = modifiers
    .filter((modifier) => modifier.order_item_id === item.id)
    .reduce((sum, modifier) => sum + money(modifier.price_delta) * BigInt(modifier.quantity || 1), 0n);
  return money(item.unit_price) * BigInt(item.quantity) + extras;
}

function timeLabel(value: string | null, timeZone: string): string {
  if (!value) return "—";
  try {
    return formatJalali(value, { withMonthName: true, withTime: true, timeZone });
  } catch {
    return "—";
  }
}

export function OrderDrawerV19({
  orderId,
  open,
  onClose,
  isCafe,
  permissions,
  timeZone,
  onChanged,
}: {
  orderId: string | null;
  open: boolean;
  onClose: () => void;
  isCafe: boolean;
  permissions: OrderDrawerPermissions;
  timeZone: string;
  onChanged: () => void;
}) {
  const moneyApi = useMoney();
  const [detail, setDetail] = useState<DetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyAction, setBusyAction] = useState("");
  const [panel, setPanel] = useState<"pay" | "discount" | "void" | null>(null);
  const [voidingItemId, setVoidingItemId] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [approvalsKey, setApprovalsKey] = useState(0);

  const [methodId, setMethodId] = useState("");
  const [reference, setReference] = useState("");
  const [discountType, setDiscountType] = useState<"percent" | "amount">("amount");
  const [discountValue, setDiscountValue] = useState("");
  const [voidReason, setVoidReason] = useState("");

  const active = open && Boolean(orderId);
  const status = detail?.order.status;
  const payment = usePaymentMethods(active && status === "open" && permissions.canTakePayment);

  const load = useCallback(async () => {
    if (!orderId) return;
    setLoading(true);
    setError("");
    setNotice("");
    try {
      const { ok, data } = await api<DetailResponse>(`/api/orders/${orderId}`);
      if (!ok) {
        setError(data.error ? errorMessage(data.error) : "بارگذاری جزئیات سفارش انجام نشد.");
        setDetail(null);
        return;
      }
      setDetail(data);
    } catch {
      setError("ارتباط با جزئیات سفارش برقرار نشد.");
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    if (!active) {
      setDetail(null);
      setPanel(null);
      setVoidingItemId(null);
      setAdvancedOpen(false);
      return;
    }
    setDetail(null);
    setPanel(null);
    setVoidingItemId(null);
    void load();
  }, [active, load]);

  // The shared slide-over already owns Escape; this keeps a nested inline form
  // from closing the whole drawer on the same key press.
  useOverlayEscape(() => setPanel(null), active && panel !== null);

  const order = detail?.order ?? null;
  const modifiersByItem = useMemo(() => detail?.modifiers ?? [], [detail]);
  const paid = useMemo(
    () =>
      (detail?.payments ?? [])
        .filter((row) => money(row.amount) > 0n)
        .reduce((sum, row) => sum + money(row.amount), 0n),
    [detail],
  );
  const remaining = order ? money(order.total) - paid : 0n;

  function refresh(message: string) {
    setNotice(message);
    setDetail(null);
    setPanel(null);
    setVoidingItemId(null);
    void load();
    onChanged();
  }

  async function act(
    label: string,
    run: () => Promise<{ ok: boolean; data: { error?: string } }>,
    success: string,
  ) {
    setBusyAction(label);
    setError("");
    setNotice("");
    try {
      const { ok, data } = await run();
      if (!ok) {
        setError(errorMessage(data.error ?? "action_failed"));
        return;
      }
      refresh(success);
    } catch {
      setError("این عملیات انجام نشد؛ اتصال را بررسی کنید.");
    } finally {
      setBusyAction("");
    }
  }

  async function voidLine(itemId: string) {
    if (!orderId) return;
    setBusyAction(`void-${itemId}`);
    setError("");
    try {
      const { ok, data } = await api<{
        error?: string;
        approvalRequested?: boolean;
        approvalRequestId?: string;
        message?: string;
      }>(`/api/orders/${orderId}/items/${itemId}`, {
        method: "PATCH",
        body: JSON.stringify({ void: { reason: "حذف ردیف از پنل سفارش" } }),
      });
      if (data.approvalRequested || data.approvalRequestId) {
        setVoidingItemId(null);
        setNotice(data.message ?? ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE);
        setApprovalsKey((key) => key + 1);
        onChanged();
        return;
      }
      if (!ok) {
        setError(errorMessage(data.error ?? "action_failed"));
        return;
      }
      setApprovalsKey((key) => key + 1);
      refresh("ردیف از سفارش حذف شد و جمع سفارش دوباره محاسبه شد.");
    } catch {
      setError("حذف ردیف انجام نشد.");
    } finally {
      setBusyAction("");
    }
  }

  async function submitPayment() {
    if (!orderId || !order) return;
    const method = payment.methods.find((entry) => entry.id === methodId);
    if (!method) {
      setError("یک روش پرداخت انتخاب کنید.");
      return;
    }
    if (method.requiresReference && !reference.trim()) {
      setError("برای این روش پرداخت، شمارهٔ پیگیری الزامی است.");
      return;
    }
    if (method.settlement === "credit" && !order.customer_id) {
      setError("پرداخت نسیه فقط برای سفارش دارای مشتری ممکن است.");
      return;
    }
    setBusyAction("pay");
    setError("");
    try {
      const body: Record<string, unknown> = {
        payments: [{ methodId: method.id, reference: reference.trim() || undefined }],
      };
      const { ok, data } = await api<{ error?: string }>(`/api/orders/${orderId}/pay`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      if (!ok) {
        setError(errorMessage(data.error ?? "payment_failed"));
        return;
      }
      refresh("سفارش تسویه شد و به فهرست تکمیل‌شده‌ها منتقل شد.");
    } catch {
      setError("ثبت پرداخت انجام نشد.");
    } finally {
      setBusyAction("");
    }
  }

  async function submitDiscount() {
    if (!orderId) return;
    const numeric = Number(toLatinDigits(discountValue.trim()));
    if (!Number.isFinite(numeric) || numeric < 0) {
      setError("مقدار تخفیف معتبر نیست.");
      return;
    }
    let value: number;
    try {
      value = discountType === "amount" ? Number(moneyApi.parseText(String(numeric))) : Math.round(numeric);
    } catch {
      setError("مقدار تخفیف باید یک عدد صحیح باشد.");
      return;
    }
    if (discountType === "percent" && value > 100) {
      setError("درصد تخفیف نمی‌تواند بیشتر از ۱۰۰ باشد.");
      return;
    }
    setBusyAction("discount");
    setError("");
    try {
      const { ok, data } = await api<{
        error?: string;
        approvalRequested?: boolean;
        approvalRequestId?: string;
        message?: string;
      }>(`/api/orders/${orderId}`, {
        method: "PATCH",
        body: JSON.stringify({ discount: { type: discountType, value } }),
      });
      if (data.approvalRequested || data.approvalRequestId) {
        setPanel(null);
        setNotice(data.message ?? ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE);
        setApprovalsKey((key) => key + 1);
        onChanged();
        return;
      }
      if (!ok) {
        setError(errorMessage(data.error ?? "invalid_discount"));
        return;
      }
      setDiscountValue("");
      setApprovalsKey((key) => key + 1);
      refresh("تخفیف سفارش ثبت شد.");
    } catch {
      setError("ثبت تخفیف انجام نشد.");
    } finally {
      setBusyAction("");
    }
  }

  async function submitVoid() {
    if (!orderId) return;
    if (voidReason.trim().length < 3) {
      setError("دلیل ابطال سفارش را بنویسید.");
      return;
    }
    setBusyAction("void");
    setError("");
    try {
      const { ok, data } = await api<{
        error?: string;
        approvalRequested?: boolean;
        approvalRequestId?: string;
        message?: string;
      }>(`/api/orders/${orderId}`, {
        method: "PATCH",
        body: JSON.stringify({ void: { reason: voidReason.trim() } }),
      });
      if (data.approvalRequested || data.approvalRequestId) {
        setPanel(null);
        setNotice(data.message ?? ORDER_CHANGE_APPROVAL_REQUESTED_MESSAGE);
        setApprovalsKey((key) => key + 1);
        onChanged();
        return;
      }
      if (!ok) {
        setError(errorMessage(data.error ?? "void_failed"));
        return;
      }
      setVoidReason("");
      setApprovalsKey((key) => key + 1);
      refresh("سفارش باطل شد.");
    } catch {
      setError("ابطال سفارش انجام نشد.");
    } finally {
      setBusyAction("");
    }
  }

  async function print(kind: "kitchen" | "receipt") {
    if (!orderId) return;
    setBusyAction(kind);
    setError("");
    try {
      const result =
        kind === "kitchen"
          ? await printKitchenTicket(null, orderId, { title: "چاپ فیش آشپزخانه" })
          : await printSaleReceipt(null, orderId, { title: "چاپ فاکتور" });
      if (result.ok) setNotice(kind === "kitchen" ? "فیش آشپزخانه به صف چاپ رفت." : "فاکتور به صف چاپ رفت.");
      else if (result.skipped) setNotice("چاپ خودکار برای این دستگاه خاموش است؛ از تنظیمات چاپ فعال کنید.");
      else setError("چاپ انجام نشد؛ اتصال چاپگر را بررسی کنید.");
    } catch {
      setError("چاپ انجام نشد؛ اتصال چاپگر را بررسی کنید.");
    } finally {
      setBusyAction("");
    }
  }

  if (!order || !detail) {
    return (
      <V18SlideOver
        open={active}
        onClose={onClose}
        title="جزئیات سفارش"
        eyebrow="پنل کشویی سفارش"
        width="lg"
      >
        <div className={styles.loadingRow} aria-busy={loading}>
          {error ? (
            <p className={styles.errorBox}>{error}</p>
          ) : loading ? (
            <div aria-label="در حال بارگذاری جزئیات سفارش"><V18Skeleton className={styles.skeletonRow} /></div>
          ) : (
            "سفارشی انتخاب نشده است."
          )}
        </div>
      </V18SlideOver>
    );
  }

  const canPay = order.status === "open" && permissions.canTakePayment;
  const canHold = order.status === "open" && permissions.canEdit;
  const canResume = order.status === "held" && permissions.canEdit;
  const canDiscountNow = order.status === "open" && permissions.canEdit && permissions.canDiscount;
  const canVoidNow = order.status === "open" && permissions.canEdit && permissions.canVoid;
  const canPrintKitchen = isCafe && order.status !== "voided";
  const isSettled = order.status === "completed";
  // The amount is already printed by <MoneyValue>; only the percent needs a
  // second label beside it.
  const discountSummary =
    order.discount_type === "percent" && money(order.discount) > 0n
      ? `${toPersianDigits(Number(order.discount_value ?? 0))}٪`
      : null;

  return (
    <V18SlideOver
      open={active}
      onClose={onClose}
      title={`سفارش ${toPersianDigits(String(order.order_number))}`}
      eyebrow={`${ORDER_TYPE_LABELS[order.type]}${order.table_name ? ` · ${order.table_name}` : ""}`}
      width="lg"
      footer={
        <div className={styles.actionGrid} style={{ width: "100%" }}>
          <V18Button variant="ghost" size="sm" icon={XIcon} onClick={onClose}>
            بستن
          </V18Button>
          {canPrintKitchen ? (
            <V18Button
              size="sm"
              icon={PrinterIcon}
              busy={busyAction === "kitchen"}
              onClick={() => void print("kitchen")}
            >
              چاپ فیش آشپزخانه
            </V18Button>
          ) : null}
          {order.status !== "voided" ? (
            <V18Button
              size="sm"
              icon={ReceiptTextIcon}
              busy={busyAction === "receipt"}
              onClick={() => void print("receipt")}
            >
              چاپ فاکتور
            </V18Button>
          ) : null}
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <V18Pill
            tone={
              order.status === "completed"
                ? "positive"
                : order.status === "voided"
                  ? "danger"
                  : order.status === "held"
                    ? "warn"
                    : "neutral"
            }
          >
            {ORDER_STATUS_LABELS[order.status]}
          </V18Pill>
          <span className={styles.metaItem}>
            <small>ثبت</small>
            <strong>{timeLabel(order.opened_at, timeZone)}</strong>
          </span>
          {order.closed_at ? (
            <span className={styles.metaItem}>
              <small>{order.status === "voided" ? "ابطال" : "تسویه"}</small>
              <strong>{timeLabel(order.closed_at, timeZone)}</strong>
            </span>
          ) : null}
        </div>

        {error ? <p className={styles.errorBox}>{error}</p> : null}
        {notice ? <p className={styles.notice}>{notice}</p> : null}

        <div className={styles.drawerMeta}>
          <div className={styles.metaItem}>
            <small>مشتری</small>
            <strong>{order.customer_name ?? "مشتری متفرقه"}</strong>
            {order.customer_phone ? <small dir="ltr">{toPersianDigits(order.customer_phone)}</small> : null}
          </div>
          <div className={styles.metaItem}>
            <small>میز / نوع</small>
            <strong>
              {ORDER_TYPE_LABELS[order.type]}
              {order.table_name ? ` · ${order.table_name}` : ""}
            </strong>
          </div>
          {isCafe ? (
            <div className={styles.metaItem}>
              <small>تعداد مهمان</small>
              <strong>{order.guest_count ? `${toPersianDigits(order.guest_count)} نفر` : "ثبت نشده"}</strong>
            </div>
          ) : null}
          <div className={styles.metaItem}>
            <small>جمع پرداخت‌شده</small>
            <strong>
              <MoneyValue value={paid.toString()} /> <span className={styles.unit}>{moneyApi.unitLabel}</span>
            </strong>
          </div>
        </div>

        <section aria-label="اقلام سفارش">
          <div className={styles.linesBox}>
            <DataTable caption="اقلام سفارش" frame={false}>
              <DataTableHead>
                <Th>قلم</Th>
                <Th>تعداد</Th>
                <Th>مبلغ</Th>
                <Th aria-label="عملیات" />
              </DataTableHead>
              <DataTableBody>
                {detail.items.map((item) => {
                  const lineModifiers = modifiersByItem.filter((modifier) => modifier.order_item_id === item.id);
                  return (
                    <DataTableRow key={item.id} className={item.status === "voided" ? styles.isVoided : undefined}>
                      <Td>
                        <strong>{item.name_snapshot}</strong>
                        {item.note ? <small style={{ display: "block", marginTop: 2 }}>{item.note}</small> : null}
                        {lineModifiers.length ? (
                          <small style={{ display: "block", marginTop: 2 }}>
                            {lineModifiers
                              .map((modifier) => `${modifier.name_snapshot}${modifier.quantity > 1 ? ` ×${toPersianDigits(modifier.quantity)}` : ""}`)
                              .join("، ")}
                          </small>
                        ) : null}
                      </Td>
                      <Td>{toPersianDigits(item.quantity)}</Td>
                      <Td>
                        <MoneyValue value={itemLineTotal(item, modifiersByItem).toString()} />
                      </Td>
                      <Td>
                        {order.status === "open" && permissions.canEdit && permissions.canVoidItem && item.status !== "voided" ? (
                          voidingItemId === item.id ? (
                            <span className={styles.voidConfirm}>
                              <button
                                type="button"
                                className={styles.lineVoid}
                                disabled={busyAction === `void-${item.id}`}
                                onClick={() => void voidLine(item.id)}
                              >
                                تأیید حذف
                              </button>
                              <button
                                type="button"
                                className={styles.lineVoid}
                                onClick={() => setVoidingItemId(null)}
                              >
                                انصراف
                              </button>
                            </span>
                          ) : (
                            <button type="button" className={styles.lineVoid} onClick={() => setVoidingItemId(item.id)}>
                              حذف
                            </button>
                          )
                        ) : item.status === "voided" ? (
                          <small>حذف‌شده</small>
                        ) : null}
                      </Td>
                    </DataTableRow>
                  );
                })}
                {detail.items.length === 0 ? (
                  <DataTableRow>
                    <Td colSpan={4}>این سفارش هنوز قلمی ندارد.</Td>
                  </DataTableRow>
                ) : null}
              </DataTableBody>
            </DataTable>
          </div>
        </section>

        <div className={styles.summaryBox}>
          <div className={styles.summaryRow}>
            <span>جمع اقلام</span>
            <MoneyValue value={order.subtotal} />
          </div>
          {discountSummary ? (
            <div className={styles.summaryRow}>
              <span>تخفیف</span>
              <span>
                <MoneyValue value={order.discount} /> <small>{discountSummary}</small>
              </span>
            </div>
          ) : null}
          {money(order.service_charge) > 0n ? (
            <div className={styles.summaryRow}>
              <span>هزینهٔ خدمات</span>
              <MoneyValue value={order.service_charge} />
            </div>
          ) : null}
          {money(order.tax) > 0n ? (
            <div className={styles.summaryRow}>
              <span>مالیات</span>
              <MoneyValue value={order.tax} />
            </div>
          ) : null}
          {money(order.tip_amount) > 0n ? (
            <div className={styles.summaryRow}>
              <span>انعام</span>
              <MoneyValue value={order.tip_amount} />
            </div>
          ) : null}
          <div className={`${styles.summaryRow} ${styles.isTotal}`}>
            <span>مبلغ نهایی</span>
            <span>
              <MoneyValue value={order.total} /> <span className={styles.unit}>{moneyApi.unitLabel}</span>
            </span>
          </div>
          {order.status === "open" && remaining > 0n ? (
            <div className={styles.summaryRow}>
              <span>باقی‌مانده</span>
              <MoneyValue value={remaining.toString()} />
            </div>
          ) : null}
          {order.note ? <div className={styles.summaryRow}><span>یادداشت</span><span>{order.note}</span></div> : null}
        </div>

        {detail.payments.length ? (
          <section aria-label="پرداخت‌های ثبت‌شده">
            <div className={styles.linesBox}>
              <DataTable caption="پرداخت‌های ثبت‌شده" frame={false}>
                <DataTableHead>
                  <Th>روش پرداخت</Th>
                  <Th>مبلغ</Th>
                  <Th>پیگیری</Th>
                </DataTableHead>
                <DataTableBody>
                  {detail.payments.map((row) => (
                    <DataTableRow key={row.id}>
                      <Td>{row.payment_method_name ?? paymentMethodLabel(row.method)}</Td>
                      <Td><MoneyValue value={row.amount} /></Td>
                      <Td>{row.reference ? toPersianDigits(row.reference) : "—"}</Td>
                    </DataTableRow>
                  ))}
                </DataTableBody>
              </DataTable>
            </div>
          </section>
        ) : null}

        <OrderChangeApprovalsPanel
          orderId={order.id}
          timeZone={timeZone}
          compact
          refreshKey={approvalsKey}
          onChanged={() => {
            void load();
            onChanged();
          }}
        />

        <div className={styles.actionsBlock}>
          <div className={styles.actionGrid}>
            {canHold ? (
              <V18Button
                size="sm"
                icon={PauseIcon}
                busy={busyAction === "hold"}
                onClick={() =>
                  void act(
                    "hold",
                    () => api<{ error?: string }>(`/api/orders/${order.id}/hold`, { method: "POST" }),
                    "سفارش در صف نگه‌داشته‌ها قرار گرفت.",
                  )
                }
              >
                نگه‌داشتن
              </V18Button>
            ) : null}
            {canResume ? (
              <V18Button
                size="sm"
                icon={PlayIcon}
                busy={busyAction === "resume"}
                onClick={() =>
                  void act(
                    "resume",
                    () => api<{ error?: string }>(`/api/orders/${order.id}/resume`, { method: "POST" }),
                    "سفارش به صف باز برگشت.",
                  )
                }
              >
                بازگردانی به صف
              </V18Button>
            ) : null}
            {canDiscountNow ? (
              <V18Button size="sm" icon={ReceiptTextIcon} onClick={() => setPanel(panel === "discount" ? null : "discount")}>
                اعمال تخفیف
              </V18Button>
            ) : null}
            {canVoidNow ? (
              <V18Button variant="danger" size="sm" icon={AlertTriangleIcon} onClick={() => setPanel(panel === "void" ? null : "void")}>
                ابطال سفارش
              </V18Button>
            ) : null}
            {canPay ? (
              <V18Button variant="primary" size="sm" icon={WalletIcon} onClick={() => setPanel(panel === "pay" ? null : "pay")}>
                تسویه و پرداخت
              </V18Button>
            ) : null}
            {isSettled && permissions.canAmendClosed ? (
              <V18Button
                size="sm"
                icon={HistoryIcon}
                onClick={() => {
                  setAdvancedOpen(true);
                  document.getElementById("advanced-order-tools")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                اصلاح سفارش بسته‌شده
              </V18Button>
            ) : null}
            {isSettled && permissions.canRefund ? (
              <V18Button
                size="sm"
                icon={RotateCcwIcon}
                onClick={() => {
                  setAdvancedOpen(true);
                  document.getElementById("advanced-order-tools")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                بازپرداخت
              </V18Button>
            ) : null}
          </div>

          {panel === "pay" ? (
            <div className={styles.inlinePanel} role="group" aria-label="فرم تسویه و پرداخت">
              <h4>تسویه و پرداخت</h4>
              {payment.error ? <p className={styles.notice}>{payment.error.message}</p> : null}
              {payment.loading ? (
                <div aria-label="در حال بارگذاری روش‌های پرداخت"><V18Skeleton className={styles.skeletonRow} /></div>
              ) : null}
              <div className={styles.formRow}>
                <label className={styles.formField}>
                  <span>روش پرداخت</span>
                  <select
                    className={styles.input}
                    value={methodId}
                    onChange={(event) => setMethodId(event.target.value)}
                    disabled={!payment.loaded || payment.methods.length === 0}
                  >
                    <option value="">انتخاب روش…</option>
                    {payment.methods.map((method) => (
                      <option key={method.id} value={method.id} disabled={method.settlement === "credit" && !order.customer_id}>
                        {method.name}
                        {method.settlement === "credit" && !order.customer_id ? " (نیازمند مشتری)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.formField}>
                  <span>شمارهٔ پیگیری</span>
                  <input
                    className={styles.input}
                    value={reference}
                    onChange={(event) => setReference(event.target.value)}
                    placeholder="اختیاری، مگر روش‌های نیازمند مرجع"
                  />
                </label>
              </div>
              <div className={styles.summaryRow}>
                <span>مبلغ قابل پرداخت</span>
                <span>
                  <MoneyValue value={remaining.toString()} /> <span className={styles.unit}>{moneyApi.unitLabel}</span>
                </span>
              </div>
              <div className={styles.rejectFoot}>
                <V18Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
                  انصراف
                </V18Button>
                <V18Button
                  size="sm"
                  variant="primary"
                  icon={CheckCircle2Icon}
                  busy={busyAction === "pay"}
                  disabled={!payment.loaded || payment.methods.length === 0}
                  onClick={() => void submitPayment()}
                >
                  ثبت پرداخت و تسویه
                </V18Button>
              </div>
            </div>
          ) : null}

          {panel === "discount" ? (
            <div className={styles.inlinePanel} role="group" aria-label="فرم تخفیف">
              <h4>اعمال تخفیف</h4>
              <div className={styles.formRow}>
                <label className={styles.formField}>
                  <span>نوع تخفیف</span>
                  <select
                    className={styles.input}
                    value={discountType}
                    onChange={(event) => setDiscountType(event.target.value as "percent" | "amount")}
                  >
                    <option value="amount">مبلغ ثابت ({moneyApi.unitLabel})</option>
                    <option value="percent">درصدی</option>
                  </select>
                </label>
                <label className={styles.formField}>
                  <span>مقدار</span>
                  <input
                    className={styles.input}
                    inputMode="numeric"
                    value={discountValue}
                    onChange={(event) => setDiscountValue(event.target.value)}
                    placeholder={discountType === "percent" ? "مثلاً ۱۰" : "مثلاً ۵۰٬۰۰۰"}
                  />
                </label>
              </div>
              <div className={styles.rejectFoot}>
                <V18Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
                  انصراف
                </V18Button>
                <V18Button size="sm" variant="primary" busy={busyAction === "discount"} onClick={() => void submitDiscount()}>
                  ثبت تخفیف
                </V18Button>
              </div>
            </div>
          ) : null}

          {panel === "void" ? (
            <div className={styles.inlinePanel} role="group" aria-label="فرم ابطال سفارش">
              <h4>ابطال سفارش</h4>
              <p className={styles.notice}>
                ابطال، این سفارش را از صف زنده خارج می‌کند. اگر پرداختی ثبت شده باشد، بازپرداخت آن از مسیر بازپرداخت انجام می‌شود.
              </p>
              <label className={styles.formField}>
                <span>دلیل ابطال</span>
                <textarea
                  className={styles.textarea}
                  value={voidReason}
                  onChange={(event) => setVoidReason(event.target.value)}
                  placeholder="مثلاً: انصراف مشتری پیش از سرو"
                />
              </label>
              <div className={styles.rejectFoot}>
                <V18Button size="sm" variant="ghost" onClick={() => setPanel(null)}>
                  انصراف
                </V18Button>
                <V18Button variant="danger" size="sm" busy={busyAction === "void"} onClick={() => void submitVoid()}>
                  تأیید ابطال
                </V18Button>
              </div>
            </div>
          ) : null}
        </div>

        {isSettled && (permissions.canAmendClosed || permissions.canRefund) ? (
          <details
            className={styles.advancedSection}
            id="advanced-order-tools"
            open={advancedOpen}
            onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
          >
            <summary>ابزارهای پیشرفتهٔ سفارش تسویه‌شده</summary>
            <div className={styles.advancedBody}>
              {permissions.canAmendClosed ? (
                <ClosedOrderAmendment
                  orderId={order.id}
                  items={detail.items.map((item) => ({
                    id: item.id,
                    name: item.name_snapshot,
                    quantity: item.quantity,
                    status: item.status,
                  }))}
                  menuItems={[]}
                  discountType={order.discount_type}
                  discountValue={order.discount_value === null ? null : Number(order.discount_value)}
                  onDone={() => {
                    setNotice("اصلاح سفارش ثبت شد.");
                    void load();
                    onChanged();
                  }}
                />
              ) : null}
              {permissions.canRefund ? (
                <CustomerReturnPanel
                  order={{
                    id: order.id,
                    order_number: Number(order.order_number),
                    status: order.status,
                    total: order.total,
                    customer_id: order.customer_id,
                    customer_name: order.customer_name,
                    customer_phone: order.customer_phone,
                  }}
                  items={detail.items.map((item) => ({
                    id: item.id,
                    name_snapshot: item.name_snapshot,
                    quantity: item.quantity,
                    returnable_quantity: item.returnable_quantity ?? null,
                    status: item.status,
                    unit_price: item.unit_price,
                  }))}
                  canRefund={permissions.canRefund}
                  onChanged={() => {
                    void load();
                    onChanged();
                  }}
                />
              ) : null}
            </div>
          </details>
        ) : null}

        <Link href={`/accounting/orders/history`} className={styles.historyLink}>
          <ArrowLeftIcon size={14} aria-hidden="true" />
          رفتن به تاریخچهٔ سفارش‌ها
        </Link>
      </div>
    </V18SlideOver>
  );
}
