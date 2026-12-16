"use client";

/**
 * `/accounting/orders` — the V19 live queue.
 *
 * One page for every trade. Café/restaurant-only controls (tables, order
 * types, guest figures, kitchen print) are conditional slots driven by the
 * server-provided `isCafe`, not a second page. Everything is read from
 * `/api/orders?scope=shift` and `/api/tables`; approvals, creation and every
 * drawer action post to the same APIs the POS uses.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  ClockIcon,
  InfoIcon,
  PlusIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  SearchIcon,
  ShoppingBagIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { api, errorMessage } from "@/app/dashboard/ui";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { V18Button, V18Pill, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { KnowledgeHelpButton } from "@/app/dashboard/knowledge-help";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali, isoDateInTimeZone } from "@/lib/jalali";
import { AI_ASK_EVENT } from "@/lib/dashboard-events";
import { OrderDrawerV19, type OrderDrawerPermissions } from "./order-drawer-v19";
import { OrderChangeApprovalsPanel } from "./order-change-approvals";
import styles from "./orders-v19.module.css";
import {
  MoneyValue,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  normalizeSearch,
  type OrderStatus,
  type OrderType,
} from "./orders-v19-shared";

interface OrderRow {
  id: string;
  order_number: number | string;
  type: OrderType;
  status: OrderStatus;
  table_name: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  guest_count: number | null;
  total: string | number;
  opened_at: string;
  closed_at: string | null;
  items_summary?: string | null;
}

interface BusinessDayWindow {
  enabled: boolean;
  businessDate: string;
  windowStart: string;
  closedBy: "manual" | "shift" | null;
  manuallyClosed: boolean;
}

interface ShiftOption {
  id: string;
  employeeName: string;
  startedAt: string;
  endedAt: string | null;
}

interface QueueResponse {
  orders: OrderRow[];
  heldOrders: OrderRow[];
  closedOrders?: OrderRow[];
  pendingWebsiteOrders?: AwaitingApprovalRow[];
  shiftStartedAt?: string | null;
  businessDay?: BusinessDayWindow | null;
  shifts?: ShiftOption[];
  selectedShift?: ShiftOption | null;
  timeZone?: string;
  error?: string;
}

interface AwaitingApprovalRow {
  id: string;
  orderNumber: string;
  type: OrderType;
  tableName: string | null;
  customerName: string | null;
  customerPhone: string | null;
  total: string;
  note: string | null;
  openedAt: string;
  cmsOrderId: string | null;
  itemCount: number;
  hasPayment: boolean;
}

interface TableRow {
  id: string;
  name: string;
  zone: string | null;
  status: string;
  capacity: number | null;
}

type StatusFilter = "all" | OrderStatus;
type TypeFilter = "all" | OrderType;
type SortKey = "number" | "table" | "customer" | "status" | "time" | "total";

const PAGE_REFRESH_MS = 30_000;
const REJECT_PRESETS = ["ظرفیت تکمیل است", "موجودی اقلام کافی نیست", "خارج از محدودهٔ ارسال"];

function shiftLabel(shift: ShiftOption, timeZone: string): string {
  const start = formatJalali(shift.startedAt, { withMonthName: true, withTime: true, timeZone });
  const end = shift.endedAt ? formatJalali(shift.endedAt, { withTime: true, timeZone }) : "در حال انجام";
  return `${shift.employeeName} · ${start} تا ${end}`;
}

function updateLabel(value: string | null, timeZone: string): string {
  if (!value) return "—";
  try {
    return formatJalali(value, { withTime: true, timeZone });
  } catch {
    return "—";
  }
}

function orderAmount(value: string | number): bigint {
  try {
    return BigInt(String(value));
  } catch {
    return 0n;
  }
}

function sumAmounts(rows: OrderRow[]): string {
  return rows.reduce((sum, row) => sum + orderAmount(row.total), 0n).toString();
}

/** Saturating comparator for the sortable header. */
function compareRows(a: OrderRow, b: OrderRow, key: SortKey): number {
  switch (key) {
    case "number":
      return Number(a.order_number) - Number(b.order_number);
    case "table":
      return (a.table_name ?? "").localeCompare(b.table_name ?? "", "fa");
    case "customer":
      return (a.customer_name ?? "").localeCompare(b.customer_name ?? "", "fa");
    case "status":
      return ["open", "held", "completed", "voided"].indexOf(a.status) -
        ["open", "held", "completed", "voided"].indexOf(b.status);
    case "total":
      return orderAmount(a.total) < orderAmount(b.total) ? -1 : orderAmount(a.total) > orderAmount(b.total) ? 1 : 0;
    case "time":
    default:
      return new Date(a.opened_at).getTime() - new Date(b.opened_at).getTime();
  }
}

