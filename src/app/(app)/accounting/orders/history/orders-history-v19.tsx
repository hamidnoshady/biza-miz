"use client";

/**
 * `/accounting/orders/history` — the V19 archive for every business type.
 *
 * The backend owns the period, shift, payment-method and status filters and
 * returns both the page rows and the KPI summary from the same predicate; the
 * page never recomputes money from the current page. The inspector is the same
 * left-edge drawer the live queue uses, so print/amend/refund behave alike.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftIcon,
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  InfoIcon,
  PrinterIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  SearchIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { api, errorMessage } from "@/app/dashboard/ui";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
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
import {
  formatJalali,
  jalaliMonthLength,
  jalaliToIsoDate,
  todayJalali,
} from "@/lib/jalali";
import { OrderDrawerV19, type OrderDrawerPermissions } from "../order-drawer-v19";
import styles from "../orders-v19.module.css";
import {
  MoneyValue,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
  paymentMethodLabel,
  type OrderStatus,
  type OrderType,
} from "../orders-v19-shared";

type HistoryStatus = "all" | "completed" | "refunded" | "voided";
type HistoryType = "all" | OrderType;
type PaymentFilter = "all" | "cash" | "card" | "online" | "credit";
type SortKey = "date" | "number" | "total" | "status";

interface HistoryOrder {
  id: string;
  order_number: string;
  type: OrderType;
  status: OrderStatus;
  table_name: string | null;
  customer_name: string | null;
  customer_phone: string | null;
  total: string;
  opened_at: string;
  closed_at: string | null;
  items_summary: string;
  payment_methods: string[];
  refunded: boolean;
}

interface HistoryResponse {
  orders: HistoryOrder[];
  page: number;
  pageSize: number;
  pageCount: number;
  totalCount: number;
  periodTotalCount: number;
  statusCounts: Record<"all" | "open" | "held" | "completed" | "voided" | "refunded", number>;
  summary: {
    revenue: string;
    settledCount: number;
    refundsAndVoids: string;
    averageOrder: string;
  };
  shifts: { id: string; employeeName: string; startedAt: string; endedAt: string | null }[];
  timeZone: string;
  error?: string;
}

const PAGE_SIZE = 25;
const EXPORT_PAGE_SIZE = 100;
const EXPORT_MAX_PAGES = 40;

function isoDaysAgo(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

function shiftLabel(shift: HistoryResponse["shifts"][number], timeZone: string): string {
  const start = formatJalali(shift.startedAt, { withMonthName: true, withTime: true, timeZone });
  const end = shift.endedAt ? formatJalali(shift.endedAt, { withTime: true, timeZone }) : "در حال انجام";
  return `${shift.employeeName} · ${start} تا ${end}`;
}

function dateLabel(iso: string | null): string {
  if (!iso) return "—";
  try {
    return formatJalali(`${iso}T12:00:00Z`);
  } catch {
    return "—";
  }
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

export function OrdersHistoryV19({
  isCafe,
  permissions,
  canReviewShifts,
  initialOrderId = null,
}: {
  isCafe: boolean;
  permissions: OrderDrawerPermissions;
  canReviewShifts: boolean;
  initialOrderId?: string | null;
}) {
  const money = useMoney();
  const router = useRouter();
  const orderFromUrl = initialOrderId;
  const [from, setFrom] = useState(() => isoDaysAgo(6));
  const [to, setTo] = useState(() => isoDaysAgo(0));
  const [shiftId, setShiftId] = useState("all");
  const [paymentMethod, setPaymentMethod] = useState<PaymentFilter>("all");
  const [status, setStatus] = useState<HistoryStatus>("all");
  const [type, setType] = useState<HistoryType>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<SortKey>("date");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [result, setResult] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [infoOpen, setInfoOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(orderFromUrl);
  const [detailOpen, setDetailOpen] = useState(Boolean(orderFromUrl));
  const requestId = useRef(0);
  const deferredSearch = useDeferredValue(search);
  const timeZone = result?.timeZone ?? "Asia/Tehran";

  const queryString = useMemo(() => {
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (shiftId !== "all") params.set("shiftId", shiftId);
    if (paymentMethod !== "all") params.set("paymentMethod", paymentMethod);
    if (status !== "all") params.set("status", status);
    if (type !== "all") params.set("type", type);
    const q = deferredSearch.trim();
    if (q) params.set("q", q);
    params.set("sort", sort);
    params.set("dir", direction);
    return params.toString();
  }, [deferredSearch, direction, from, page, paymentMethod, shiftId, sort, status, to, type]);

  const load = useCallback(async () => {
    const current = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const { ok, data } = await api<HistoryResponse>(`/api/orders/history?${queryString}`);
      if (current !== requestId.current) return;
      if (!ok) {
        setError(errorMessage(data.error ?? "history_load_failed"));
        return;
      }
      setResult(data);
    } catch {
      if (current === requestId.current) setError("ارتباط با تاریخچهٔ سفارش‌ها برقرار نشد.");
    } finally {
      if (current === requestId.current) setLoading(false);
    }
  }, [queryString]);

  useEffect(() => {
    void load();
    return () => {
      requestId.current += 1;
    };
  }, [load]);

  function changePage(next: number) {
    setPage(next);
  }

  function changeSort(key: SortKey) {
    if (sort === key) setDirection((current) => (current === "asc" ? "desc" : "asc"));
    else {
      setSort(key);
      setDirection(key === "date" ? "desc" : "asc");
    }
    setPage(1);
  }

  function applyShortcut(kind: "week" | "month") {
    if (kind === "week") {
      setFrom(isoDaysAgo(6));
      setTo(isoDaysAgo(0));
    } else {
      const today = todayJalali(timeZone);
      setFrom(jalaliToIsoDate(today.jy, today.jm, 1));
      setTo(jalaliToIsoDate(today.jy, today.jm, jalaliMonthLength(today.jy, today.jm)));
    }
    setPage(1);
  }

  function clearFilters() {
    setFrom(isoDaysAgo(6));
    setTo(isoDaysAgo(0));
    setShiftId("all");
    setPaymentMethod("all");
    setStatus("all");
    setType("all");
    setSearch("");
    setSort("date");
    setDirection("desc");
    setPage(1);
  }

  const active =
    Boolean(search.trim()) ||
    shiftId !== "all" ||
    paymentMethod !== "all" ||
    status !== "all" ||
    type !== "all" ||
    from !== isoDaysAgo(6) ||
    to !== isoDaysAgo(0);

  const pageStart = result && result.totalCount > 0 ? (result.page - 1) * result.pageSize + 1 : 0;
  const pageEnd = result ? Math.min(result.page * result.pageSize, result.totalCount) : 0;

  async function exportCsv() {
    setExporting(true);
    setError("");
    setNotice("");
    try {
      const base = new URLSearchParams(queryString);
      base.delete("page");
      base.delete("pageSize");
      const rows: HistoryOrder[] = [];
      let pageCount = 1;
      for (let index = 1; index <= EXPORT_MAX_PAGES; index += 1) {
        base.set("page", String(index));
        base.set("pageSize", String(EXPORT_PAGE_SIZE));
        const { ok, data } = await api<HistoryResponse>(`/api/orders/history?${base.toString()}`);
        if (!ok) {
          setError(errorMessage(data.error ?? "export_failed"));
          return;
        }
        rows.push(...data.orders);
        pageCount = data.pageCount;
        if (index >= pageCount) break;
      }
      const header = ["شماره سفارش", "نوع", "وضعیت", "میز", "مشتری", "تلفن", "زمان ثبت", "زمان تسویه", "روش پرداخت", "مبلغ"];
      const lines = rows.map((row) =>
        [
          toPersianDigits(row.order_number),
          ORDER_TYPE_LABELS[row.type],
          row.refunded ? "بازپرداخت‌شده" : ORDER_STATUS_LABELS[row.status],
          row.table_name ?? "",
          row.customer_name ?? "",
          row.customer_phone ? toPersianDigits(row.customer_phone) : "",
          formatJalali(row.opened_at, { withTime: true, timeZone }),
          row.closed_at ? formatJalali(row.closed_at, { withTime: true, timeZone }) : "",
          row.payment_methods.map(paymentMethodLabel).join("، "),
          money.formatText(row.total, { withUnit: false }),
        ]
          .map((value) => csvCell(String(value)))
          .join(","),
      );
      const blob = new Blob([`\uFEFF${[header.map(csvCell).join(","), ...lines].join("\r\n")}`], {
        type: "text/csv;charset=utf-8;",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `orders-history-${from}-${to}.csv`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setNotice(`${toPersianDigits(rows.length)} سفارش در خروجی اکسل ذخیره شد.`);
    } catch {
      setError("ساخت خروجی اکسل انجام نشد.");
    } finally {
      setExporting(false);
    }
  }

  function openDetail(id: string) {
    setDetailId(id);
    setDetailOpen(true);
  }

  function closeDetail() {
    setDetailOpen(false);
    setDetailId(null);
    if (orderFromUrl) router.replace("/accounting/orders/history");
  }

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${styles.page}`}>
      <header className={styles.command} data-tour-id="page.header">
        <div className={styles.commandTop}>
          <div className={styles.commandTitle}>
            <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
              تاریخچه سفارش‌ها
            </h1>
            <span className={styles.syncPill}>
              <span className={styles.liveDot} aria-hidden="true" />
              آرشیو سفارش‌ها و فاکتورها · از {dateLabel(from)} تا {dateLabel(to)}
            </span>
          </div>
          <div className={styles.commandActions}>
            <Link className="v18-btn is-sm is-primary" href="/accounting/orders">
              <ReceiptTextIcon size={14} aria-hidden="true" />
              بازگشت به صف سفارش‌ها
            </Link>
            <V18Button size="sm" icon={DownloadIcon} busy={exporting} onClick={() => void exportCsv()}>
              خروجی اکسل
            </V18Button>
            <V18Button size="sm" icon={PrinterIcon} onClick={() => window.print()}>
              چاپ
            </V18Button>
            <V18Button size="sm" icon={RefreshCwIcon} busy={loading} onClick={() => void load()}>
              به‌روزرسانی
            </V18Button>
          </div>
        </div>

        <div className={styles.commandBottom}>
          <div className={styles.inlineFilters}>
            <div className={styles.dateWrap}>
              <span className={styles.unit}>از تاریخ</span>
              <JalaliDatePicker
                value={from}
                onChange={(value) => {
                  setFrom(value);
                  setPage(1);
                }}
                ariaLabel="از تاریخ"
                placeholder="از تاریخ"
                className={styles.filterDate}
                timeZone={timeZone}
              />
            </div>
            <div className={styles.dateWrap}>
              <span className={styles.unit}>تا تاریخ</span>
              <JalaliDatePicker
                value={to}
                onChange={(value) => {
                  setTo(value);
                  setPage(1);
                }}
                ariaLabel="تا تاریخ"
                placeholder="تا تاریخ"
                className={styles.filterDate}
                timeZone={timeZone}
              />
            </div>

            <button type="button" className={styles.typeChip} onClick={() => applyShortcut("week")}>
              ۷ روز اخیر
            </button>
            <button type="button" className={styles.typeChip} onClick={() => applyShortcut("month")}>
              کل ماه
            </button>

            {canReviewShifts ? (
              <label className={styles.filterSelect}>
                <span>شیفت</span>
                <select
                  value={shiftId}
                  onChange={(event) => {
                    setShiftId(event.target.value);
                    setPage(1);
                  }}
                  aria-label="فیلتر شیفت"
                >
                  <option value="all">همهٔ شیفت‌ها</option>
                  {(result?.shifts ?? []).map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {shiftLabel(shift, timeZone)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className={styles.filterSelect}>
              <span>پرداخت</span>
              <select
                value={paymentMethod}
                onChange={(event) => {
                  setPaymentMethod(event.target.value as PaymentFilter);
                  setPage(1);
                }}
                aria-label="فیلتر روش پرداخت"
              >
                <option value="all">همه</option>
                <option value="cash">نقدی</option>
                <option value="card">کارت‌خوان</option>
                <option value="online">آنلاین</option>
                <option value="credit">نسیه</option>
              </select>
            </label>

            <span className={styles.syncPill}>واحد: {money.unitLabel}</span>
          </div>

          <button
            type="button"
            className={styles.infoButton}
            aria-expanded={infoOpen}
            aria-controls="history-help"
            onClick={() => setInfoOpen((open) => !open)}
          >
            <InfoIcon size={14} aria-hidden="true" />
            توضیح آرشیو سفارش‌ها
          </button>
        </div>

        {infoOpen ? (
          <div className={styles.helperBody} id="history-help" role="region" aria-label="توضیح آرشیو سفارش‌ها">
            این صفحه شامل سفارش‌های تسویه‌شده، باطل‌شده و بازپرداخت‌شده در همهٔ شیفت‌ها و روزهای کاری است. فیلتر بازهٔ تاریخ
            شمسی، شیفت و روش پرداخت، شاخص‌های خلاصهٔ بالای صفحه را نیز به‌صورت لحظه‌ای به‌روزرسانی می‌کند.
          </div>
        ) : null}
      </header>

      {error ? <p className={styles.errorBox}>{error}</p> : null}
      {notice ? <p className={styles.notice}>{notice}</p> : null}

      <section className={styles.serviceBar} aria-label="خلاصهٔ کل بازهٔ انتخاب‌شده (مستقل از فیلتر وضعیت و جستجو)">
        <span className={`${styles.crosshair} ${styles.tr}`} aria-hidden="true">+</span>
        <span className={`${styles.crosshair} ${styles.tl}`} aria-hidden="true">+</span>
        <span className={`${styles.crosshair} ${styles.br}`} aria-hidden="true">+</span>
        <span className={`${styles.crosshair} ${styles.bl}`} aria-hidden="true">+</span>
        <div className={styles.serviceGrid}>
          <div className={styles.serviceMetric}>
            <div className={styles.serviceLabel}>
              <span>مجموع فروش بازه</span>
              <WalletIcon size={14} aria-hidden="true" />
            </div>
            <div className={styles.serviceValue}>
              <MoneyValue value={result?.summary.revenue ?? "0"} /> <small>{money.unitLabel}</small>
            </div>
            <div className={styles.serviceSub}>بر اساس سفارش‌های تکمیل‌شده</div>
          </div>
          <div className={styles.serviceMetric}>
            <div className={styles.serviceLabel}>
              <span>تعداد تسویه‌شده</span>
              <CheckCircle2Icon size={14} aria-hidden="true" />
            </div>
            <div className={styles.serviceValue}>{toPersianDigits(result?.summary.settledCount ?? 0)} سفارش</div>
            <div className={styles.serviceSub}>در بازهٔ فیلترشده</div>
          </div>
          <div className={styles.serviceMetric}>
            <div className={styles.serviceLabel}>
              <span>بازپرداخت و ابطال</span>
              <ReceiptTextIcon size={14} aria-hidden="true" />
            </div>
            <div className={styles.serviceValue}>
              <MoneyValue value={result?.summary.refundsAndVoids ?? "0"} /> <small>{money.unitLabel}</small>
            </div>
            <div className={styles.serviceSub}>جمع بازپرداخت‌ها و سفارش‌های باطل‌شده</div>
          </div>
          <div className={styles.serviceMetric}>
            <div className={styles.serviceLabel}>
              <span>میانگین ارزش هر سفارش</span>
              <ReceiptTextIcon size={14} aria-hidden="true" />
            </div>
            <div className={styles.serviceValue}>
              <MoneyValue value={result?.summary.averageOrder ?? "0"} /> <small>{money.unitLabel}</small>
            </div>
            <div className={styles.serviceSub}>میانگین سبد خرید تسویه‌شده</div>
          </div>
        </div>
        <p className={styles.rangeNote}>
          شاخص‌های این نوار مجموع بازه و شیفت را نشان می‌دهند و با فیلتر وضعیت تغییر نمی‌کنند؛ شمارندهٔ فهرست، سفارش‌های منطبق با همهٔ فیلترهای فعلی است.
        </p>
      </section>

      <section className={styles.panel} aria-labelledby="history-table-title">
        <div className={styles.panelHead}>
          <div>
            <h2 id="history-table-title">فهرست سفارش‌ها و فاکتورهای ثبت‌شده</h2>
            <p>مرتب‌سازی بر اساس شماره، تاریخ، وضعیت یا مبلغ — برای جزئیات روی هر سطر کلیک کنید</p>
          </div>
          <span className={styles.panelCount}>
            {toPersianDigits(result?.totalCount ?? 0)} سفارش با فیلترهای فعلی
            {result && result.periodTotalCount !== result.totalCount
              ? ` · از ${toPersianDigits(result.periodTotalCount)} سفارش پیش از فیلتر وضعیت`
              : ""}
          </span>
        </div>

        <div className={styles.tableToolbar}>
          <div className={styles.toolbarStart}>
            <label className={styles.searchField}>
              <SearchIcon size={14} aria-hidden="true" />
              <input
                className={styles.searchInput}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
                placeholder="شماره فاکتور، مشتری یا اقلام…"
                aria-label="جستجو در تاریخچهٔ سفارش‌ها"
                maxLength={200}
              />
              {search ? (
                <button
                  type="button"
                  className={styles.searchClear}
                  onClick={() => {
                    setSearch("");
                    setPage(1);
                  }}
                  aria-label="پاک کردن جستجو"
                >
                  <XIcon size={12} aria-hidden="true" />
                </button>
              ) : null}
            </label>

            <div className={styles.chipGroup} role="tablist" aria-label="فیلتر وضعیت فاکتور">
              {([
                ["all", "همه", result?.statusCounts.all ?? 0],
                ["completed", "تکمیل‌شده", result?.statusCounts.completed ?? 0],
                ["refunded", "بازپرداخت‌شده", result?.statusCounts.refunded ?? 0],
                ["voided", "باطل‌شده", result?.statusCounts.voided ?? 0],
              ] as const).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={status === key}
                  className={`${styles.chipTab} ${status === key ? styles.isActive : ""}`}
                  onClick={() => {
                    setStatus(key);
                    setPage(1);
                  }}
                >
                  {label}
                  <span className={styles.chipCount}>{toPersianDigits(count)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className={styles.toolbarEnd}>
            {isCafe ? (
              <div className={styles.typeChips} aria-label="فیلتر نوع سفارش">
                {(["dine_in", "takeaway", "delivery"] as const).map((entry) => (
                  <button
                    key={entry}
                    type="button"
                    className={`${styles.typeChip} ${type === entry ? styles.isActive : ""}`}
                    onClick={() => {
                      setType(type === entry ? "all" : entry);
                      setPage(1);
                    }}
                  >
                    {ORDER_TYPE_LABELS[entry]}
                  </button>
                ))}
              </div>
            ) : null}
            {active ? (
              <V18Button size="sm" variant="ghost" icon={XIcon} onClick={clearFilters}>
                پاک‌کردن فیلترها
              </V18Button>
            ) : null}
          </div>
        </div>

        {loading && !result ? (
          <div aria-label="در حال بارگذاری تاریخچهٔ سفارش‌ها" aria-busy="true"><V18Skeleton className={styles.skeletonRow} /></div>
        ) : result && result.orders.length === 0 ? (
          <div className={styles.emptyState}>
            <ReceiptTextIcon size={28} aria-hidden="true" />
            <span>سفارشی با این فیلترها پیدا نشد.</span>
          </div>
        ) : (
          <DataTable
            caption="تاریخچهٔ سفارش‌ها و فاکتورها"
            frame={false}
            className={styles.tableWrap}
            tableClassName={styles.table}
          >
            <DataTableHead>
              <Th>
                <button type="button" className={`${styles.thSort} ${sort === "number" ? styles.isSorted : ""}`} onClick={() => changeSort("number")}>
                  شماره و اقلام فاکتور <span className={styles.sortArrow}>↕</span>
                </button>
              </Th>
              {isCafe ? <Th>میز / نوع</Th> : null}
              <Th>مشتری</Th>
              <Th>
                <button type="button" className={`${styles.thSort} ${sort === "status" ? styles.isSorted : ""}`} onClick={() => changeSort("status")}>
                  وضعیت <span className={styles.sortArrow}>↕</span>
                </button>
              </Th>
              <Th>پرداخت</Th>
              <Th>
                <button type="button" className={`${styles.thSort} ${sort === "date" ? styles.isSorted : ""}`} onClick={() => changeSort("date")}>
                  زمان <span className={styles.sortArrow}>↕</span>
                </button>
              </Th>
              <Th>
                <button type="button" className={`${styles.thSort} ${sort === "total" ? styles.isSorted : ""}`} onClick={() => changeSort("total")}>
                  مبلغ ({money.unitLabel}) <span className={styles.sortArrow}>↕</span>
                </button>
              </Th>
              <Th aria-label="مشاهده" />
            </DataTableHead>
            <DataTableBody>
              {result?.orders.map((row) => (
                <DataTableRow key={row.id} onClick={() => openDetail(row.id)}>
                  <Td className={styles.tdPrimary}>
                    <div className={styles.numberCell}>
                      <span
                        className={`${styles.statusRail} ${styles[`is${(row.refunded ? "voided" : row.status)[0].toUpperCase()}${(row.refunded ? "voided" : row.status).slice(1)}`]}`}
                        aria-hidden="true"
                      />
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
                    {row.refunded ? (
                      <span className={`${styles.statusPill} ${styles.isRefunded}`}>بازپرداخت‌شده</span>
                    ) : (
                      <span className={`${styles.statusPill} ${styles[`is${row.status[0].toUpperCase()}${row.status.slice(1)}`]}`}>
                        {ORDER_STATUS_LABELS[row.status]}
                      </span>
                    )}
                  </Td>
                  <Td className={styles.tdPayment}>
                    <small>{row.payment_methods.length ? row.payment_methods.map(paymentMethodLabel).join("، ") : "—"}</small>
                  </Td>
                  <Td className={styles.tdHistoryTime}>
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

        <div className={styles.pager}>
          <V18Button
            size="sm"
            icon={ChevronRightIcon}
            disabled={loading || page <= 1}
            onClick={() => changePage(Math.max(1, page - 1))}
          >
            قبلی
          </V18Button>
          <span className={styles.pagerInfo}>
            {loading && !result
              ? "در حال بارگذاری…"
              : `${toPersianDigits(pageStart)} تا ${toPersianDigits(pageEnd)} از ${toPersianDigits(result?.totalCount ?? 0)} · صفحهٔ ${toPersianDigits(result?.page ?? page)} از ${toPersianDigits(result?.pageCount ?? 1)}`}
          </span>
          <V18Button
            size="sm"
            icon={ChevronLeftIcon}
            disabled={loading || !result || page >= result.pageCount}
            onClick={() => changePage(Math.min(result?.pageCount ?? page, page + 1))}
          >
            بعدی
          </V18Button>
        </div>
      </section>

      <footer className={styles.footStrip}>
        <span>بیزامیز · تاریخچهٔ سفارش‌ها و فاکتورها · {dateLabel(from)} تا {dateLabel(to)}</span>
        <Link href="/accounting/orders" className={styles.historyLink}>
          بازگشت به صف زنده
          <ArrowLeftIcon size={14} aria-hidden="true" />
        </Link>
      </footer>

      <OrderDrawerV19
        orderId={detailId}
        open={detailOpen}
        onClose={closeDetail}
        isCafe={isCafe}
        permissions={permissions}
        timeZone={timeZone}
        onChanged={() => void load()}
        />
      </div>
    </div>
  );
}
