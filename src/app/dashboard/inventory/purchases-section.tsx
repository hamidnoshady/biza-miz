"use client";

import { LoadingSkeleton } from "@/app/dashboard/page-chrome";

import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { isUuid } from "@/lib/uuid";
import Decimal from "decimal.js";
import { formatQuantity } from "@/lib/digits";
import { useMoney } from "@/components/money/money-context";
import { formatJalali } from "@/lib/jalali";
import { JalaliDatePicker } from "../jalali-date-picker";
import { api, ErrorBox, Field } from "../ui";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { PurchasePaymentAccountSelect } from "@/app/dashboard/purchase-payment-account-select";
import { JournalPeekDialog } from "@/app/(app)/accounting/journal-peek-dialog";
import type { InventoryItem, Runner, Supplier } from "./inventory-manager";
import {
  InvoiceOcrPanel,
  type InvoiceOcrApplyPayload,
} from "./invoice-ocr-panel";
import { StatusBadge } from "../page-chrome";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { InventoryPanel } from "./v20/inventory-v20-ui";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { toPersianDigits } from "@/lib/digits";
import { purchasePayableRial } from "@/lib/payables-input";
import { canManagePurchases } from "@/lib/purchase-abilities";
import { mergeOcrInvoiceDraft, ocrGrandTotalMismatch } from "./ocr-invoice-merge";
import {
  draftVatRial,
  EMPTY_SUPPLIER_INVOICE_DRAFT,
  SupplierInvoiceFields,
  supplierInvoicePayload,
  type SupplierInvoiceDraft,
} from "./supplier-invoice-fields";

interface Purchase {
  id: string;
  status: "draft" | "ordered" | "received" | "cancelled";
  total: string | number;
  note: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  /** The date entered for the purchase itself (ISO), independent of created_at. */
  purchase_date: string;
  ordered_at: string | null;
  received_at: string | null;
  created_at: string;
  /** Audit F11 — the supplier invoice. Dates are ISO text from the list endpoint. */
  supplier_invoice_number?: string | null;
  supplier_invoice_date?: string | null;
  /** Integer Rial, on top of `total` (the goods value). */
  vat_amount?: string | number;
  payment_terms_days?: number | null;
  payment_due_date?: string | null;
  settlement_method?: string | null;
}

/** Sum of the payload lines' Rial text (blank/invalid lines count as zero) — the goods value VAT is proposed over. */
function goodsRialOf(payloadLines: { totalCost: string }[]): string {
  let sum = 0n;
  for (const l of payloadLines) {
    if (/^\d+$/.test(l.totalCost)) sum += BigInt(l.totalCost);
  }
  return sum.toString();
}

/** One stored line. quantity/unit_cost are in the item's *base* unit. */
interface PurchaseDetailItem {
  id: string;
  inventory_item_id: string;
  inventory_item_name: string;
  unit: string;
  purchase_unit: string | null;
  purchase_unit_factor: string | number;
  quantity: string | number;
  unit_cost: string | number;
  extended_cost: string | number;
  inventory_lot_id: string | null;
}

interface SupplierReturnDetail {
  id: string;
  purchase_id: string;
  reason: string;
  total_value_rial: string;
}

interface PurchaseDetail {
  purchase: Purchase & { created_by_name?: string | null; financial_account_name?: string | null; journal_entry_id?: string | null };
  items: PurchaseDetailItem[];
}

interface Pagination {
  page: number;
  pageSize: number;
  total: number;
  pages: number;
}

/** The filtered set's rollup (exact Rial text), from the same DB snapshot as the page. */
interface ListTotals {
  count: number;
  goodsRial: string;
  vatRial: string;
}

interface DraftLine {
  inventoryItemId: string;
  purchaseQty: string;
  totalCost: string;
  /**
   * What this line held when the edit form opened: the exact stored Rial value
   * and the Toman text rendered from it. The form edits Toman, but Toman is a
   * lossy view of Rial (formatMoneyText floors by 10 in the Toman display), so a line the user never
   * touched is written back from `rial` verbatim rather than re-parsed — saving
   * an untouched purchase must not silently round its own amounts.
   * Unset on the create form, which has no prior value.
   */
  original?: { text: string; rial: string };
}

const STATUS_LABELS: Record<Purchase["status"], string> = {
  draft: "پیش‌نویس",
  ordered: "سفارش داده‌شده",
  received: "دریافت‌شده",
  cancelled: "لغوشده",
};

const STATUS_TONES: Record<Purchase["status"], "active" | "positive" | "neutral" | "danger"> = {
  draft: "active",
  ordered: "active",
  received: "positive",
  cancelled: "neutral",
};

const SETTLEMENT_LABELS: Record<string, string> = {
  credit: "نسیه (حساب‌های پرداختنی)",
  cash: "نقدی (صندوق)",
  bank: "بانک/کارت‌خوان",
};

const emptyLine = (): DraftLine => ({ inventoryItemId: "", purchaseQty: "", totalCost: "" });

/** Only an unreceived purchase may be edited — see the PUT handler's doc comment. */
function isEditable(status: Purchase["status"]) {
  return status === "draft" || status === "ordered";
}

/**
 * Stored base-unit quantity -> the purchase-unit quantity the user typed
 * (e.g. 5000 g back to 5 kg), so an edit form round-trips what was entered
 * rather than showing the converted value.
 */
function toPurchaseQty(quantity: string | number, factor: string | number): string {
  try {
    const f = new Decimal(String(factor));
    if (f.lte(0)) return String(quantity);
    return new Decimal(String(quantity)).div(f).toFixed();
  } catch {
    return String(quantity);
  }
}

