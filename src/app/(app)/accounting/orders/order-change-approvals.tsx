"use client";

/**
 * POS #1461 / ESH-250 — the order-change approval queue on the orders screen
 * and inside the order drawer.
 *
 * A blocked staff member sees their pending request; a manager (owner/admin/
 * manager, never the requester) approves or rejects it; the requester may
 * cancel their own pending request. Every date is Shamsi through
 * `formatJalali`, and the visual vocabulary is the orders drawer's own
 * approval card, not a new design.
 *
 * On the main orders page (non-compact) the card is mounted only when there is
 * something to show: pending, approved, rejected, cancelled or expired rows.
 * While loading, with zero rows, or after an initial load failure with no
 * known rows it renders nothing, so the approved empty orders page keeps its
 * original layout. The order drawer (compact) keeps its skeleton, empty,
 * error/retry and decided states because it is the order's own card.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { api, errorMessage } from "@/app/dashboard/ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { V18Button, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import {
  approvalPayloadDetails,
  type OrderChangeApprovalStatus,
  type OrderChangeApprovalView,
} from "@/lib/order-change-approvals";
import styles from "./orders-v19.module.css";

interface ApprovalsResponse {
  approvals?: OrderChangeApprovalView[];
  pendingCount?: number;
  timeZone?: string;
  error?: string;
  message?: string;
}

interface DecisionResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  notice?: string;
}

const DEFAULT_TIME_ZONE = "Asia/Tehran";

function statusTone(status: OrderChangeApprovalStatus): "warn" | "positive" | "danger" | "neutral" {
  switch (status) {
    case "pending":
      return "warn";
    case "approved":
      return "positive";
    case "rejected":
      return "danger";
    case "cancelled":
    case "expired":
    default:
      return "neutral";
  }
}

function shamsiTime(value: string | null, timeZone: string): string {
  if (!value) return "—";
  try {
    return formatJalali(value, { withMonthName: true, withTime: true, timeZone });
  } catch {
    return "—";
  }
}

export function OrderChangeApprovalsPanel({
  orderId,
  timeZone: timeZoneProp,
  compact = false,
  refreshKey = 0,
  onChanged,
}: {
  /** When set, only this order's requests are listed (drawer). */
  orderId?: string | null;
  timeZone?: string;
  compact?: boolean;
  refreshKey?: number;
  onChanged?: () => void;
}) {
  const money = useMoney();
  const [rows, setRows] = useState<OrderChangeApprovalView[] | null>(null);
  const [timeZone, setTimeZone] = useState(timeZoneProp ?? DEFAULT_TIME_ZONE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectNote, setRejectNote] = useState("");
  const requestId = useRef(0);

  useEffect(() => {
    if (timeZoneProp) setTimeZone(timeZoneProp);
  }, [timeZoneProp]);

  const load = useCallback(
    async (quiet = false) => {
      const id = ++requestId.current;
      if (!quiet) setLoading(true);
      setError("");
      const params = new URLSearchParams({ status: "all", limit: compact ? "20" : "50" });
      if (orderId) params.set("orderId", orderId);
      try {
        const { ok, data } = await api<ApprovalsResponse>(`/api/orders/change-approvals?${params.toString()}`);
        if (id !== requestId.current) return;
        if (!ok) {
          setError(errorMessage(data.error ?? "order_approvals_load_failed"));
          setRows((current) => current ?? []);
          return;
        }
        setRows(data.approvals ?? []);
        if (data.timeZone) setTimeZone(data.timeZone);
      } catch {
        if (id !== requestId.current) return;
        setError("ارتباط با فهرست درخواست‌های تأیید برقرار نشد.");
        setRows((current) => current ?? []);
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [compact, orderId],
  );

  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load, refreshKey]);

  async function decide(id: string, decision: "approve" | "reject" | "cancel", note?: string) {
    if (busyId) return;
    setBusyId(id);
    setActionError("");
    setActionNotice("");
    try {
      const { ok, data } = await api<DecisionResponse>(`/api/orders/change-approvals/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ decision, ...(note?.trim() ? { note: note.trim() } : {}) }),
      });
      if (!ok || !data.ok) {
        setActionError(errorMessage(data.error ?? "order_approval_decision_failed"));
        await load(true);
        return;
      }
      setActionNotice(
        data.notice ??
          (decision === "approve"
            ? "درخواست تأیید شد و تغییر روی سفارش اعمال شد."
            : decision === "reject"
              ? "درخواست تغییر رد شد."
              : "درخواست تغییر لغو شد."),
      );
      setRejectId(null);
      setRejectNote("");
      await load(true);
      onChanged?.();
    } catch {
      setActionError("ثبت تصمیم درخواست تأیید انجام نشد؛ اتصال را بررسی کنید.");
    } finally {
      setBusyId(null);
    }
  }

  // Main orders page: no card until at least one request/history row exists.
  // The drawer keeps its own compact states (skeleton, empty, error + retry).
  if (!compact && (rows === null || rows.length === 0)) return null;

  const pending = (rows ?? []).filter((row) => row.status === "pending");
  const decided = (rows ?? []).filter((row) => row.status !== "pending");

  return (
    <section
      className={styles.approvalSection}
      aria-label="درخواست‌های تأیید تغییر سفارش"
      data-testid="order-change-approvals"
    >
      <div className={styles.approvalCard}>
        <div className={styles.approvalHead}>
          <div className={styles.approvalTitle}>
            <AlertTriangleIcon size={16} aria-hidden="true" style={{ color: "var(--v18-warn)" }} />
            <h2>درخواست‌های تأیید تغییر سفارش</h2>
            <V18Pill tone={pending.length > 0 ? "warn" : "neutral"}>
              {toPersianDigits(pending.length)} در انتظار
            </V18Pill>
          </div>
          <span className={styles.approvalNotice}>
            تغییر پس از شروع آشپزخانه یا تخفیف/ابطال کنترل‌شده تا تصمیم مدیر اعمال نمی‌شود.
          </span>
        </div>

        {actionError ? (
          <p className={`${styles.notice} ${styles.isError}`} role="alert" style={{ margin: 16 }}>
            {actionError}
          </p>
        ) : null}
        {actionNotice ? (
          <p className={styles.notice} role="status" style={{ margin: 16 }}>
            {actionNotice}
          </p>
        ) : null}
        {error ? (
          <div className={styles.emptyState} role="alert">
            <span>{error}</span>
            <V18Button size="sm" icon={RefreshCwIcon} onClick={() => void load()}>
              تلاش دوباره
            </V18Button>
          </div>
        ) : null}

        {loading && rows === null ? (
          <div role="status" aria-label="در حال بارگذاری درخواست‌های تأیید" aria-busy="true">
            <V18Skeleton className={styles.skeletonRow} />
          </div>
        ) : rows !== null && rows.length === 0 && !error ? (
          <div className={styles.emptyState}>
            <CheckCircle2Icon size={20} aria-hidden="true" />
            <span>هیچ درخواست تأیید تغییری برای این شعبه ثبت نشده است.</span>
          </div>
        ) : rows !== null && rows.length > 0 ? (
          <div className={styles.approvalList}>
            {[...pending, ...decided].map((row) => {
              const details = approvalPayloadDetails(row.payload, (value) =>
                money.formatText(String(value), { withUnit: true }),
              );
              return (
                <article key={row.id} className={styles.approvalRow} data-status={row.status}>
                  <div className={styles.approvalMain}>
                    <div className={styles.approvalInfo}>
                      <div className={styles.approvalInfoTop}>
                        <strong>
                          سفارش #{toPersianDigits(row.orderNumber)} · {row.actionLabel}
                        </strong>
                        <V18Pill tone={statusTone(row.status)}>{row.statusLabel}</V18Pill>
                        {row.itemName ? <span className={styles.statusPill}>{row.itemName}</span> : null}
                      </div>
                      <div className={styles.approvalMeta}>
                        <span>درخواست‌کننده: {row.requestedByName ?? "کاربر ثبت‌شده"}</span>
                        <span>ثبت: {shamsiTime(row.createdAt, timeZone)}</span>
                        {row.decidedAt ? (
                          <span>
                            تصمیم: {shamsiTime(row.decidedAt, timeZone)}
                            {row.decidedByName ? ` · ${row.decidedByName}` : ""}
                          </span>
                        ) : null}
                      </div>
                      {details.length > 0 ? (
                        <p className={styles.orderItemsSub}>{details.join(" · ")}</p>
                      ) : null}
                      {row.reason && !row.payload?.void ? (
                        <p className={styles.orderItemsSub}>دلیل: {row.reason}</p>
                      ) : null}
                      {row.decisionNote && row.status !== "pending" ? (
                        <p className={styles.orderItemsSub}>یادداشت تصمیم: {row.decisionNote}</p>
                      ) : null}
                    </div>
                    {row.status === "pending" && (row.canDecide || row.canCancel) ? (
                      <div className={styles.approvalActions} style={{ justifyContent: "flex-end" }}>
                        {row.canDecide ? (
                          <>
                            <V18Button
                              variant="primary"
                              size="sm"
                              icon={CheckCircle2Icon}
                              busy={busyId === row.id}
                              onClick={() => void decide(row.id, "approve")}
                            >
                              تأیید و اعمال تغییر
                            </V18Button>
                            <V18Button
                              size="sm"
                              variant="danger"
                              icon={XIcon}
                              disabled={busyId === row.id}
                              onClick={() => {
                                setRejectId(rejectId === row.id ? null : row.id);
                                setRejectNote("");
                                setActionError("");
                              }}
                            >
                              رد درخواست
                            </V18Button>
                          </>
                        ) : null}
                        {row.canCancel && !row.canDecide ? (
                          <V18Button
                            size="sm"
                            icon={XIcon}
                            busy={busyId === row.id}
                            onClick={() => void decide(row.id, "cancel")}
                          >
                            لغو درخواست
                          </V18Button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  {rejectId === row.id ? (
                    <div className={styles.rejectPanel}>
                      <textarea
                        className={styles.rejectTextarea}
                        value={rejectNote}
                        onChange={(event) => setRejectNote(event.target.value)}
                        placeholder="دلیل رد درخواست را بنویسید…"
                        aria-label="دلیل رد درخواست تغییر"
                        maxLength={500}
                      />
                      <div className={styles.rejectFoot}>
                        <V18Button size="sm" variant="ghost" onClick={() => setRejectId(null)}>
                          انصراف
                        </V18Button>
                        <V18Button
                          variant="danger"
                          size="sm"
                          busy={busyId === row.id}
                          onClick={() => void decide(row.id, "reject", rejectNote)}
                        >
                          ثبت رد درخواست
                        </V18Button>
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