export function OrdersV19({
  isCafe,
  permissions,
  canUsePos,
  initialOrderId = null,
}: {
  isCafe: boolean;
  permissions: OrderDrawerPermissions;
  canUsePos: boolean;
  initialOrderId?: string | null;
}) {
  const money = useMoney();
  const router = useRouter();
  const orderFromUrl = initialOrderId;
  const [queue, setQueue] = useState<QueueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [tables, setTables] = useState<TableRow[]>([]);
  const [shiftId, setShiftId] = useState("all");
  const [tableFilter, setTableFilter] = useState("all");
  const [dateFilter, setDateFilter] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("time");
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [infoOpen, setInfoOpen] = useState(false);
  const [approvalJump, setApprovalJump] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [approvalBusyId, setApprovalBusyId] = useState<string | null>(null);
  const [approvalError, setApprovalError] = useState("");
  const [detailId, setDetailId] = useState<string | null>(orderFromUrl);
  const [detailOpen, setDetailOpen] = useState(Boolean(orderFromUrl));
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [newType, setNewType] = useState<OrderType>(isCafe ? "dine_in" : "takeaway");
  const [newTableId, setNewTableId] = useState("");
  const [newGuests, setNewGuests] = useState("2");
  const [newNote, setNewNote] = useState("");
  const [menuItems, setMenuItems] = useState<{ id: string; name: string; price: number; isActive: boolean }[]>([]);
  const [newMenuItemId, setNewMenuItemId] = useState("");
  const [newQuantity, setNewQuantity] = useState("1");
  const [newBusy, setNewBusy] = useState(false);
  const [newError, setNewError] = useState("");
  const [newNotice, setNewNotice] = useState("");
  const requestId = useRef(0);
  const deferredSearch = useDeferredValue(search);

  const queryString = useMemo(() => {
    const params = new URLSearchParams({ scope: "shift" });
    if (shiftId !== "all" && shiftId !== "current") params.set("shiftId", shiftId);
    return params.toString();
  }, [shiftId]);

  const load = useCallback(
    async (quiet = false) => {
      const current = ++requestId.current;
      if (quiet) setRefreshing(true);
      else setLoading(true);
      setError("");
      try {
        const { ok, data } = await api<QueueResponse>(`/api/orders?${queryString}`);
        if (current !== requestId.current) return;
        if (!ok) {
          setError(errorMessage(data.error ?? "orders_load_failed"));
          return;
        }
        setQueue(data);
        setLastUpdated(new Date().toISOString());
      } catch {
        if (current === requestId.current) setError("ارتباط با صف سفارش‌ها برقرار نشد.");
      } finally {
        if (current === requestId.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [queryString],
  );

  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(true);
    }, PAGE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!isCafe) return;
    let active = true;
    api<{ tables?: TableRow[] }>("/api/tables").then(({ ok, data }) => {
      if (active && ok) setTables(data.tables ?? []);
    });
    return () => {
      active = false;
    };
  }, [isCafe]);

  useEffect(() => {
    if (!newOrderOpen || !isCafe) return;
    let active = true;
    api<{
      items?: {
        id: string;
        name: string;
        price: number | string;
        isActive?: boolean;
        is_active?: boolean;
      }[];
    }>("/api/menu").then(({ ok, data }) => {
      if (!active) return;
      if (ok) {
        // `/api/menu` is the raw menu tree: booleans and money arrive in the
        // database's snake_case/bigint shape. Normalise at this boundary.
        const items = (data.items ?? [])
          .filter((item) => item.isActive !== false && item.is_active !== false)
          .map((item) => ({ id: item.id, name: item.name, price: Number(item.price), isActive: true }));
        setMenuItems(items);
        if (items.length > 0) setNewMenuItemId((current) => current || items[0].id);
      }
    });
    return () => {
      active = false;
    };
  }, [newOrderOpen, isCafe]);

  const timeZone = queue?.timeZone ?? "Asia/Tehran";
  const shiftStartedAt = queue?.shiftStartedAt ?? null;
  const selectedShift = queue?.selectedShift ?? null;

  const allRows = useMemo(() => {
    if (!queue) return [];
    const seen = new Set<string>();
    const rows = [...queue.orders, ...(queue.heldOrders ?? []), ...(queue.closedOrders ?? [])].filter((row) => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
    return rows;
  }, [queue]);

  const shiftScoped = useMemo(() => {
    if (shiftId !== "current" || !shiftStartedAt) return allRows;
    const start = new Date(shiftStartedAt).getTime();
    return allRows.filter((row) => new Date(row.opened_at).getTime() >= start);
  }, [allRows, shiftId, shiftStartedAt]);

  const dateScoped = useMemo(() => {
    if (!dateFilter) return shiftScoped;
    return shiftScoped.filter((row) => isoDateInTimeZone(row.opened_at, timeZone) === dateFilter);
  }, [shiftScoped, dateFilter, timeZone]);

  const tableOptions = useMemo(() => {
    const names = new Set<string>();
    for (const table of tables) names.add(table.name);
    for (const row of allRows) if (row.table_name) names.add(row.table_name);
    return Array.from(names).sort((a, b) => a.localeCompare(b, "fa"));
  }, [allRows, tables]);

  const searched = useMemo(() => {
    const needle = normalizeSearch(deferredSearch.trim());
    return dateScoped.filter((row) => {
      if (tableFilter !== "all" && row.table_name !== tableFilter) return false;
      if (typeFilter !== "all" && row.type !== typeFilter) return false;
      if (!needle) return true;
      const haystack = normalizeSearch(
        [
          String(row.order_number),
          row.customer_name ?? "",
          row.customer_phone ?? "",
          row.table_name ?? "",
          ORDER_TYPE_LABELS[row.type],
          row.items_summary ?? "",
        ].join(" "),
      );
      return haystack.includes(needle);
    });
  }, [dateScoped, deferredSearch, tableFilter, typeFilter]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = { all: searched.length, open: 0, held: 0, completed: 0, voided: 0 };
    for (const row of searched) counts[row.status] += 1;
    return counts;
  }, [searched]);

  const filtered = useMemo(() => {
    const rows = statusFilter === "all" ? searched : searched.filter((row) => row.status === statusFilter);
    return [...rows].sort((a, b) => (sortDirection === "asc" ? 1 : -1) * compareRows(a, b, sortKey));
  }, [searched, sortDirection, sortKey, statusFilter]);

  const activeQueue = dateScoped.filter((row) => row.status === "open" || row.status === "held");
  const completedToday = dateScoped.filter((row) => row.status === "completed");
  const pendingApprovals = queue?.pendingWebsiteOrders ?? [];
  const filtersActive =
    Boolean(search.trim()) || statusFilter !== "all" || typeFilter !== "all" || tableFilter !== "all" || Boolean(dateFilter);
  const todayDisplay = queue?.businessDay?.businessDate
    ? formatJalali(queue.businessDay.businessDate)
    : formatJalali(new Date(), { timeZone });

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDirection((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDirection(key === "number" || key === "total" ? "desc" : "asc");
    }
  }

  function clearFilters() {
    setSearch("");
    setStatusFilter("all");
    setTypeFilter("all");
    setTableFilter("all");
    setDateFilter("");
  }

  async function decideApproval(id: string, decision: "accepted" | "rejected") {
    if (decision === "rejected" && rejectReason.trim().length < 3) {
      setApprovalError("دلیل رد سفارش را بنویسید.");
      return;
    }
    setApprovalBusyId(id);
    setApprovalError("");
    try {
      const { ok, data } = await api<{ error?: string }>(`/api/orders/${id}/website-approval`, {
        method: "POST",
        body: JSON.stringify({ decision, reason: decision === "rejected" ? rejectReason.trim() : undefined }),
      });
      if (!ok) {
        setApprovalError(errorMessage(data.error ?? "approval_failed"));
        return;
      }
      setRejectingId(null);
      setRejectReason("");
      await load(true);
    } catch {
      setApprovalError("ثبت تصمیم سفارش سایت انجام نشد.");
    } finally {
      setApprovalBusyId(null);
    }
  }

  async function submitNewOrder() {
    setNewBusy(true);
    setNewError("");
    setNewNotice("");
    try {
      if (isCafe && !newMenuItemId) {
        setNewError("یک قلم از منو انتخاب کنید یا از صندوق فروش استفاده کنید.");
        return;
      }
      const { ok, data } = await api<{ id?: string; error?: string }>("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          type: newType,
          tableId: isCafe && newType === "dine_in" && newTableId ? newTableId : undefined,
          guestCount: isCafe && newType === "dine_in" ? Number(newGuests) || undefined : undefined,
          note: newNote.trim() || undefined,
          items:
            isCafe && newMenuItemId
              ? [{ menuItemId: newMenuItemId, quantity: Math.max(1, Math.min(99, Number(newQuantity) || 1)) }]
              : undefined,
        }),
      });
      if (!ok) {
        setNewError(errorMessage(data.error ?? "order_create_failed"));
        return;
      }
      setNewOrderOpen(false);
      setNewNote("");
      setNewNotice("سفارش جدید در صف باز ثبت شد.");
      await load(true);
      if (data.id) {
        setDetailId(data.id);
        setDetailOpen(true);
      }
    } catch {
      setNewError("ثبت سفارش جدید انجام نشد.");
    } finally {
      setNewBusy(false);
    }
  }

  function openDetail(id: string) {
    setDetailId(id);
    setDetailOpen(true);
  }

  function closeDetail() {
    setDetailOpen(false);
    setDetailId(null);
    if (orderFromUrl) router.replace("/accounting/orders");
  }

  function askAssistant() {
    window.dispatchEvent(
      new CustomEvent(AI_ASK_EVENT, {
        detail: { text: "وضعیت صف سفارش‌های امروز، سفارش‌های در انتظار تأیید و فروش تکمیل‌شده را تحلیل کن." },
      }),
    );
  }

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${styles.page}`}>
        <header className={styles.command} data-tour-id="page.header">
          <div className={styles.commandTop}>
            <div className={styles.commandTitle}>
              <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
                سفارش‌ها
              </h1>
              <span className={styles.syncPill} aria-live="polite">
                <span className={styles.liveDot} aria-hidden="true" />
                روز کاری {todayDisplay}
                <span className={styles.syncUpdate}> · آخرین به‌روزرسانی: {updateLabel(lastUpdated, timeZone)}</span>
              </span>
            </div>
            <div className={styles.commandActions}>
              {permissions.canEdit ? (
                isCafe ? (
                  <V18Button variant="primary" size="sm" icon={PlusIcon} onClick={() => setNewOrderOpen(true)}>
                    ثبت سفارش جدید
                  </V18Button>
                ) : (
                  <Link className="v18-btn is-primary is-sm" href="/accounting/pos">
                    <PlusIcon size={14} aria-hidden="true" />
                    ثبت فاکتور جدید
                  </Link>
                )
              ) : null}
              <Link className="v18-btn is-sm" href="/accounting/orders/history">
                <ClockIcon size={14} aria-hidden="true" />
                تاریخچه سفارش‌ها
              </Link>
              <V18Button size="sm" icon={RefreshCwIcon} busy={refreshing} onClick={() => void load(true)}>
                به‌روزرسانی
              </V18Button>
              <KnowledgeHelpButton section="orders" showLabel className="v18-btn is-sm" />
            </div>
          </div>

          <div className={styles.commandBottom}>
            <div className={styles.inlineFilters}>
              <label className={styles.filterSelect}>
                <span>شیفت</span>
                <select value={shiftId} onChange={(event) => setShiftId(event.target.value)} aria-label="انتخاب شیفت">
                  <option value="all">همهٔ شیفت‌های امروز</option>
                  <option value="current">شیفت فعلی</option>
                  {(queue?.shifts ?? []).map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {shiftLabel(shift, timeZone)}
                    </option>
                  ))}
                </select>
              </label>

              {isCafe ? (
                <label className={styles.filterSelect}>
                  <span>میز</span>
                  <select value={tableFilter} onChange={(event) => setTableFilter(event.target.value)} aria-label="انتخاب میز">
                    <option value="all">همهٔ میزها</option>
                    {tableOptions.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}

              <div className={styles.dateWrap}>
                <JalaliDatePicker
                  value={dateFilter}
                  onChange={setDateFilter}
                  ariaLabel="تاریخ سفارش"
                  placeholder={`امروز · ${formatJalali(new Date(), { timeZone })}`}
                  className={styles.filterDate}
                  timeZone={timeZone}
                />
              </div>

              <span className={styles.syncPill}>واحد: {money.unitLabel}</span>
            </div>

            <button
              type="button"
              className={styles.infoButton}
              aria-expanded={infoOpen}
              aria-controls="orders-day-help"
              onClick={() => setInfoOpen((open) => !open)}
            >
              <InfoIcon size={14} aria-hidden="true" />
              توضیح بازه روز کاری
            </button>
          </div>

          {infoOpen ? (
            <div className={styles.helperBody} id="orders-day-help" role="region" aria-label="توضیح بازه روز کاری">
              سفارش‌های بسته‌شدهٔ روز کاری جاری در این جدول نمایش داده می‌شوند و صف سفارش‌های باز لحظه‌ای است. برای مرور سفارش‌های
              روزها و شیفت‌های پیشین از صفحهٔ{" "}
              <Link href="/accounting/orders/history" className={styles.historyLink}>
                تاریخچهٔ سفارش‌ها
              </Link>{" "}
              استفاده کنید.
            </div>
          ) : null}
        </header>

        {error ? <p className={styles.errorBox}>{error}</p> : null}
        {newNotice ? <p className={styles.notice}>{newNotice}</p> : null}

        <section className={styles.serviceBar} aria-label="شاخص‌های زندهٔ سرویس و سفارش‌ها">
          <span className={`${styles.crosshair} ${styles.tr}`} aria-hidden="true">+</span>
          <span className={`${styles.crosshair} ${styles.tl}`} aria-hidden="true">+</span>
          <span className={`${styles.crosshair} ${styles.br}`} aria-hidden="true">+</span>
          <span className={`${styles.crosshair} ${styles.bl}`} aria-hidden="true">+</span>
          <div className={`${styles.serviceGrid} ${!isCafe ? styles.serviceGridThree : ""}`}>
            <div className={styles.serviceMetric}>
              <div className={styles.serviceLabel}>
                <span>صف باز و نگه‌داشته</span>
                <ClockIcon size={14} aria-hidden="true" />
              </div>
              <div className={styles.serviceValue}>
                {toPersianDigits(activeQueue.length)} سفارش فعال
              </div>
              <div className={styles.serviceSub}>
                <MoneyValue value={sumAmounts(activeQueue)} /> <span className={styles.unit}>{money.unitLabel}</span> در جریان
              </div>
            </div>

            {isCafe ? (
              <button
                type="button"
                className={`${styles.serviceMetric} ${pendingApprovals.length ? styles.isAlert : styles.isClear}`}
                onClick={() => {
                  setApprovalJump(true);
                  document.getElementById("approval-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }}
              >
                <div className={styles.serviceLabel}>
                  <span>در انتظار تأیید سایت</span>
                  <AlertTriangleIcon size={14} aria-hidden="true" />
                </div>
                <div className={styles.serviceValue}>
                  {pendingApprovals.length
                    ? `${toPersianDigits(pendingApprovals.length)} سفارش جدید`
                    : "بدون سفارش جدید"}
                </div>
                <div className={styles.serviceSub}>
                  {pendingApprovals.length
                    ? "کلیک برای بررسی و ارسال به آشپزخانه ←"
                    : "همهٔ سفارش‌های سایت بررسی شده‌اند"}
                </div>
              </button>
            ) : (
              <div className={styles.serviceMetric}>
                <div className={styles.serviceLabel}>
                  <span>تکمیل‌شدهٔ امروز</span>
                  <CheckCircle2Icon size={14} aria-hidden="true" />
                </div>
                <div className={styles.serviceValue}>{toPersianDigits(completedToday.length)} سفارش</div>
                <div className={styles.serviceSub}>
                  <MoneyValue value={sumAmounts(completedToday)} /> <span className={styles.unit}>{money.unitLabel}</span> تسویه‌شده
                </div>
              </div>
            )}

            {isCafe ? (
              <div className={styles.serviceMetric}>
                <div className={styles.serviceLabel}>
                  <span>میانگین هر سفارش</span>
                  <ReceiptTextIcon size={14} aria-hidden="true" />
                </div>
                <div className={styles.serviceValue}>
                  <MoneyValue
                    value={
                      completedToday.length
                        ? (BigInt(sumAmounts(completedToday)) / BigInt(completedToday.length)).toString()
                        : "0"
                    }
                  />{" "}
                  <span className={styles.unit}>{money.unitLabel}</span>
                </div>
                <div className={styles.serviceSub}>میانگین سفارش‌های تسویه‌شدهٔ امروز</div>
              </div>
            ) : null}

            <div className={styles.serviceMetric}>
              <div className={styles.serviceLabel}>
                <span>شیفت و آماده‌سازی</span>
                <SparklesIcon size={14} aria-hidden="true" />
              </div>
              <div className={styles.serviceValue}>
                {selectedShift
                  ? selectedShift.employeeName
                  : shiftStartedAt
                    ? "شیفت جاری"
                    : "بدون شیفت باز"}
              </div>
              <div className={styles.serviceSub}>
                {selectedShift
                  ? `از ${formatJalali(selectedShift.startedAt, { withTime: true, timeZone })}`
                  : shiftStartedAt
                    ? `از ${formatJalali(shiftStartedAt, { withTime: true, timeZone })}`
                    : "بازه بر اساس روز کاری شعبه"}
              </div>
            </div>
          </div>
        </section>

        {isCafe && pendingApprovals.length > 0 ? (
          <section className={styles.approvalSection} id="approval-section" aria-label="سفارش‌های سایت در انتظار تأیید">
            <div className={`${styles.approvalCard} ${approvalJump ? styles.pulse : ""}`}>
              <div className={styles.approvalHead}>
                <div className={styles.approvalTitle}>
                  <AlertTriangleIcon size={16} aria-hidden="true" style={{ color: "var(--v18-warn)" }} />
                  <h2>در انتظار تأیید</h2>
                  <V18Pill tone="warn">{toPersianDigits(pendingApprovals.length)} سفارش</V18Pill>
                </div>
                <span className={styles.approvalNotice}>سفارش سایت تا تأیید شما به آشپزخانه نمی‌رود.</span>
              </div>
              {approvalError ? <p className={styles.errorBox} style={{ margin: 16 }}>{approvalError}</p> : null}
              <div className={styles.approvalList}>
                {pendingApprovals.map((row) => (
                  <article key={row.id} className={styles.approvalRow}>
                    <div className={styles.approvalMain}>
                      <div className={styles.approvalInfo}>
                        <div className={styles.approvalInfoTop}>
                          <strong>سفارش سایت #{toPersianDigits(row.orderNumber)}</strong>
                          <V18Pill tone={row.hasPayment ? "positive" : "neutral"}>
                            {row.hasPayment ? "پرداخت‌شده آنلاین" : "پرداخت در محل"}
                          </V18Pill>
                          {row.tableName ? <span className={styles.statusPill}>{row.tableName}</span> : null}
                        </div>
                        <div className={styles.approvalMeta}>
                          <span>{row.customerName ?? "مشتری مهمان"}</span>
                          {row.customerPhone ? <span dir="ltr">{toPersianDigits(row.customerPhone)}</span> : null}
                          <span>{toPersianDigits(row.itemCount)} قلم</span>
                          <span>{formatJalali(row.openedAt, { withTime: true, timeZone })}</span>
                        </div>
                        {row.note ? <p className={styles.orderItemsSub}>{row.note}</p> : null}
                      </div>
                      <div style={{ textAlign: "left" }}>
                        <div className={styles.amountCell}>
                          <MoneyValue value={row.total} /> <small>{money.unitLabel}</small>
                        </div>
                        <div className={styles.approvalActions} style={{ justifyContent: "flex-end", marginTop: 8 }}>
                          <V18Button
                            variant="primary"
                            size="sm"
                            icon={CheckCircle2Icon}
                            busy={approvalBusyId === row.id}
                            onClick={() => void decideApproval(row.id, "accepted")}
                          >
                            تأیید و ارسال به آشپزخانه
                          </V18Button>
                          <V18Button
                            size="sm"
                            icon={XIcon}
                            onClick={() => {
                              setRejectingId(rejectingId === row.id ? null : row.id);
                              setRejectReason("");
                            }}
                          >
                            رد سفارش
                          </V18Button>
                        </div>
                      </div>
                    </div>

                    {rejectingId === row.id ? (
                      <div className={styles.rejectPanel}>
                        {row.hasPayment ? (
                          <div className={styles.refundWarn}>
                            <AlertTriangleIcon size={14} aria-hidden="true" />
                            <span>این سفارش پیش از تأیید پرداخت شده است؛ با رد آن، بازپرداخت آنلاین در صف بازپرداخت قرار می‌گیرد.</span>
                          </div>
                        ) : null}
                        <div className={styles.rejectPresets}>
                          {REJECT_PRESETS.map((preset) => (
                            <button
                              key={preset}
                              type="button"
                              className={styles.presetChip}
                              onClick={() => setRejectReason(preset)}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                        <textarea
                          className={styles.rejectTextarea}
                          value={rejectReason}
                          onChange={(event) => setRejectReason(event.target.value)}
                          placeholder="دلیل رد سفارش را بنویسید…"
                          aria-label="دلیل رد سفارش"
                        />
                        <div className={styles.rejectFoot}>
                          <V18Button size="sm" variant="ghost" onClick={() => setRejectingId(null)}>
                            انصراف
                          </V18Button>
                          <V18Button
                            variant="danger"
                            size="sm"
                            busy={approvalBusyId === row.id}
                            onClick={() => void decideApproval(row.id, "rejected")}
                          >
                            ثبت رد سفارش
                          </V18Button>
                        </div>
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            </div>
          </section>
        ) : null}

        <OrderChangeApprovalsPanel timeZone={timeZone} onChanged={() => void load(true)} />

        <section className={styles.panel} aria-labelledby="orders-queue-title">
          <div className={styles.panelHead}>
            <div>
              <h2 id="orders-queue-title">صف سفارش‌ها</h2>
              <p>جدول مرتب‌سازی‌شدنی سفارش‌های روز کاری جاری — برای جزئیات روی هر سطر کلیک کنید</p>
            </div>
            <span className={styles.panelCount}>{toPersianDigits(filtered.length)} سفارش</span>
          </div>

          <div className={styles.tableToolbar}>
            <div className={styles.toolbarStart}>
              <label className={styles.searchField}>
                <SearchIcon size={14} aria-hidden="true" />
                <input
                  className={styles.searchInput}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="شماره، مشتری، نوع یا میز…"
                  aria-label="جستجو در سفارش‌ها"
                  maxLength={200}
                />
                {search ? (
                  <button type="button" className={styles.searchClear} onClick={() => setSearch("")} aria-label="پاک کردن جستجو">
                    <XIcon size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </label>

              <div className={styles.chipGroup} role="tablist" aria-label="فیلتر وضعیت سفارش">
                {(["all", "open", "held", "completed", "voided"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === key}
                    className={`${styles.chipTab} ${statusFilter === key ? styles.isActive : ""}`}
                    onClick={() => setStatusFilter(key)}
                  >
                    {key === "all" ? "همه" : ORDER_STATUS_LABELS[key]}
                    <span className={styles.chipCount}>{toPersianDigits(statusCounts[key])}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.toolbarEnd}>
              {isCafe ? (
                <div className={styles.typeChips} aria-label="فیلتر نوع سفارش">
                  {(["dine_in", "takeaway", "delivery"] as const).map((type) => (
                    <button
                      key={type}
                      type="button"
                      className={`${styles.typeChip} ${typeFilter === type ? styles.isActive : ""}`}
                      onClick={() => setTypeFilter(typeFilter === type ? "all" : type)}
                    >
                      {ORDER_TYPE_LABELS[type]}
                    </button>
                  ))}
                </div>
              ) : null}
              {filtersActive ? (
                <V18Button size="sm" variant="ghost" icon={XIcon} onClick={clearFilters}>
                  پاک‌کردن فیلترها
                </V18Button>
              ) : null}
            </div>
          </div>

          {loading && !queue ? (
            <div aria-label="در حال بارگذاری صف سفارش‌ها" aria-busy="true"><V18Skeleton className={styles.skeletonRow} /></div>
          ) : filtered.length === 0 ? (
            <div className={styles.emptyState}>
              <ShoppingBagIcon size={28} aria-hidden="true" />
              <span>سفارشی با این فیلترها پیدا نشد.</span>
            </div>
          ) : (
            <DataTable
              caption="صف سفارش‌های روز کاری جاری"
              frame={false}
              className={styles.tableWrap}
              tableClassName={styles.table}
            >
              <DataTableHead>
                <Th>
                  <button type="button" className={`${styles.thSort} ${sortKey === "number" ? styles.isSorted : ""}`} onClick={() => toggleSort("number")}>
                    شماره و اقلام سفارش <span className={styles.sortArrow}>↕</span>
                  </button>
                </Th>
                {isCafe ? (
                  <Th>
                    <button type="button" className={`${styles.thSort} ${sortKey === "table" ? styles.isSorted : ""}`} onClick={() => toggleSort("table")}>
                      میز / نوع <span className={styles.sortArrow}>↕</span>
                    </button>
                  </Th>
                ) : null}
                <Th>
                  <button type="button" className={`${styles.thSort} ${sortKey === "customer" ? styles.isSorted : ""}`} onClick={() => toggleSort("customer")}>
                    مشتری و پرداخت <span className={styles.sortArrow}>↕</span>
                  </button>
                </Th>
                <Th>
                  <button type="button" className={`${styles.thSort} ${sortKey === "status" ? styles.isSorted : ""}`} onClick={() => toggleSort("status")}>
                    وضعیت <span className={styles.sortArrow}>↕</span>
                  </button>
                </Th>
                <Th>
                  <button type="button" className={`${styles.thSort} ${sortKey === "time" ? styles.isSorted : ""}`} onClick={() => toggleSort("time")}>
                    زمان <span className={styles.sortArrow}>↕</span>
                  </button>
                </Th>
                <Th>
                  <button type="button" className={`${styles.thSort} ${sortKey === "total" ? styles.isSorted : ""}`} onClick={() => toggleSort("total")}>
                    مبلغ ({money.unitLabel}) <span className={styles.sortArrow}>↕</span>
                  </button>
                </Th>
                <Th aria-label="مشاهده" />
              </DataTableHead>
              <DataTableBody>
                {filtered.map((row) => (
                  <DataTableRow key={row.id} onClick={() => openDetail(row.id)}>
                    <Td className={styles.tdPrimary}>
                      <div className={styles.numberCell}>
                        <span className={`${styles.statusRail} ${styles[`is${row.status[0].toUpperCase()}${row.status.slice(1)}`]}`} aria-hidden="true" />
                        <div className={styles.orderTitleCell}>
                          <strong>#{toPersianDigits(row.order_number)}</strong>
                          <span className={styles.orderItemsSub}>{row.items_summary || "بدون قلم ثبت‌شده"}</span>
                        </div>
                      </div>
                    </Td>
                    {isCafe ? (
                      <Td className={styles.tdCafe}>
                        <div className={styles.typeCell}>
                          {row.table_name ? <span className={styles.tableBadge}>{row.table_name}</span> : null}
                          <span>{ORDER_TYPE_LABELS[row.type]}</span>
                        </div>
                      </Td>
                    ) : null}
                    <Td className={styles.tdCustomer}>
                      <div className={styles.customerCell}>
                        <strong>{row.customer_name ?? "مشتری متفرقه"}</strong>
                        <small>{row.customer_phone ? toPersianDigits(row.customer_phone) : "بدون شمارهٔ تماس"}</small>
                      </div>
                    </Td>
                    <Td className={styles.tdStatus}>
                      <span className={`${styles.statusPill} ${styles[`is${row.status[0].toUpperCase()}${row.status.slice(1)}`]}`}>
                        {ORDER_STATUS_LABELS[row.status]}
                      </span>
                    </Td>
                    <Td className={styles.tdTime}>
                      <span>{formatJalali(row.opened_at, { withTime: true, timeZone })}</span>
                    </Td>
                    <Td className={styles.tdAmount}>
                      <div className={styles.amountCell}>
                        <MoneyValue value={row.total} />
                      </div>
                    </Td>
                    <Td className={styles.tdArrow}>
                      <span className={styles.inspectHint} aria-hidden="true">
                        <ArrowLeftIcon size={15} />
                      </span>
                    </Td>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>
          )}

          <div className={styles.footStrip}>
            <span>نمایش سفارش‌های روز کاری جاری{dateFilter ? ` · ${formatJalali(`${dateFilter}T12:00:00Z`)}` : ""}</span>
            <Link href="/accounting/orders/history" className={styles.historyLink}>
              مشاهدهٔ تاریخچهٔ کامل سفارش‌ها و فاکتورهای گذشته
              <ArrowLeftIcon size={14} aria-hidden="true" />
            </Link>
          </div>
        </section>

        <footer className={styles.footStrip}>
          <span>بیزامیز · مدیریت سفارش‌ها · روز کاری {todayDisplay}</span>
          <button type="button" className={styles.historyLink} onClick={askAssistant}>
            <SparklesIcon size={14} aria-hidden="true" />
            تحلیل صف با دستیار
          </button>
        </footer>

      <OrderDrawerV19
        orderId={detailId}
        open={detailOpen}
        onClose={closeDetail}
        isCafe={isCafe}
        permissions={permissions}
        timeZone={timeZone}
        onChanged={() => void load(true)}
      />

      <V18SlideOver
        open={newOrderOpen}
        onClose={() => setNewOrderOpen(false)}
        title="ثبت سفارش جدید"
        eyebrow="صف باز شیفت جاری"
        footer={
          <div className={styles.actionGrid} style={{ width: "100%" }}>
            <V18Button size="sm" variant="ghost" onClick={() => setNewOrderOpen(false)}>
              انصراف
            </V18Button>
            {isCafe ? (
              <V18Button
                size="sm"
                variant="primary"
                icon={CheckCircle2Icon}
                busy={newBusy}
                disabled={menuItems.length === 0}
                onClick={() => void submitNewOrder()}
              >
                ثبت در صف باز
              </V18Button>
            ) : null}
          </div>
        }
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className={styles.notice}>
            برای فاکتور چندقلمی یا بارکدخوان از صندوق فروش استفاده کنید؛ این فرم سفارش را در صف باز ثبت می‌کند.
          </div>
          {canUsePos ? (
            <Link className={styles.linkButton} href="/accounting/pos">
              رفتن به صندوق فروش
              <ArrowLeftIcon size={14} aria-hidden="true" />
            </Link>
          ) : null}
          {newError ? <p className={styles.errorBox}>{newError}</p> : null}
          {isCafe ? (
            <div className={styles.formRow}>
              <label className={styles.formField}>
                <span>نوع سفارش</span>
                <select className={styles.input} value={newType} onChange={(event) => setNewType(event.target.value as OrderType)}>
                  <option value="dine_in">حضوری</option>
                  <option value="takeaway">بیرون‌بر</option>
                  <option value="delivery">ارسالی</option>
                </select>
              </label>
              <label className={styles.formField}>
                <span>میز</span>
                <select
                  className={styles.input}
                  value={newTableId}
                  onChange={(event) => setNewTableId(event.target.value)}
                  disabled={newType !== "dine_in"}
                >
                  <option value="">بدون میز</option>
                  {tables
                    .filter((table) => table.status !== "out_of_service")
                    .map((table) => (
                      <option key={table.id} value={table.id}>
                        {table.name}
                        {table.zone ? ` · ${table.zone}` : ""}
                      </option>
                    ))}
                </select>
              </label>
            </div>
          ) : null}
          {isCafe && newType === "dine_in" ? (
            <label className={styles.formField}>
              <span>تعداد مهمان</span>
              <select className={styles.input} value={newGuests} onChange={(event) => setNewGuests(event.target.value)}>
                {[1, 2, 3, 4, 6, 8, 10].map((count) => (
                  <option key={count} value={count}>
                    {toPersianDigits(count)} نفر
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {isCafe ? (
            <div className={styles.formRow}>
              <label className={styles.formField}>
                <span>قلم سریع</span>
                <select
                  className={styles.input}
                  value={newMenuItemId}
                  onChange={(event) => setNewMenuItemId(event.target.value)}
                >
                  {menuItems.length === 0 ? <option value="">منویی برای این شعبه ثبت نشده</option> : null}
                  {menuItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} — {money.format(item.price, { withUnit: false })} {money.unitLabel}
                    </option>
                  ))}
                </select>
              </label>
              <label className={styles.formField}>
                <span>تعداد</span>
                <select className={styles.input} value={newQuantity} onChange={(event) => setNewQuantity(event.target.value)}>
                  {[1, 2, 3, 4, 5, 6, 8, 10].map((count) => (
                    <option key={count} value={count}>
                      {toPersianDigits(count)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}
          <label className={styles.formField}>
            <span>یادداشت سفارش</span>
            <textarea
              className={styles.textarea}
              value={newNote}
              onChange={(event) => setNewNote(event.target.value)}
              placeholder="مثلاً: کم‌شکر یا بدون یخ…"
              maxLength={500}
            />
          </label>
          <p className={styles.unit}>
            شمارهٔ سفارش پس از ثبت به‌صورت خودکار صادر می‌شود و در صف همین صفحه دیده می‌شود.
          </p>
        </div>
        </V18SlideOver>
      </div>
    </div>
  );
}