export function PurchasesSection({
  items,
  suppliers,
  busy,
  run,
  inventorySystem,
  role,
  permissions,
}: {
  items: InventoryItem[];
  suppliers: Supplier[];
  busy: boolean;
  run: Runner;
  /**
   * Issue #915 — ادواری keeps journal-only purchases (no lots), so the
   * return hint explains that a return posts a credit note against «خرید طی
   * دوره» (5105) with no stock effect.
   */
  inventorySystem?: "perpetual" | "periodic" | null;
  /** The signed-in member — mutation controls follow `purchases.manage` (issue #915). */
  role?: string;
  permissions?: readonly string[];
}) {
  const money = useMoney();
  // Every mutation route here requires `purchases.manage`; a member without
  // it gets the read-only history, not buttons that only ever answer 403.
  const canManage = canManagePurchases(role ?? "", permissions);
  const [createOpen, setCreateOpen] = useState(false);
  const [purchases, setPurchases] = useState<Purchase[] | null>(null);
  // A failed list load keeps the last rows; this holds the message + retry.
  const [listError, setListError] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<DraftLine[]>([emptyLine()]);
  // Set only by applying an OCR scan (invoice-ocr-panel.tsx); carried through
  // to POST /api/inventory/purchases so the draft keeps a durable pointer
  // back to the photo it was scanned from, mirroring an expense's receipt id.
  const [invoiceAssetId, setInvoiceAssetId] = useState<string | null>(null);
  // Issue #915 phase 3 — the grand total OCR read off the invoice (Rial).
  // While set, the draft's lines + VAT are cross-checked against it and a
  // mismatching draft needs the operator's explicit approval to submit.
  const [ocrGrandTotalRial, setOcrGrandTotalRial] = useState<number | null>(null);
  const [ocrMismatchApproved, setOcrMismatchApproved] = useState(false);
  // Audit F11 — the supplier's invoice (number, date, VAT, terms, due date).
  const [invoiceDraft, setInvoiceDraft] = useState<SupplierInvoiceDraft>(EMPTY_SUPPLIER_INVOICE_DRAFT);
  const [editInvoiceDraft, setEditInvoiceDraft] = useState<SupplierInvoiceDraft>(EMPTY_SUPPLIER_INVOICE_DRAFT);
  // The business's own VAT rate (its «تنظیمات مالیات»), which proposes the VAT; 0 until loaded or when unset.
  const [vatPercent, setVatPercent] = useState(0);
  const [settlementByPurchase, setSettlementByPurchase] = useState<Record<string, string>>({});
  const [accountByPurchase, setAccountByPurchase] = useState<Record<string, string>>({});
  const [supplierByPurchase, setSupplierByPurchase] = useState<Record<string, string>>({});

  // Filters. ISO date strings compare lexicographically, so an inverted range
  // (از بعد از تا) orders itself instead of silently matching nothing.
  const [filterStatus, setFilterStatus] = useState("");
  const [filterSupplier, setFilterSupplier] = useState("");
  const [filterFrom, setFilterFromRaw] = useState("");
  const [filterTo, setFilterToRaw] = useState("");
  // Phase 3 (issue #915) — the supplier's invoice number (substring,
  // debounced so typing doesn't fire a request per keystroke) and a
  // specific ingredient narrow the history server-side too, and the list is
  // paginated (50/page) instead of the old LIMIT 100 truncation.
  const [filterInvoice, setFilterInvoice] = useState("");
  const [debouncedInvoice, setDebouncedInvoice] = useState("");
  const [filterItem, setFilterItem] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  const [totals, setTotals] = useState<ListTotals | null>(null);

  useEffect(() => {
    const value = filterInvoice.trim();
    const timer = setTimeout(() => setDebouncedInvoice(value), 350);
    return () => clearTimeout(timer);
  }, [filterInvoice]);
  // Any filter change starts over from page 1 (runs on mount too — a no-op).
  useEffect(() => {
    setPage(1);
  }, [filterStatus, filterSupplier, filterFrom, filterTo, filterItem, debouncedInvoice]);

  function setFilterFrom(value: string) {
    setFilterFromRaw(value);
    setFilterToRaw((to) => (value && to && to < value ? value : to));
  }
  function setFilterTo(value: string) {
    setFilterToRaw(value);
    setFilterFromRaw((from) => (value && from && from > value ? value : from));
  }

  // Expanded row detail, keyed by purchase id. `null` = loading.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PurchaseDetail | null>(null);
  const [journalEntryId, setJournalEntryId] = useState<string | null>(null);
  // Issue #915 — a failed detail fetch must surface a retry, not an endless
  // skeleton (detail stays null forever otherwise).
  const [detailError, setDetailError] = useState("");
  // Token invalidating outstanding detail fetches: expanding one row and
  // quickly another (or collapsing during the flight) must not let an older
  // response paint itself into a newer row's panel.
  const detailRequestRef = useRef(0);
  const listRequestRef = useRef(0);

  // Failures raised right where the action lives; the workspace ErrorBox sits
  // above the tab rail and is easy to miss on a phone.
  const [localError, setLocalError] = useState("");

  // Edit form state, populated from the detail when editing starts.
  const [editing, setEditing] = useState(false);
  const [editSupplierId, setEditSupplierId] = useState("");
  const [editPurchaseDate, setEditPurchaseDate] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editLines, setEditLines] = useState<DraftLine[]>([]);
  const [returning, setReturning] = useState(false);
  const [returnReason, setReturnReason] = useState("");
  const [returnSettlement, setReturnSettlement] = useState<"accounts_payable" | "cash" | "bank" | "supplier_receivable">("accounts_payable");
  const [returnQuantities, setReturnQuantities] = useState<Record<string, string>>({});
  /**
   * Idempotency key for the supplier-return POST. It is minted once when the
   * return form opens — NOT per submit attempt: after a response is lost in
   * flight, the operator's retry must be answered with the stored duplicate,
   * never a second goods-out. Reopening the form mints a new key, which is
   * what makes the next deliberate return distinct.
   */
  const [returnKey, setReturnKey] = useState("");

  // Shared between the list request and the CSV export link, so the export
  // always matches exactly what the operator is looking at.
  const filterParams = useMemo(() => {
    const params = new URLSearchParams();
    if (filterStatus) params.set("status", filterStatus);
    if (filterSupplier) params.set("supplierId", filterSupplier);
    if (filterFrom) params.set("dateFrom", filterFrom);
    if (filterTo) params.set("dateTo", filterTo);
    if (filterItem) params.set("itemId", filterItem);
    if (debouncedInvoice) params.set("invoiceNumber", debouncedInvoice);
    return params;
  }, [filterStatus, filterSupplier, filterFrom, filterTo, filterItem, debouncedInvoice]);

  const csvHref = useMemo(() => {
    const params = new URLSearchParams(filterParams);
    params.set("format", "csv");
    return `/api/inventory/purchases?${params.toString()}`;
  }, [filterParams]);

  const loadPurchases = useCallback(() => {
    const requestId = ++listRequestRef.current;
    const params = new URLSearchParams(filterParams);
    if (page > 1) params.set("page", String(page));
    const qs = params.toString();
    setListError("");
    api<{ purchases: Purchase[]; vatPercent?: number; totals?: ListTotals; pagination?: Pagination | null }>(
      `/api/inventory/purchases${qs ? `?${qs}` : ""}`,
    )
      .then(({ ok, data }) => {
        // Ignore a late response from the previous filter/page; the filter
        // effect resets page to 1 right after the change and fires a new read.
        if (requestId !== listRequestRef.current) return;
        if (ok) {
          setPurchases(data.purchases);
          setPagination(data.pagination ?? null);
          setTotals(data.totals ?? null);
          setVatPercent(typeof data.vatPercent === "number" ? data.vatPercent : 0);
        }
        else setListError("خواندن فهرست خریدها ناموفق بود. اتصال را بررسی کنید.");
      })
      .catch(() => {
        if (requestId !== listRequestRef.current) return;
        setListError("خواندن فهرست خریدها ناموفق بود. اتصال را بررسی کنید.");
      });
  }, [filterParams, page]);
  useEffect(loadPurchases, [loadPurchases]);

  const loadDetail = useCallback((id: string) => {
    const request = ++detailRequestRef.current;
    setDetail(null);
    setDetailError("");
    api<PurchaseDetail>(`/api/inventory/purchases/${id}`)
      .then(({ ok, data }) => {
        // A newer expand/collapse supersedes this response — drop it.
        if (request !== detailRequestRef.current) return;
        if (ok) setDetail(data);
        else setDetailError("خواندن جزئیات خرید ناموفق بود. اتصال را بررسی کنید.");
      })
      .catch(() => {
        // A stale failure must not paint an error into a newer row's panel.
        if (request !== detailRequestRef.current) return;
        setDetailError("خواندن جزئیات خرید ناموفق بود. اتصال را بررسی کنید.");
      });
  }, []);

  const searchParams = useSearchParams();
  const purchaseParam = searchParams?.get("purchase")?.toLowerCase();
  const returnParam = searchParams?.get("return")?.toLowerCase();
  const [linkedReturn, setLinkedReturn] = useState<SupplierReturnDetail | null>(null);

  useEffect(() => {
    if (!isUuid(returnParam) && !isUuid(purchaseParam)) {
      setLinkedReturn(null);
      return;
    }
    const request = ++detailRequestRef.current;
    setEditing(false);
    setReturning(false);
    setLinkedReturn(null);
    setExpandedId(null);
    setDetail(null);
    setDetailError("");
    if (isUuid(returnParam)) {
      // A return ID is not a purchase ID. Resolve the specific return first,
      // then open its receipt using the same scoped detail read as a row click.
      void api<{ supplierReturn: SupplierReturnDetail }>(`/api/inventory/supplier-returns?id=${returnParam}`)
        .then(({ ok, data }) => {
          if (request !== detailRequestRef.current) return;
          if (!ok) {
            setDetailError("برگشت به تأمین‌کننده پیدا نشد یا قابل مشاهده نیست.");
            return;
          }
          setLinkedReturn(data.supplierReturn);
          setExpandedId(data.supplierReturn.purchase_id);
          loadDetail(data.supplierReturn.purchase_id);
        })
        .catch(() => {
          if (request === detailRequestRef.current) setDetailError("خواندن جزئیات برگشت ناموفق بود.");
        });
    } else if (isUuid(purchaseParam)) {
      setExpandedId(purchaseParam);
      loadDetail(purchaseParam);
    }
    return () => { detailRequestRef.current += 1; };
  }, [purchaseParam, returnParam, loadDetail]);

  function toggleExpanded(id: string) {
    setEditing(false);
    setReturning(false);
    if (expandedId === id) {
      // Invalidate the in-flight fetch before the panel unmounts.
      detailRequestRef.current += 1;
      setExpandedId(null);
      setDetail(null);
      setDetailError("");
      return;
    }
    setExpandedId(id);
    loadDetail(id);
  }

  /**
   * `purchaseDate` comes from the list row rather than the loaded detail: the
   * list endpoint hands purchase_date back as ISO text, where the detail's
   * `SELECT p.*` would serialise the `date` column through the server's own
   * timezone and could prefill the picker a day off.
   */
  function startEditing(row: Purchase) {
    if (!detail) return;
    setLocalError("");
    const purchaseDate = row.purchase_date;
    setEditSupplierId(detail.purchase.supplier_id ?? "");
    setEditPurchaseDate(purchaseDate);
    // The stored VAT is a decision already made: the edit form opens with it
    // as typed, never re-proposed from the rate.
    const vatRial = String(row.vat_amount ?? 0);
    const vatText = money.formatText(vatRial, { withUnit: false });
    setEditInvoiceDraft({
      invoiceNumber: row.supplier_invoice_number ?? "",
      invoiceDate: row.supplier_invoice_date ?? "",
      vatText,
      vatTouched: true,
      vatOriginal: { text: vatText, rial: vatRial },
      paymentTermsDays: row.payment_terms_days != null ? String(row.payment_terms_days) : "",
      dueDate: row.payment_due_date ?? "",
    });
    setEditNote(detail.purchase.note ?? "");
    setEditLines(
      detail.items.map((it) => {
        const rial = String(it.extended_cost);
        // Stored in Rial; the form edits Toman, the same unit the create form uses.
        const text = money.formatText(rial, { withUnit: false });
        return {
          inventoryItemId: it.inventory_item_id,
          purchaseQty: toPurchaseQty(it.quantity, it.purchase_unit_factor),
          totalCost: text,
          original: { text, rial },
        };
      }),
    );
    setEditing(true);
  }

  const activeItems = items.filter((i) => i.is_active);
  const activeSuppliers = suppliers.filter((s) => s.is_active);

  // ⚡ Bolt: Cache derived SearchableSelect options array.
  // Instead of recalculating identical options arrays on every render for every line,
  // we compute it once and pass it down. We depend on `items` directly and filter
  // inside useMemo so that the cache actually holds across renders.
  const activeItemsOptions = useMemo(() => {
    const active = items.filter((i) => i.is_active);
    return [
      { value: "", label: "قلم انبار را انتخاب کنید…" },
      ...active.map((it) => ({
        value: it.id,
        label: it.name,
        searchString: [it.name, it.sku, it.unit].filter(Boolean).join(" "),
      })),
    ];
  }, [items]);

  const activeSuppliersOptions = useMemo(() => {
    const active = suppliers.filter((s) => s.is_active);
    return [
      { value: "", label: "بدون تأمین‌کننده" },
      ...active.map((s) => ({ value: s.id, label: s.name })),
    ];
  }, [suppliers]);

  const activeSuppliersOptionsForPurchase = useMemo(() => {
    const active = suppliers.filter((s) => s.is_active);
    return [
      { value: "", label: "تأمین‌کننده را انتخاب کنید…" },
      ...active.map((s) => ({ value: s.id, label: s.name })),
    ];
  }, [suppliers]);

  const allSuppliersOptions = useMemo(() => {
    return [
      { value: "", label: "همه تأمین‌کنندگان" },
      ...suppliers.map((s) => ({ value: s.id, label: s.name })),
    ];
  }, [suppliers]);

  const itemFilterOptions = useMemo(
    () => [
      { value: "", label: "همه اقلام" },
      ...items.map((i) => ({
        value: i.id,
        label: i.sku ? `${i.name} (${i.sku})` : i.name,
        searchString: [i.name, i.sku].filter(Boolean).join(" "),
      })),
    ],
    [items],
  );

  function updateLine(index: number, patch: Partial<DraftLine>) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }
  function addLine() {
    setLines((prev) => [...prev, emptyLine()]);
  }
  function removeLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index));
  }

  /** Shared by create and edit: drop blank rows and convert Toman -> Rial text. */
  function toPayloadLines(source: DraftLine[]) {
    return source
      .filter((l) => l.inventoryItemId && l.purchaseQty.trim())
      .map((l) => {
        let totalCostRial: string;
        if (l.original && l.totalCost === l.original.text) {
          // Untouched line — keep the stored Rial exactly (see DraftLine.original).
          totalCostRial = l.original.rial;
        } else if (!l.totalCost.trim()) {
          // A blank «مبلغ کل» is missing input, not a zero-rial purchase.
          totalCostRial = "";
        } else {
          try {
            totalCostRial = money.parseText(l.totalCost);
          } catch {
            totalCostRial = "";
          }
        }
        return { inventoryItemId: l.inventoryItemId, purchaseQty: l.purchaseQty, totalCost: totalCostRial };
      });
  }

  /** Guard against the silent no-op: every submit path explains instead. */
  function validatePayloadLines(payloadLines: ReturnType<typeof toPayloadLines>): string {
    if (payloadLines.length === 0) {
      return "حداقل یک ردیف با قلم و مقدار معتبر وارد کنید.";
    }
    if (payloadLines.some((l) => !l.totalCost)) {
      return "مبلغ کل یکی از ردیف‌ها معتبر نیست؛ دوباره وارد کنید.";
    }
    return "";
  }

  // Issue #915 phase 3 — the live cross-check of the scanned grand total
  // against the draft's lines + VAT (exact bigint, ocr-invoice-merge.ts).
  // Recomputed as the operator edits: fixing the lines to match dissolves
  // the warning; a remaining mismatch requires the explicit approval below.
  const ocrMismatch = useMemo(() => {
    if (ocrGrandTotalRial == null) return null;
    const payloadLines = toPayloadLines(lines);
    if (payloadLines.length === 0 || payloadLines.some((l) => !l.totalCost)) return null;
    const vatRial = draftVatRial(invoiceDraft, goodsRialOf(payloadLines), vatPercent, money.parseText);
    if (vatRial === null) return null;
    return ocrGrandTotalMismatch({
      grandTotalRial: ocrGrandTotalRial,
      lineTotalsRial: payloadLines.map((l) => l.totalCost),
      vatRial,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toPayloadLines is a stable component function over `money`
  }, [ocrGrandTotalRial, lines, invoiceDraft, vatPercent, money]);

  // A fresh mismatch (changed figures) always needs a fresh approval.
  useEffect(() => {
    setOcrMismatchApproved(false);
  }, [ocrMismatch?.grandTotal, ocrMismatch?.linesPlusVat]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const payloadLines = toPayloadLines(lines);
    const invalid = validatePayloadLines(payloadLines);
    if (invalid) {
      setLocalError(invalid);
      return;
    }
    const vatRial = draftVatRial(invoiceDraft, goodsRialOf(payloadLines), vatPercent, money.parseText);
    if (vatRial === null) {
      setLocalError("مبلغ مالیات بر ارزش افزوده معتبر نیست.");
      return;
    }
    // Issue #915 phase 3 — a draft whose lines + VAT disagree with the
    // invoice's scanned grand total must not post silently: the operator
    // either fixes the figures or explicitly approves the difference.
    if (ocrMismatch && !ocrMismatchApproved) {
      setLocalError("جمع ردیف‌ها با جمع کل فاکتور اسکن‌شده نمی‌خواند؛ مغایرت را بررسی و در صورت درستی تأیید کنید.");
      return;
    }
    setLocalError("");

    const ok = await run(
      () =>
        api("/api/inventory/purchases", {
          method: "POST",
          body: JSON.stringify({
            supplierId: supplierId || null,
            purchaseDate: purchaseDate || null,
            note,
            items: payloadLines,
            invoiceAssetId,
            invoice: supplierInvoicePayload(invoiceDraft, vatRial),
          }),
        }),
      setLocalError,
    );
    if (ok) {
      setNote("");
      setLines([emptyLine()]);
      setInvoiceAssetId(null);
      setOcrGrandTotalRial(null);
      setOcrMismatchApproved(false);
      setInvoiceDraft(EMPTY_SUPPLIER_INVOICE_DRAFT);
      loadPurchases();
    }
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!expandedId) return;
    const payloadLines = toPayloadLines(editLines);
    const invalid = validatePayloadLines(payloadLines);
    if (invalid) {
      setLocalError(invalid);
      return;
    }
    const vatRial = draftVatRial(editInvoiceDraft, goodsRialOf(payloadLines), vatPercent, money.parseText);
    if (vatRial === null) {
      setLocalError("مبلغ مالیات بر ارزش افزوده معتبر نیست.");
      return;
    }
    setLocalError("");

    const ok = await run(
      () =>
        api(`/api/inventory/purchases/${expandedId}`, {
          method: "PUT",
          body: JSON.stringify({
            supplierId: editSupplierId || null,
            purchaseDate: editPurchaseDate || null,
            note: editNote,
            items: payloadLines,
            invoice: supplierInvoicePayload(editInvoiceDraft, vatRial),
          }),
        }),
      setLocalError,
    );
    if (ok) {
      setEditing(false);
      loadPurchases();
      loadDetail(expandedId);
    }
  }

  async function transition(id: string, status: string, settlementMethod?: string) {
    setLocalError("");
    const ok = await run(
      () =>
        api(`/api/inventory/purchases/${id}`, {
          method: "PATCH",
          body: JSON.stringify({ status, settlementMethod, supplierId: supplierByPurchase[id] || undefined,
            financialAccountId: status === "received" && settlementMethod !== "credit" ? accountByPurchase[id] || undefined : undefined }),
        }),
      setLocalError,
    );
    if (ok) {
      // The row's one-shot receive choices are spent once the status moves.
      setSettlementByPurchase((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setSupplierByPurchase((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      loadPurchases();
      if (expandedId === id) loadDetail(id);
    }
  }

  function startReturning() {
    if (!detail) return;
    setLocalError("");
    setReturnReason("");
    setReturnSettlement("accounts_payable");
    setReturnQuantities(Object.fromEntries(detail.items.map((it) => [it.id, ""])));
    setReturnKey(
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${expandedId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    setReturning(true);
  }

  async function submitReturn(e: React.FormEvent) {
    e.preventDefault();
    if (!expandedId || !detail) return;
    if (!returnReason.trim()) {
      setLocalError("دلیل برگشت را وارد کنید.");
      return;
    }
    // Validate in the unit the operator typed (base units) before the server
    // does: "0" is truthy as a string, and an over-return otherwise comes
    // back as a raw underflow error.
    for (const it of detail.items) {
      const raw = returnQuantities[it.id]?.trim();
      if (!raw) continue;
      let qty: Decimal;
      try {
        qty = new Decimal(raw);
      } catch {
        setLocalError(`مقدار برگشت «${it.inventory_item_name}» عدد معتبری نیست.`);
        return;
      }
      if (qty.lte(0)) {
        setLocalError(`مقدار برگشت «${it.inventory_item_name}» باید بزرگ‌تر از صفر باشد.`);
        return;
      }
      if (qty.gt(new Decimal(String(it.quantity)))) {
        setLocalError(
          `مقدار برگشت «${it.inventory_item_name}» از مقدار خرید (${formatQuantity(it.quantity)} ${it.unit}) بیشتر است.`,
        );
        return;
      }
    }
    const lines = detail.items
      .map((it) => ({
        purchaseItemId: it.id,
        inventoryLotId: it.inventory_lot_id,
        quantity: returnQuantities[it.id]?.trim() ?? "",
      }))
      .filter((line) => line.quantity);
    if (lines.length === 0) {
      setLocalError("حداقل برای یک قلم مقدار برگشت وارد کنید.");
      return;
    }
    setLocalError("");
    const ok = await run(
      () => api(`/api/inventory/supplier-returns`, {
        method: "POST",
        body: JSON.stringify({
          purchaseId: expandedId,
          settlementMethod: returnSettlement,
          reason: returnReason,
          idempotencyKey: returnKey,
          lines,
        }),
      }),
      setLocalError,
    );
    if (ok) {
      setReturning(false);
      loadDetail(expandedId);
      loadPurchases();
    }
  }

  async function removePurchase(id: string) {
    if (!window.confirm("این خرید حذف شود؟ دریافت‌نشده است و ردیف‌هایش برای همیشه پاک می‌شوند.")) return;
    const ok = await run(() => api(`/api/inventory/purchases/${id}`, { method: "DELETE" }), setLocalError);
    if (ok) {
      if (expandedId === id) {
        setExpandedId(null);
        setDetail(null);
        setEditing(false);
      }
      loadPurchases();
    }
  }

  /** The per-line editor row, shared by the create form and the edit form. */
  function lineRows(source: DraftLine[], onChange: (i: number, patch: Partial<DraftLine>) => void, onRemove: (i: number) => void) {
    return source.map((line, i) => {
      const invItem = items.find((it) => it.id === line.inventoryItemId);
      return (
        <div key={i} className="grid min-w-0 gap-3 rounded-xl border border-border p-3 sm:grid-cols-2 xl:grid-cols-5">
          <Field label="قلم انبار">
            <SearchableSelect
              value={line.inventoryItemId}
              onChange={(value) => onChange(i, { inventoryItemId: value })}
                options={activeItemsOptions}
            />
          </Field>
          <Field label={`مقدار خرید (${invItem?.purchase_unit || invItem?.unit || "واحد"})`}>
            <PersianNumberInput
              className="v18-input"
              dir="ltr"
              inputMode="decimal"
              allowNegative={false}
              value={line.purchaseQty}
              onChange={(e) => onChange(i, { purchaseQty: e.target.value })}
            />
          </Field>
          <Field label={`مبلغ کل (${money.unitLabel})`}>
            <PersianNumberInput
              className="v18-input"
              dir="ltr"
              inputMode="numeric"
              allowNegative={false}
              value={line.totalCost}
              onChange={(e) => onChange(i, { totalCost: e.target.value })}
            />
          </Field>
          <span className="mb-4 self-end break-words text-xs text-muted-foreground">
            {invItem
              ? invItem.purchase_unit
                ? `= ${formatQuantity(invItem.purchase_unit_factor)} ${invItem.unit} به ازای هر واحد خرید`
                : `بدون واحد خرید؛ مقدار در واحد پایه (${invItem.unit}) ثبت می‌شود.`
              : ""}
          </span>
          <div className="mb-4 flex items-end">
            <V18Button type="button" onClick={() => onRemove(i)} disabled={source.length === 1}>
              حذف ردیف
            </V18Button>
          </div>
        </div>
      );
    });
  }

  function applyOcrDraft(payload: InvoiceOcrApplyPayload) {
    // Applying replaces the draft lines wholesale — sure up front when the
    // operator has already typed something, so a scan can't silently discard
    // hand-entered work.
    const draftHasContent =
      lines.some((l) => l.inventoryItemId || l.purchaseQty.trim() || l.totalCost.trim()) ||
      note.trim() !== "" ||
      invoiceDraft.invoiceNumber.trim() !== "";
    if (
      draftHasContent &&
      payload.lines.length > 0 &&
      !window.confirm("ردیف‌ها و یادداشت فعلی فرم با نتیجهٔ فاکتور جایگزین می‌شوند. ادامه می‌دهید؟")
    ) {
      return;
    }
    if (payload.supplierId) setSupplierId(payload.supplierId);
    if (payload.purchaseDate) setPurchaseDate(payload.purchaseDate);
    if (payload.note) setNote(payload.note);
    // Issue #915 — the recognised supplier-invoice number and date land in
    // the EDITABLE supplier-invoice draft fields (the operator confirmed the
    // replacement above when the form already held content). VAT stays on
    // its follows-the-lines proposal until the operator touches it. The
    // merge rules themselves are pure and unit-tested (ocr-invoice-merge.ts).
    setInvoiceDraft((prev) => mergeOcrInvoiceDraft(prev, payload));
    // Phase 3 — remember the scanned grand total so the draft is
    // cross-checked against it until posted (or a new scan replaces it).
    setOcrGrandTotalRial(payload.grandTotalRial);
    setOcrMismatchApproved(false);
    if (payload.lines.length > 0) {
      setLines(
        payload.lines.map((l) => ({
          inventoryItemId: l.inventoryItemId,
          purchaseQty: l.purchaseQty,
          totalCost: l.totalCost,
        })),
      );
    }
    setInvoiceAssetId(payload.invoiceAssetId);
    setLocalError("");
    // Scroll the manual form into view so the operator sees the filled lines.
    if (typeof document !== "undefined") {
      document.getElementById("purchase-draft-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  // A linked purchase can be older than the current page. Pin its authorized
  // detail without changing the register's pagination, totals or CSV export.
  const linkedId = linkedReturn?.purchase_id ?? purchaseParam;
  const linkedOutsidePage = isUuid(linkedId) && expandedId === linkedId &&
    !purchases?.some((purchase) => purchase.id === linkedId);
  const displayedPurchases = linkedOutsidePage && detail
    ? [detail.purchase, ...(purchases ?? [])]
    : purchases ?? [];

  return (
    <div className="space-y-4 sm:space-y-5">
      {linkedReturn && expandedId === linkedReturn.purchase_id ? (
        <div className="rounded-xl border border-border p-3 text-sm">
          <strong>برگشت به تأمین‌کننده</strong> · {money.formatText(linkedReturn.total_value_rial)}
          <p className="break-words">علت برگشت: {linkedReturn.reason}</p>
        </div>
      ) : null}
      {detailError && (linkedOutsidePage || (!expandedId && isUuid(returnParam))) ? (
        <ErrorBox>{detailError}</ErrorBox>
      ) : null}
      {/* Issue #915 — creating a draft (by scan or by hand) is a mutation;
          without `purchases.manage` only the history below renders. */}
      <ErrorBox>{localError}</ErrorBox>
      {journalEntryId ? <JournalPeekDialog entryId={journalEntryId} title="سند خرید" onClose={() => setJournalEntryId(null)} /> : null}

      {canManage ? (
        <V18SlideOver
          open={createOpen}
          onClose={() => setCreateOpen(false)}
          title="سفارش خرید"
          eyebrow="اقلام و عملیات"
          description="خرید از تأمین‌کننده؛ با رسید انبار موجودی زیاد می‌شود."
          width="sm"
          footer={
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <V18Button onClick={() => setCreateOpen(false)}>انصراف</V18Button>
              <V18Button
                type="submit"
                form="purchase-draft-form-el"
                variant="primary"
                busy={busy}
                busyLabel="در حال ثبت…"
                disabled={ocrMismatch !== null && !ocrMismatchApproved}
              >
                ثبت پیش‌نویس خرید
              </V18Button>
            </div>
          }
        >
      <div id="purchase-draft-form" className="space-y-3">
        <ErrorBox>{localError}</ErrorBox>
        <InvoiceOcrPanel
          items={items}
          supplierOptions={activeSuppliersOptions}
          disabled={busy}
          onApply={applyOcrDraft}
        />
        <form id="purchase-draft-form-el" onSubmit={submit} className="space-y-3">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <Field label="تأمین‌کننده">
              <SearchableSelect
                value={supplierId}
                onChange={setSupplierId}
                options={activeSuppliersOptions}
              />
            </Field>
            <Field label="تاریخ خرید">
              <JalaliDatePicker value={purchaseDate} onChange={setPurchaseDate} placeholder="امروز" />
            </Field>
            <Field label="یادداشت">
              <input className="v18-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="اختیاری" />
            </Field>
          </div>

          <div className="space-y-2">{lineRows(lines, updateLine, removeLine)}</div>
          <SupplierInvoiceFields
            value={invoiceDraft}
            onChange={setInvoiceDraft}
            goodsRial={goodsRialOf(toPayloadLines(lines))}
            vatPercent={vatPercent}
            purchaseDate={purchaseDate}
          />
          {ocrMismatch ? (
            /* Issue #915 phase 3 — the scanned invoice's grand total and the
               draft's lines + VAT disagree. Submission stays blocked until
               the figures are fixed or the operator explicitly signs off. */
            <div
              className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
              role="alert"
            >
              <p className="font-semibold">جمع ردیف‌ها با جمع کل فاکتور اسکن‌شده نمی‌خواند.</p>
              <p>
                جمع کل روی فاکتور: {money.formatText(ocrMismatch.grandTotal)} · جمع ردیف‌ها + مالیات:{" "}
                {money.formatText(ocrMismatch.linesPlusVat)} · اختلاف: {money.formatText(ocrMismatch.difference)}
              </p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={ocrMismatchApproved}
                  onChange={(e) => setOcrMismatchApproved(e.target.checked)}
                />
                <span>ارقام را بررسی کردم؛ با وجود مغایرت، ثبت پیش‌نویس را تأیید می‌کنم.</span>
              </label>
            </div>
          ) : null}
          <div className="flex flex-col gap-2 sm:flex-row">
            <V18Button type="button" onClick={addLine}>افزودن ردیف</V18Button>
            <div className="w-full sm:w-52">
              <V18Button
                type="submit"
               
                className="w-full px-5 font-semibold"
                disabled={busy || (ocrMismatch !== null && !ocrMismatchApproved)}
              >
                ثبت پیش‌نویس خرید
              </V18Button>
            </div>
          </div>
        </form>
      </div>
        </V18SlideOver>
      ) : null}

      <InventoryPanel
        eyebrow="اقلام و عملیات"
        title="خرید"
        description="سفارش خرید، رسید انبار و سررسید پرداخت تأمین‌کننده در یک فهرست."
        actions={
          canManage ? (
            <V18Button
              size="sm"
              variant="primary"
              onClick={() => {
                setLocalError("");
                setCreateOpen(true);
              }}
            >
              سفارش خرید
            </V18Button>
          ) : undefined
        }
      >
        <div className="mb-4 grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="وضعیت">
            <SearchableSelect
              value={filterStatus}
              onChange={setFilterStatus}
              options={[
                { value: "", label: "همه وضعیت‌ها" },
                ...(Object.keys(STATUS_LABELS) as Purchase["status"][]).map((s) => ({
                  value: s,
                  label: STATUS_LABELS[s],
                })),
              ]}
            />
          </Field>
          <Field label="تأمین‌کننده">
            <SearchableSelect
              value={filterSupplier}
              onChange={setFilterSupplier}
              options={allSuppliersOptions}
            />
          </Field>
          <Field label="از تاریخ">
            <JalaliDatePicker value={filterFrom} onChange={setFilterFrom} placeholder="بدون محدودیت" />
          </Field>
          <Field label="تا تاریخ">
            <JalaliDatePicker value={filterTo} onChange={setFilterTo} placeholder="بدون محدودیت" />
          </Field>
          <Field label="قلم انبار">
            <SearchableSelect value={filterItem} onChange={setFilterItem} options={itemFilterOptions} />
          </Field>
          <Field label="شمارهٔ فاکتور">
            <input
              className="v18-input"
              dir="auto"
              value={filterInvoice}
              onChange={(e) => setFilterInvoice(e.target.value)}
              placeholder="بخشی از شمارهٔ فاکتور تأمین‌کننده"
              maxLength={64}
            />
          </Field>
        </div>

        {/* The filtered set's rollup — from the same DB snapshot as the page —
            plus a CSV export of the WHOLE filtered history (not just this
            page), with Shamsi dates and exact Rial amounts. */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2 text-xs">
          <span className="text-muted-foreground">
            {toPersianDigits(String(totals?.count ?? (purchases ?? []).length))} خرید · جمع کالا{" "}
            {money.formatText(totals?.goodsRial ?? "0")}
            {totals && totals.vatRial !== "0" ? <> · مالیات {money.formatText(totals.vatRial)}</> : null}
          </span>
          <a href={csvHref} download className="v18-btn is-sm">
            خروجی CSV
          </a>
        </div>

        <ul className="divide-y divide-border rounded-lg border border-border">
          {displayedPurchases.map((p) => {
            const isExpanded = expandedId === p.id;
            return (
              <li key={p.id} className="min-w-0 px-3 py-4 text-sm sm:px-4">
                <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <span className="min-w-0 break-words">
                    <StatusBadge tone={STATUS_TONES[p.status]}>{STATUS_LABELS[p.status]}</StatusBadge>{" "}
                    {p.supplier_name ?? "بدون تأمین‌کننده"} — {money.formatText(String(p.total))}
                    {Number(p.vat_amount ?? 0) > 0 ? (
                      <span className="text-xs text-muted-foreground"> + مالیات {money.formatText(String(p.vat_amount))}</span>
                    ) : null}{" "}
                    —{" "}
                    <span className="text-xs text-muted-foreground">{formatJalali(p.purchase_date)}</span>
                    {p.supplier_invoice_number ? (
                      <span className="text-xs text-muted-foreground" dir="auto">
                        {" "}· فاکتور {toPersianDigits(p.supplier_invoice_number)}
                      </span>
                    ) : null}
                    {p.payment_due_date ? (
                      <span className="text-xs text-muted-foreground"> · سررسید {formatJalali(p.payment_due_date)}</span>
                    ) : null}
                  </span>
                  {/*
                    Actions and the settlement pickers. Selects get a full row
                    of their own on a phone (col-span-2) so they never shrink
                    below a readable width; buttons pair up two per row.
                  */}
                  <div className="grid w-full grid-cols-2 gap-2 lg:flex lg:w-auto lg:flex-wrap lg:items-end lg:justify-end">
                    {/* Every status opens — a cancelled purchase's contents are
                        still a record the operator may need to review. */}
                    <V18Button type="button" onClick={() => toggleExpanded(p.id)}>
                      {isExpanded ? "بستن" : "مشاهده جزئیات"}
                    </V18Button>
                    {canManage && (p.status === "draft" || p.status === "ordered") ? (
                      <>
                        {p.status === "draft" ? (
                          <V18Button type="button" disabled={busy} onClick={() => transition(p.id, "ordered")}>
                            ثبت سفارش
                          </V18Button>
                        ) : null}
                        <label className="col-span-2 grid min-w-0 gap-1 text-xs font-medium lg:col-span-1 lg:w-44">
                          <span>روش تسویه</span>
                          <SearchableSelect
                            value={settlementByPurchase[p.id] ?? "credit"}
                            onChange={(value) => {
                              setSettlementByPurchase((prev) => ({ ...prev, [p.id]: value }));
                              setAccountByPurchase((prev) => ({ ...prev, [p.id]: "" }));
                            }}
                            options={Object.entries(SETTLEMENT_LABELS).map(([key, label]) => ({
                              value: key,
                              label,
                            }))}
                          />
                        </label>
                        {(settlementByPurchase[p.id] ?? "credit") !== "credit" ? (
                          <PurchasePaymentAccountSelect method={settlementByPurchase[p.id]} value={accountByPurchase[p.id] ?? ""}
                            onChange={(value) => setAccountByPurchase((prev) => ({ ...prev, [p.id]: value }))} />
                        ) : null}
                        {!p.supplier_name && (settlementByPurchase[p.id] ?? "credit") === "credit" ? (
                          <div className="col-span-2 grid min-w-0 gap-1 text-xs font-medium lg:col-span-1 lg:w-44">
                            <span>تأمین‌کنندهٔ خرید نسیه</span>
                            <SearchableSelect
                              value={supplierByPurchase[p.id] ?? ""}
                              onChange={(v) => setSupplierByPurchase((prev) => ({ ...prev, [p.id]: v }))}
                              options={activeSuppliersOptionsForPurchase}
                            />
                          </div>
                        ) : null}
                        <V18Button type="button"
                          disabled={busy || (!p.supplier_name && (settlementByPurchase[p.id] ?? "credit") === "credit" && !supplierByPurchase[p.id])}
                          onClick={() => transition(p.id, "received", settlementByPurchase[p.id] ?? "credit")}
                        >
                          دریافت کالا
                        </V18Button>
                        <V18Button type="button" disabled={busy} onClick={() => transition(p.id, "cancelled")}>
                          لغو
                        </V18Button>
                      </>
                    ) : null}
                    {canManage && p.status !== "received" ? (
                      <V18Button type="button" variant="danger" disabled={busy} onClick={() => void removePurchase(p.id)}>
                        حذف
                      </V18Button>
                    ) : null}
                  </div>
                </div>

                {isExpanded ? (
                  <div className="mt-3 rounded-xl border border-border bg-muted/30 p-3">
                    <ErrorBox>{localError}</ErrorBox>
                    {!detail && detailError ? (
                      <div className="space-y-2">
                        <p className="text-sm text-destructive" role="alert">{detailError}</p>
                        <V18Button type="button" onClick={() => loadDetail(p.id)}>
                          تلاش دوباره
                        </V18Button>
                      </div>
                    ) : !detail ? (
                      <LoadingSkeleton rows={3} compact />
                    ) : editing ? (
                      <form onSubmit={saveEdit} className="space-y-3">
                        <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
                          <Field label="تأمین‌کننده">
                            <SearchableSelect
                              value={editSupplierId}
                              onChange={setEditSupplierId}
                              options={activeSuppliersOptions}
                            />
                          </Field>
                          <Field label="تاریخ خرید">
                            <JalaliDatePicker value={editPurchaseDate} onChange={setEditPurchaseDate} />
                          </Field>
                          <Field label="یادداشت">
                            <input className="v18-input" value={editNote} onChange={(e) => setEditNote(e.target.value)} placeholder="اختیاری" />
                          </Field>
                        </div>
                        <div className="space-y-2">
                          {lineRows(
                            editLines,
                            (i, patch) => setEditLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l))),
                            (i) => setEditLines((prev) => prev.filter((_, idx) => idx !== i)),
                          )}
                        </div>
                        <SupplierInvoiceFields
                          value={editInvoiceDraft}
                          onChange={setEditInvoiceDraft}
                          goodsRial={goodsRialOf(toPayloadLines(editLines))}
                          vatPercent={vatPercent}
                          purchaseDate={editPurchaseDate}
                        />
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <V18Button type="button" onClick={() => setEditLines((prev) => [...prev, emptyLine()])}>افزودن ردیف</V18Button>
                          <V18Button type="button" onClick={() => setEditing(false)}>انصراف</V18Button>
                          <div className="w-full sm:w-52">
                            <V18Button type="submit" className="w-full px-5 font-semibold" disabled={busy}>ذخیره تغییرات</V18Button>
                          </div>
                        </div>
                      </form>
                    ) : (
                      <>
                        <DataTable caption="اقلام این فاکتور خرید" tableClassName="text-xs">
                          <DataTableHead>
                            <Th>قلم انبار</Th>
                            <Th numeric>مقدار</Th>
                            <Th numeric>بهای واحد</Th>
                            <Th numeric>مبلغ کل</Th>
                          </DataTableHead>
                          <DataTableBody>
                            {detail.items.map((it) => (
                              <DataTableRow key={it.id}>
                                <Td>{it.inventory_item_name}</Td>
                                <Td numeric nowrap>
                                  {formatQuantity(it.quantity)} {it.unit}
                                </Td>
                                <Td numeric nowrap muted>
                                  {/* unit_cost is numeric(24,9); formatText only accepts integer Rial. */}
                                  {money.formatText(new Decimal(String(it.unit_cost)).toFixed(0))}
                                </Td>
                                <Td numeric nowrap>{money.formatText(String(it.extended_cost))}</Td>
                              </DataTableRow>
                            ))}
                          </DataTableBody>
                        </DataTable>

                        <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 text-xs sm:grid-cols-4">
                          <div>
                            <dt className="text-muted-foreground">تاریخ خرید</dt>
                            <dd className="mt-0.5">{formatJalali(p.purchase_date)}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">ثبت</dt>
                            <dd className="mt-0.5">{formatJalali(detail.purchase.created_at)}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">سفارش</dt>
                            <dd className="mt-0.5">{detail.purchase.ordered_at ? formatJalali(detail.purchase.ordered_at) : "—"}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">دریافت</dt>
                            <dd className="mt-0.5">{detail.purchase.received_at ? formatJalali(detail.purchase.received_at) : "—"}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">یادداشت</dt>
                            <dd className="mt-0.5 break-words">{detail.purchase.note || "—"}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">شمارهٔ فاکتور تأمین‌کننده</dt>
                            <dd className="mt-0.5 break-words" dir="auto">
                              {p.supplier_invoice_number ? toPersianDigits(p.supplier_invoice_number) : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">تاریخ فاکتور</dt>
                            <dd className="mt-0.5">{p.supplier_invoice_date ? formatJalali(p.supplier_invoice_date) : "—"}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">مالیات بر ارزش افزوده</dt>
                            <dd className="mt-0.5">{money.formatText(String(p.vat_amount ?? 0))}</dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">مبلغ قابل پرداخت</dt>
                            <dd className="mt-0.5 font-semibold">
                              {money.formatText(purchasePayableRial(String(p.total), String(p.vat_amount ?? 0)).toString())}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">تسویه</dt>
                            <dd className="mt-0.5">
                              {p.status === "received" && p.settlement_method ? (SETTLEMENT_LABELS[p.settlement_method] ?? "—") : "—"}
                              {detail?.purchase.financial_account_name ? ` · ${detail.purchase.financial_account_name}` : ""}
                              {detail?.purchase.journal_entry_id ? (
                                <V18Button variant="ghost" size="sm" onClick={() => setJournalEntryId(detail.purchase.journal_entry_id ?? null)}>
                                  مشاهده سند حسابداری
                                </V18Button>
                              ) : null}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">مهلت پرداخت</dt>
                            <dd className="mt-0.5">
                              {p.payment_terms_days != null ? `${toPersianDigits(p.payment_terms_days)} روز` : "—"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-muted-foreground">سررسید پرداخت</dt>
                            <dd className="mt-0.5">{p.payment_due_date ? formatJalali(p.payment_due_date) : "—"}</dd>
                          </div>
                        </dl>

                        {returning ? (
                          <form onSubmit={submitReturn} className="mt-4 space-y-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-500/15 p-3">
                            <p className="text-sm font-semibold">برگشت کالا به تأمین‌کننده</p>
                            <p className="text-xs text-muted-foreground">مقدار برگشتی را در واحد پایه وارد کنید. مقادیر در واحد پول انتخابی کسب‌وکار نمایش داده می‌شوند.</p>
                            <div className="space-y-2">
                              {detail.items.map((it) => (
                                <div key={it.id} className="grid gap-2 sm:grid-cols-[1fr_9rem] sm:items-end">
                                  <span className="text-sm">{it.inventory_item_name} <span className="text-xs text-muted-foreground">({formatQuantity(it.quantity)} {it.unit})</span></span>
                                  <Field label={`مقدار برگشت (${it.unit})`}>
                                    <PersianNumberInput className="v18-input" dir="ltr" inputMode="decimal" allowNegative={false} value={returnQuantities[it.id] ?? ""} onChange={(e) => setReturnQuantities((prev) => ({ ...prev, [it.id]: e.target.value }))} />
                                  </Field>
                                </div>
                              ))}
                            </div>
                            <div className="grid gap-3 sm:grid-cols-2">
                              <Field label="روش تسویه">
                                <SearchableSelect value={returnSettlement} onChange={(v) => setReturnSettlement(v as typeof returnSettlement)} options={[
                                  { value: "accounts_payable", label: "کاهش بدهی تأمین‌کننده" },
                                  { value: "cash", label: "نقدی" },
                                  { value: "bank", label: "بانکی" },
                                  { value: "supplier_receivable", label: "طلب از تأمین‌کننده" },
                                ]} />
                              </Field>
                              <Field label="دلیل برگشت">
                                <input className="v18-input" value={returnReason} onChange={(e) => setReturnReason(e.target.value)} placeholder="مثلاً کالای معیوب" required />
                              </Field>
                            </div>
                            <div className="flex flex-col gap-2 sm:flex-row">
                              <V18Button type="submit" className="w-full px-5 font-semibold" disabled={busy}>ثبت برگشت</V18Button>
                              <V18Button type="button" onClick={() => setReturning(false)}>انصراف</V18Button>
                            </div>
                          </form>
                        ) : null}

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {!canManage ? null : isEditable(p.status) ? (
                            <V18Button type="button" disabled={busy} onClick={() => startEditing(p)}>
                              ویرایش
                            </V18Button>
                          ) : p.status === "received" ? (
                            <>
                              <V18Button type="button" disabled={busy} onClick={startReturning}>
                                برگشت به تأمین‌کننده
                              </V18Button>
                              <p className="text-xs text-muted-foreground">
                                {inventorySystem === "periodic"
                                  ? // Issue #915 — ادواری is a credit note: Debit تسویه / Credit «خرید طی دوره» (۵۱۰۵)، بدون اثر انبار.
                                    "خرید ادواری فقط سند حسابداری دارد؛ برگشت آن یک سند برگشت از خرید (بستانکار «خرید» ۵۱۰۵) ثبت می‌کند و اثری روی موجودی ندارد."
                                  : "خرید دریافت‌شده قابل ویرایش نیست؛ برای اصلاح از «برگشت به تأمین‌کننده» استفاده کنید."}
                              </p>
                            </>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              خرید لغوشده فقط قابل مشاهده است و جایی برای اصلاح یا برگشت ندارد.
                            </p>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
          {purchases === null && !listError ? (
            <li className="p-1">
              <LoadingSkeleton rows={3} compact label="در حال بارگذاری فهرست خریدها" />
            </li>
          ) : null}
          {listError ? (
            <li className="flex flex-col items-start gap-2 p-3 text-sm">
              <p className="text-destructive" role="alert">{listError}</p>
              <V18Button type="button" onClick={loadPurchases}>
                تلاش دوباره
              </V18Button>
            </li>
          ) : null}
          {purchases && displayedPurchases.length === 0 && !listError ? (
            <li className="p-3 text-sm text-muted-foreground">خریدی ثبت نشده است.</li>
          ) : null}
        </ul>

        {pagination && pagination.pages > 1 ? (
          <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3 text-xs">
            <V18Button type="button" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              صفحهٔ قبل
            </V18Button>
            <span className="text-muted-foreground">
              صفحهٔ {toPersianDigits(String(Math.min(page, pagination.pages)))} از{" "}
              {toPersianDigits(String(pagination.pages))} · {toPersianDigits(String(pagination.total))} خرید
            </span>
            <V18Button
              type="button"
             
              size="sm"
              disabled={page >= pagination.pages}
              onClick={() => setPage(page + 1)}
            >
              صفحهٔ بعد
            </V18Button>
          </div>
        ) : null}
      </InventoryPanel>
    </div>
  );
}
