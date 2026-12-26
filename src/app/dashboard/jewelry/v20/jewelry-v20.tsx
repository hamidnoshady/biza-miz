"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Decimal from "decimal.js";
import {
  BarChart3Icon,
  CoinsIcon,
  GemIcon,
  PlusIcon,
  ScaleIcon,
  UsersIcon,
} from "lucide-react";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useMoney } from "@/components/money/money-context";
import type { MoneyUnit } from "@/lib/money";
import { formatPersianNumber, formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { cn } from "@/lib/utils";
import { api, errorMessage as sharedErrorMessage } from "../../ui";
import { KnowledgeHelpButton } from "../../knowledge-help";
import { ItemAuditPanel } from "../../item-audit-panel";
import {
  SpecialChipGroup,
  SpecialCommandHeader,
  SpecialDataTable,
  SpecialDrawer,
  SpecialEmptyState,
  SpecialErrorBanner,
  SpecialField,
  SpecialHero,
  SpecialInfoBanner,
  SpecialMetaGrid,
  SpecialSearchInput,
  SpecialStatusPill,
  SpecialSummaryStrip,
  SpecialTableSkeleton,
  SpecialWorkspaceTabs,
  specialStyles as styles,
  type SpecialColumn,
} from "../../special-v20/special-primitives";

export type Purity = "18" | "21" | "24";
export type WeightItemStatus = "in_stock" | "reserved" | "sold";

export const PURITY_LABELS: Record<Purity, string> = {
  "18": "۱۸ عیار",
  "21": "۲۱ عیار",
  "24": "۲۴ عیار (طلای ۹۹۹)",
};

export const WEIGHT_ITEM_STATUS_LABELS: Record<WeightItemStatus, string> = {
  in_stock: "موجود",
  reserved: "رزرو شده",
  sold: "فروخته‌شده",
};

export interface WeightItem {
  id: string;
  name: string;
  sku: string | null;
  isActive: boolean;
  purity: Purity;
  grossWeight: string;
  netWeight: string;
  unitCostPerGram: string | null;
  status: WeightItemStatus;
  stoneCost: number;
  consignorId: string | null;
  consignorName: string | null;
}

export interface ItemStone {
  id: string;
  stoneType: string;
  carat: string;
  cost: number;
}

export interface GoldPriceRow {
  id: string;
  purity: Purity;
  priceDate: string;
  pricePerGram: number;
  source: "manual" | "external";
}

export interface Consignor {
  id: string;
  name: string;
  phone: string | null;
  notes: string | null;
}

interface WeightCount {
  id: string;
  countDate: string;
  purity: Purity;
  countedWeight: string;
  systemWeight: string;
  variance: string;
  variancePercent: number | null;
  notes: string | null;
}

interface ReconciliationRow {
  purity: Purity;
  systemWeight: string;
  pieces: number;
  lastCount: WeightCount | null;
}

interface ConsignorSummary {
  consignorId: string;
  name: string;
  itemsOnHand: number;
  totalOwed: number;
  totalPaid: number;
  balance: number;
}

type TabKey = "items" | "prices" | "consignors" | "reports";
type PurityFilter = "all" | Purity;
type ItemDetailTab = "info" | "stones" | "history";

type ActiveDrawer =
  | { kind: "none" }
  | { kind: "add_item" }
  | { kind: "add_rate" }
  | { kind: "add_consignor" }
  | { kind: "add_count" }
  | { kind: "payout"; summary: ConsignorSummary }
  | { kind: "item_detail"; itemId: string };

function jewelryErrorMessage(code: string | undefined): string {
  const map: Record<string, string> = {
    industry_mismatch: "این بخش فقط برای کسب‌وکارهای طلا و جواهر در دسترس است.",
    invalid_payment_method: "روش پرداخت نامعتبر است.",
    invalid_making_charge: "نوع اجرت نامعتبر است.",
    invalid_weight_attributes: "وزن یا عیار واردشده معتبر نیست.",
  };
  return map[code ?? ""] ?? sharedErrorMessage(code);
}

function rialPerGramToInputText(value: string | null | undefined, unit: MoneyUnit): string {
  if (value == null || value === "") return "";
  try {
    return unit === "rial" ? value : new Decimal(value).div(10).toString();
  } catch {
    return "";
  }
}

function inputPerGramToRialText(value: string, unit: MoneyUnit): string {
  if (!value.trim()) return "";
  try {
    return unit === "rial" ? value : new Decimal(value).times(10).toString();
  } catch {
    return "";
  }
}

function formatPerGram(value: string, unit: MoneyUnit): string {
  try {
    const inUnit = unit === "rial" ? new Decimal(value) : new Decimal(value).div(10);
    const rounded = inUnit.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    return `${formatPersianNumber(rounded)} ${unit === "rial" ? "ریال" : "تومان"}`;
  } catch {
    return "تعیین نشده";
  }
}

function statusTone(status: WeightItemStatus): "success" | "warn" | "neutral" {
  if (status === "in_stock") return "success";
  if (status === "reserved") return "warn";
  return "neutral";
}

export function JewelryV20Workspace({ canEditProduct = false }: { canEditProduct?: boolean }) {
  const money = useMoney();
  const [items, setItems] = useState<WeightItem[] | null>(null);
  const [prices, setPrices] = useState<GoldPriceRow[] | null>(null);
  const [consignors, setConsignors] = useState<Consignor[] | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationRow[]>([]);
  const [counts, setCounts] = useState<WeightCount[]>([]);
  const [summaries, setSummaries] = useState<ConsignorSummary[]>([]);
  const [reportsLoaded, setReportsLoaded] = useState(false);

  const [tab, setTab] = useState<TabKey>("items");
  const [search, setSearch] = useState("");
  const [purityFilter, setPurityFilter] = useState<PurityFilter>("all");
  const [drawer, setDrawerState] = useState<ActiveDrawer>({ kind: "none" });
  const setDrawer = useCallback((next: ActiveDrawer) => {
    if (next.kind !== "none") setError("");
    setDrawerState(next);
  }, []);
  const [detailTab, setDetailTab] = useState<ItemDetailTab>("info");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Add item form state
  const [itemName, setItemName] = useState("");
  const [itemSku, setItemSku] = useState("");
  const [itemPurity, setItemPurity] = useState<Purity>("18");
  const [itemGross, setItemGross] = useState("");
  const [itemNet, setItemNet] = useState("");
  const [itemCostPerGram, setItemCostPerGram] = useState("");

  // Add rate form state
  const [ratePurity, setRatePurity] = useState<Purity>("18");
  const [rateValue, setRateValue] = useState("");

  // Add consignor form state
  const [consignorName, setConsignorName] = useState("");
  const [consignorPhone, setConsignorPhone] = useState("");
  const [consignorNotes, setConsignorNotes] = useState("");

  // Record weight count form state
  const [countPurity, setCountPurity] = useState<Purity>("18");
  const [countedWeight, setCountedWeight] = useState("");
  const [countNotes, setCountNotes] = useState("");

  // Payout form state
  const [payoutAmount, setPayoutAmount] = useState("");
  const [payoutMethod, setPayoutMethod] = useState<"cash" | "bank">("bank");

  // Item detail edit / stones / consign state
  const [editGross, setEditGross] = useState("");
  const [editNet, setEditNet] = useState("");
  const [editCostPerGram, setEditCostPerGram] = useState("");
  const [selectedConsignorId, setSelectedConsignorId] = useState("");
  const [stones, setStones] = useState<ItemStone[] | null>(null);
  const [stonesLoading, setStonesLoading] = useState(false);
  const [stoneType, setStoneType] = useState("");
  const [stoneCarat, setStoneCarat] = useState("");
  const [stoneCost, setStoneCost] = useState("");

  const loadCore = useCallback(async () => {
    const [itemsRes, pricesRes, consignorsRes] = await Promise.allSettled([
      api<{ items: WeightItem[]; error?: string; message?: string }>("/api/jewelry/items"),
      api<{ prices: GoldPriceRow[] }>("/api/jewelry/prices"),
      api<{ consignors: Consignor[] }>("/api/jewelry/consignors"),
    ]);
    if (itemsRes.status === "fulfilled" && itemsRes.value.ok) {
      setItems(itemsRes.value.data.items);
    } else if (itemsRes.status === "fulfilled") {
      setError(itemsRes.value.data.message || jewelryErrorMessage(itemsRes.value.data.error));
      setItems([]);
    }
    if (pricesRes.status === "fulfilled" && pricesRes.value.ok) {
      setPrices(pricesRes.value.data.prices);
    } else if (pricesRes.status === "fulfilled") {
      setPrices([]);
    }
    if (consignorsRes.status === "fulfilled" && consignorsRes.value.ok) {
      setConsignors(consignorsRes.value.data.consignors);
    } else if (consignorsRes.status === "fulfilled") {
      setConsignors([]);
    }
  }, []);

  const loadReports = useCallback(async () => {
    const [countsResult, summariesResult] = await Promise.allSettled([
      api<{ reconciliation: ReconciliationRow[]; counts: WeightCount[] }>(
        "/api/jewelry/reports/weight-counts",
      ),
      api<{ summaries: ConsignorSummary[] }>("/api/jewelry/reports/consignors"),
    ]);
    if (countsResult.status === "fulfilled" && countsResult.value.ok) {
      setReconciliation(countsResult.value.data.reconciliation);
      setCounts(countsResult.value.data.counts);
    }
    if (summariesResult.status === "fulfilled" && summariesResult.value.ok) {
      setSummaries(summariesResult.value.data.summaries);
    }
    setReportsLoaded(true);
  }, []);

  useEffect(() => {
    void loadCore();
    void loadReports();
  }, [loadCore, loadReports]);

  const selectedItem = useMemo(
    () =>
      drawer.kind === "item_detail" && items
        ? items.find((it) => it.id === drawer.itemId) ?? null
        : null,
    [drawer, items],
  );

  const loadItemStones = useCallback(async (itemId: string) => {
    setStonesLoading(true);
    const res = await api<{ stones: ItemStone[] }>(`/api/jewelry/items/${itemId}`);
    setStonesLoading(false);
    if (res.ok) setStones(res.data.stones);
  }, []);

  function openItemDetail(item: WeightItem) {
    setDetailTab("info");
    setEditGross(item.grossWeight);
    setEditNet(item.netWeight);
    setEditCostPerGram(rialPerGramToInputText(item.unitCostPerGram, money.unit));
    setSelectedConsignorId(consignors?.[0]?.id ?? "");
    setStones(null);
    setStoneType("");
    setStoneCarat("");
    setStoneCost("");
    setDrawer({ kind: "item_detail", itemId: item.id });
    void loadItemStones(item.id);
  }

  async function runAction(fn: () => Promise<{ ok: boolean; data: { error?: string; message?: string } }>): Promise<boolean> {
    setBusy(true);
    setError("");
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      setError(res.data.message || jewelryErrorMessage(res.data.error));
      return false;
    }
    await Promise.all([loadCore(), loadReports()]);
    return true;
  }

  async function submitNewItem(e: React.FormEvent) {
    e.preventDefault();
    if (!itemName.trim() || !itemGross.trim() || !itemNet.trim()) return;
    const ok = await runAction(() =>
      api("/api/jewelry/items", {
        method: "POST",
        body: JSON.stringify({
          name: itemName.trim(),
          sku: itemSku.trim() || null,
          purity: itemPurity,
          grossWeight: itemGross,
          netWeight: itemNet,
          unitCostPerGram: inputPerGramToRialText(itemCostPerGram, money.unit) || null,
        }),
      }),
    );
    if (ok) {
      setItemName("");
      setItemSku("");
      setItemGross("");
      setItemNet("");
      setItemCostPerGram("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitRate(e: React.FormEvent) {
    e.preventDefault();
    if (!rateValue.trim()) return;
    const ok = await runAction(() =>
      api("/api/jewelry/prices", {
        method: "POST",
        body: JSON.stringify({
          purity: ratePurity,
          pricePerGram: money.fromInput(Math.max(1, Math.round(Number(rateValue)))),
        }),
      }),
    );
    if (ok) {
      setRateValue("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitConsignor(e: React.FormEvent) {
    e.preventDefault();
    if (!consignorName.trim()) return;
    const ok = await runAction(() =>
      api("/api/jewelry/consignors", {
        method: "POST",
        body: JSON.stringify({
          name: consignorName.trim(),
          phone: consignorPhone.trim() || null,
          notes: consignorNotes.trim() || null,
        }),
      }),
    );
    if (ok) {
      setConsignorName("");
      setConsignorPhone("");
      setConsignorNotes("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitWeightCount(e: React.FormEvent) {
    e.preventDefault();
    if (!countedWeight.trim()) return;
    const ok = await runAction(() =>
      api("/api/jewelry/reports/weight-counts", {
        method: "POST",
        body: JSON.stringify({
          purity: countPurity,
          countedWeight,
          notes: countNotes.trim() || null,
        }),
      }),
    );
    if (ok) {
      setCountedWeight("");
      setCountNotes("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitPayout(e: React.FormEvent) {
    e.preventDefault();
    if (drawer.kind !== "payout" || !payoutAmount.trim()) return;
    const ok = await runAction(() =>
      api(`/api/jewelry/consignors/${drawer.summary.consignorId}/payout`, {
        method: "POST",
        body: JSON.stringify({
          amount: money.fromInput(Math.max(0, Math.round(Number(payoutAmount)))),
          paymentMethod: payoutMethod,
        }),
      }),
    );
    if (ok) {
      setPayoutAmount("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitEditItem(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedItem) return;
    await runAction(() =>
      api(`/api/jewelry/items/${selectedItem.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          grossWeight: editGross,
          netWeight: editNet,
          unitCostPerGram: inputPerGramToRialText(editCostPerGram, money.unit) || null,
        }),
      }),
    );
  }

  async function submitConsignItem(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedItem || !selectedConsignorId) return;
    await runAction(() =>
      api(`/api/jewelry/items/${selectedItem.id}/consign`, {
        method: "POST",
        body: JSON.stringify({ consignorId: selectedConsignorId }),
      }),
    );
  }

  async function submitAddStone(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedItem || !stoneType.trim() || !stoneCarat.trim() || !stoneCost.trim()) return;
    const ok = await runAction(() =>
      api(`/api/jewelry/items/${selectedItem.id}/stones`, {
        method: "POST",
        body: JSON.stringify({
          stoneType: stoneType.trim(),
          carat: stoneCarat,
          cost: money.fromInput(Math.max(0, Math.round(Number(stoneCost)))),
        }),
      }),
    );
    if (ok) {
      setStoneType("");
      setStoneCarat("");
      setStoneCost("");
      void loadItemStones(selectedItem.id);
    }
  }

  async function removeStone(stoneId: string) {
    if (!selectedItem) return;
    const ok = await runAction(() =>
      api(`/api/jewelry/items/${selectedItem.id}/stones/${stoneId}`, { method: "DELETE" }),
    );
    if (ok) void loadItemStones(selectedItem.id);
  }

  const latestRateByPurity = useMemo(() => {
    const map: Partial<Record<Purity, GoldPriceRow>> = {};
    for (const row of prices ?? []) {
      if (!map[row.purity]) map[row.purity] = row;
    }
    return map;
  }, [prices]);

  const activeItems = useMemo(
    () => (items ?? []).filter((it) => it.status !== "sold"),
    [items],
  );

  const metrics = useMemo(() => {
    let totalNet = new Decimal(0);
    let net18 = new Decimal(0);
    let net21 = new Decimal(0);
    let net24 = new Decimal(0);
    let totalEstRial = 0;

    for (const it of activeItems) {
      const net = new Decimal(it.netWeight || "0");
      totalNet = totalNet.plus(net);
      if (it.purity === "18") net18 = net18.plus(net);
      else if (it.purity === "21") net21 = net21.plus(net);
      else net24 = net24.plus(net);
      const rate = latestRateByPurity[it.purity]?.pricePerGram ?? 0;
      totalEstRial += Math.round(net.times(rate).toNumber()) + (it.stoneCost || 0);
    }

    const totalConsignBalance = summaries.reduce((sum, s) => sum + Math.max(0, s.balance), 0);
    const totalValNum = totalNet.toNumber();
    const pct = (part: Decimal) => (totalValNum > 0 ? Math.round(part.div(totalNet).times(100).toNumber()) : 0);

    return {
      totalNetText: formatQuantity(totalNet.toFixed(2)),
      totalEstRial,
      activeCount: activeItems.length,
      consignedCount: activeItems.filter((it) => Boolean(it.consignorId)).length,
      totalConsignBalance,
      pct18: pct(net18),
      pct21: pct(net21),
      pct24: pct(net24),
    };
  }, [activeItems, latestRateByPurity, summaries]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("fa");
    return (items ?? []).filter((it) => {
      if (purityFilter !== "all" && it.purity !== purityFilter) return false;
      if (!q) return true;
      return (
        it.name.toLocaleLowerCase("fa").includes(q) ||
        (it.sku ?? "").toLowerCase().includes(q) ||
        (it.consignorName ?? "").toLocaleLowerCase("fa").includes(q)
      );
    });
  }, [items, purityFilter, search]);

  const itemColumns: readonly SpecialColumn<WeightItem>[] = [
    {
      key: "name",
      label: "قطعه و کد کالا",
      render: (it) => (
        <div>
          <span className={styles.cellTitle}>{it.name}</span>
          <span className={styles.cellSub}>
            {it.sku ? <span className={styles.codeChip}>{it.sku}</span> : "بدون کد"}
            {it.consignorName ? ` · امانی: ${it.consignorName}` : ""}
          </span>
        </div>
      ),
    },
    {
      key: "purity",
      label: "عیار",
      render: (it) => PURITY_LABELS[it.purity],
    },
    {
      key: "weight",
      label: "وزن خالص / ناخالص",
      numeric: true,
      render: (it) => (
        <span className={styles.num}>
          {formatQuantity(it.netWeight)} / {formatQuantity(it.grossWeight)} گرم
        </span>
      ),
    },
    {
      key: "cost",
      label: "بهای هر گرم",
      numeric: true,
      render: (it) =>
        it.unitCostPerGram ? formatPerGram(it.unitCostPerGram, money.unit) : "تعیین نشده",
    },
    {
      key: "stones",
      label: "سنگ‌ها",
      numeric: true,
      hideOnMobileCard: true,
      render: (it) => (it.stoneCost > 0 ? money.format(it.stoneCost) : "—"),
    },
    {
      key: "status",
      label: "وضعیت",
      render: (it) => (
        <SpecialStatusPill tone={statusTone(it.status)}>
          {WEIGHT_ITEM_STATUS_LABELS[it.status]}
        </SpecialStatusPill>
      ),
    },
  ];

  const priceColumns: readonly SpecialColumn<GoldPriceRow>[] = [
    {
      key: "purity",
      label: "عیار",
      render: (row) => <span className={styles.cellTitle}>{PURITY_LABELS[row.purity]}</span>,
    },
    {
      key: "price",
      label: "نرخ هر گرم",
      numeric: true,
      render: (row) => <strong className={styles.num}>{money.format(row.pricePerGram)}</strong>,
    },
    {
      key: "date",
      label: "تاریخ ثبت",
      render: (row) => formatJalali(row.priceDate, { withMonthName: true }),
    },
    {
      key: "source",
      label: "منبع",
      render: (row) => (
        <SpecialStatusPill tone={row.source === "external" ? "success" : "neutral"}>
          {row.source === "external" ? "دریافتی از سرویس بیرونی" : "ثبت دستی"}
        </SpecialStatusPill>
      ),
    },
  ];

  const consignorColumns: readonly SpecialColumn<Consignor>[] = [
    {
      key: "name",
      label: "نام امانت‌گذار",
      render: (c) => <span className={styles.cellTitle}>{c.name}</span>,
    },
    {
      key: "phone",
      label: "تلفن",
      render: (c) => (c.phone ? <bdi dir="ltr">{toPersianDigits(c.phone)}</bdi> : "—"),
    },
    {
      key: "notes",
      label: "یادداشت",
      render: (c) => c.notes || "—",
    },
  ];

  const rate18 = latestRateByPurity["18"]?.pricePerGram;
  const rate21 = latestRateByPurity["21"]?.pricePerGram;
  const loading = items === null || prices === null || consignors === null;

  return (
    <div className={styles.workspace}>
      <SpecialCommandHeader
        title="طلا و جواهر"
        subtitle="کالاهای وزنی، نرخ روز طلا، امانت‌گذاران و فروش قطعات طلا."
        syncPill={
          rate18 ? (
            <span>
              ۱۸ عیار: <b className={styles.num}>{money.format(rate18)}</b>
            </span>
          ) : (
            <span>نرخ روز ثبت‌نشده</span>
          )
        }
        actions={
          <>
            <button
              type="button"
              className={styles.btn}
              onClick={() => setDrawer({ kind: "add_rate" })}
            >
              <CoinsIcon size={14} aria-hidden="true" />
              ثبت نرخ امروز
            </button>
            <button
              type="button"
              className={cn(styles.btn, styles.btnPrimary)}
              onClick={() => setDrawer({ kind: "add_item" })}
            >
              <PlusIcon size={14} aria-hidden="true" />
              افزودن کالا
            </button>
            <KnowledgeHelpButton section="jewelry" />
          </>
        }
        badges={
          <>
            {rate18 ? (
              <SpecialStatusPill>
                ۱۸ عیار: <b className={styles.num}>{money.format(rate18)}</b>
              </SpecialStatusPill>
            ) : null}
            {rate21 ? (
              <SpecialStatusPill tone="warn">
                ۲۱ عیار: <b className={styles.num}>{money.format(rate21)}</b>
              </SpecialStatusPill>
            ) : null}
          </>
        }
        onBranchChange={() => {
          void loadCore();
          void loadReports();
        }}
      />

      <SpecialErrorBanner message={drawer.kind === "none" ? error : ""} onDismiss={() => setError("")} />

      <SpecialHero
        badges={[
          { text: "طلا و جواهر · وزنی و عیاری", tone: "primary" },
          {
            text: `${toPersianDigits(metrics.activeCount)} قطعه فعال`,
            tone: "neutral",
          },
        ]}
        title="ارزش تقریبی موجودی فعال (بر اساس آخرین نرخ ثبت‌شده و سنگ‌ها)"
        amount={money.formatText(String(metrics.totalEstRial), { withUnit: false })}
        unit={money.unitLabel}
        meta={
          <span>
            مجموع وزن خالص موجود: <b className={styles.num}>{metrics.totalNetText} گرم</b>
          </span>
        }
        stats={[
          {
            label: "قطعات موجود و رزرو",
            value: `${toPersianDigits(metrics.activeCount)} قطعه`,
            sub: `${metrics.totalNetText} گرم خالص`,
            onClick: () => {
              setTab("items");
              setPurityFilter("all");
            },
          },
          {
            label: "قطعات امانی نزد فروشگاه",
            value: `${toPersianDigits(metrics.consignedCount)} قطعه`,
            sub: `${toPersianDigits(consignors?.length ?? 0)} امانت‌گذار`,
            onClick: () => setTab("consignors"),
          },
          {
            label: "ماندهٔ تسویه‌نشده امانت‌گذاران",
            value: money.format(metrics.totalConsignBalance),
            sub: "از فروش‌های ثبت‌شده",
          },
        ]}
        ledgerTitle="ترکیب عیار موجودی فعال"
        meters={[
          {
            label: "سهم وزنی به تفکیک عیار",
            value: `${metrics.totalNetText} گرم`,
            segments: [
              { label: `۱۸ عیار (${toPersianDigits(metrics.pct18)}٪)`, pct: metrics.pct18, tone: "ok", color: "#3ea654" },
              { label: `۲۱ عیار (${toPersianDigits(metrics.pct21)}٪)`, pct: metrics.pct21, tone: "warn", color: "#f0b429" },
              { label: `۲۴ عیار (${toPersianDigits(metrics.pct24)}٪)`, pct: metrics.pct24, tone: "neutral", color: "#8a8a8a" },
            ],
          },
        ]}
        ledgerList={[
          { label: "آخرین نرخ ۱۸ عیار", value: rate18 ? money.format(rate18) : "ثبت‌نشده" },
          { label: "آخرین نرخ ۲۱ عیار", value: rate21 ? money.format(rate21) : "ثبت‌نشده" },
          {
            label: "آخرین نرخ ۲۴ عیار",
            value: latestRateByPurity["24"] ? money.format(latestRateByPurity["24"].pricePerGram) : "ثبت‌نشده",
          },
        ]}
      />

      <SpecialWorkspaceTabs
        ariaLabel="بخش‌های طلا و جواهر"
        activeKey={tab}
        onChange={setTab}
        tabs={[
          { key: "items", label: "کالاها", count: items?.length, icon: <GemIcon size={14} aria-hidden="true" /> },
          { key: "prices", label: "نرخ طلا", count: prices?.length, icon: <CoinsIcon size={14} aria-hidden="true" /> },
          { key: "consignors", label: "امانت‌گذاران", count: consignors?.length, icon: <UsersIcon size={14} aria-hidden="true" /> },
          { key: "reports", label: "گزارش‌ها", count: counts.length, icon: <BarChart3Icon size={14} aria-hidden="true" /> },
        ]}
      />

      {loading ? (
        <SpecialTableSkeleton rows={6} label="در حال بارگذاری اطلاعات طلا و جواهر" />
      ) : null}

      {!loading && tab === "items" ? (
        <section className={styles.panel} aria-label="کالاهای وزنی طلا">
          <div className={styles.panelHeading}>
            <div>
              <h2>کالاهای وزنی طلا</h2>
              <p>هر قطعه طلا با وزن و عیار خودش؛ برای ویرایش بها، سنگ‌ها، امانی یا تاریخچه روی ردیف کلیک کنید.</p>
            </div>
            <div className={styles.panelActions}>
              <Link href="/accounting/pos" className={styles.btn}>
                فروش در فاکتور
              </Link>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_item" })}
              >
                <PlusIcon size={14} aria-hidden="true" />
                افزودن کالا
              </button>
            </div>
          </div>

          <div className={styles.toolbar}>
            <div className={styles.toolbarStart}>
              <SpecialSearchInput
                value={search}
                onChange={setSearch}
                placeholder="جستجو در نام قطعه، کد کالا یا امانت‌گذار..."
                ariaLabel="جستجو در کالاهای طلا"
              />
              <SpecialChipGroup
                ariaLabel="فیلتر بر اساس عیار"
                activeKey={purityFilter}
                onChange={setPurityFilter}
                chips={[
                  { key: "all", label: "همه", count: items.length },
                  { key: "18", label: "۱۸ عیار", count: items.filter((i) => i.purity === "18").length },
                  { key: "21", label: "۲۱ عیار", count: items.filter((i) => i.purity === "21").length },
                  { key: "24", label: "۲۴ عیار", count: items.filter((i) => i.purity === "24").length },
                ]}
              />
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست کالاهای وزنی طلا"
            columns={itemColumns}
            rows={filteredItems}
            rowKey={(it) => it.id}
            selectedKey={selectedItem?.id ?? null}
            onRowClick={openItemDetail}
            emptyTitle="کالایی ثبت نشده است"
            emptyDescription="اولین قطعهٔ وزنی طلا را با عیار و وزن خالص/ناخالص ثبت کنید."
            emptyAction={
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_item" })}
              >
                افزودن کالا
              </button>
            }
          />
        </section>
      ) : null}

      {!loading && tab === "prices" ? (
        <section className={styles.panel} aria-label="تابلوی نرخ روز طلا">
          <div className={styles.panelHeading}>
            <div>
              <h2>تابلوی نرخ روز طلا</h2>
              <p>آخرین نرخ ثبت‌شده هر عیار تا زمان ثبت نرخ جدید برای فروش‌ها استفاده می‌شود.</p>
            </div>
            <div className={styles.panelActions}>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_rate" })}
              >
                <PlusIcon size={14} aria-hidden="true" />
                ثبت نرخ امروز
              </button>
            </div>
          </div>

          <SpecialDataTable
            caption="تابلوی نرخ روز طلا"
            columns={priceColumns}
            rows={prices}
            rowKey={(row) => row.id}
            emptyTitle="نرخی ثبت نشده است"
            emptyDescription="نرخ هر گرم طلا را برای عیارهای ۱۸، ۲۱ یا ۲۴ ثبت کنید."
          />
        </section>
      ) : null}

      {!loading && tab === "consignors" ? (
        <section className={styles.panel} aria-label="امانت‌گذاران">
          <div className={styles.panelHeading}>
            <div>
              <h2>امانت‌گذاران (امانی)</h2>
              <p>صاحبان کالاهای امانی که فروشگاه برای فروش نگهداری می‌کند.</p>
            </div>
            <div className={styles.panelActions}>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_consignor" })}
              >
                <PlusIcon size={14} aria-hidden="true" />
                افزودن امانت‌گذار
              </button>
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست امانت‌گذاران طلا"
            columns={consignorColumns}
            rows={consignors}
            rowKey={(c) => c.id}
            emptyTitle="امانت‌گذاری ثبت نشده است"
            emptyDescription="ابتدا امانت‌گذار را ثبت کنید تا بتوانید قطعات را به نام او امانی کنید."
          />
        </section>
      ) : null}

      {!loading && tab === "reports" ? (
        !reportsLoaded ? (
          <SpecialTableSkeleton rows={5} label="در حال بارگذاری گزارش‌های طلا و جواهر" />
        ) : (
          <div className="space-y-4">
            <SpecialSummaryStrip
              items={[
                { label: "عیارهای دارای موجودی", value: toPersianDigits(reconciliation.length) },
                { label: "شمارش‌های ثبت‌شده", value: toPersianDigits(counts.length) },
                {
                  label: "جمع ماندهٔ امانت‌گذاران",
                  value: money.format(metrics.totalConsignBalance),
                  tone: metrics.totalConsignBalance > 0 ? "warn" : "primary",
                },
              ]}
            />

            <section className={styles.panel} aria-label="تطبیق وزنی">
              <div className={styles.panelHeading}>
                <div>
                  <h2>تطبیق وزنی</h2>
                  <p>مقایسهٔ وزن خالص سیستمی هر عیار با آخرین شمارش فیزیکی ترازو.</p>
                </div>
                <div className={styles.panelActions}>
                  <button
                    type="button"
                    className={cn(styles.btn, styles.btnPrimary)}
                    onClick={() => setDrawer({ kind: "add_count" })}
                  >
                    <ScaleIcon size={14} aria-hidden="true" />
                    ثبت شمارش فیزیکی
                  </button>
                </div>
              </div>
              <SpecialDataTable
                caption="جدول تطبیق وزنی عیارها"
                rows={reconciliation}
                rowKey={(r) => r.purity}
                columns={[
                  { key: "purity", label: "عیار", render: (r) => PURITY_LABELS[r.purity] },
                  {
                    key: "system",
                    label: "وزن سیستمی",
                    numeric: true,
                    render: (r) => `${formatQuantity(r.systemWeight)} گرم (${toPersianDigits(r.pieces)} قطعه)`,
                  },
                  {
                    key: "counted",
                    label: "آخرین شمارش",
                    numeric: true,
                    render: (r) =>
                      r.lastCount ? `${formatQuantity(r.lastCount.countedWeight)} گرم` : "ثبت‌نشده",
                  },
                  {
                    key: "variance",
                    label: "مغایرت",
                    render: (r) =>
                      r.lastCount ? (
                        <SpecialStatusPill tone={Number(r.lastCount.variance) === 0 ? "success" : "danger"}>
                          <bdi dir="ltr">{formatQuantity(r.lastCount.variance)}</bdi> گرم
                        </SpecialStatusPill>
                      ) : (
                        "—"
                      ),
                  },
                ]}
                emptyTitle="کالای وزنی موجودی ثبت نشده است"
              />
            </section>

            <section className={styles.panel} aria-label="صورت‌حساب امانت‌گذاران">
              <div className={styles.panelHeading}>
                <div>
                  <h2>صورت‌حساب امانت‌گذاران</h2>
                  <p>بدهی هر امانت‌گذار از فروش قطعات امانی محاسبه می‌شود؛ سود فروش سهم فروشگاه است.</p>
                </div>
              </div>
              <SpecialDataTable
                caption="صورت‌حساب امانت‌گذاران"
                rows={summaries}
                rowKey={(s) => s.consignorId}
                columns={[
                  { key: "name", label: "امانت‌گذار", render: (s) => <span className={styles.cellTitle}>{s.name}</span> },
                  { key: "onHand", label: "قطعات نزد فروشگاه", numeric: true, render: (s) => toPersianDigits(s.itemsOnHand) },
                  { key: "owed", label: "فروش‌شده", numeric: true, render: (s) => money.format(s.totalOwed) },
                  { key: "paid", label: "پرداخت‌شده", numeric: true, render: (s) => money.format(s.totalPaid) },
                  {
                    key: "balance",
                    label: "مانده و تسویه",
                    render: (s) => (
                      <div className={styles.actionRow}>
                        <strong className={styles.num}>{money.format(s.balance)}</strong>
                        {s.balance > 0 ? (
                          <button
                            type="button"
                            className={cn(styles.btn, styles.btnSm)}
                            disabled={busy}
                            onClick={() => {
                              setPayoutAmount(String(money.toInput(s.balance)));
                              setPayoutMethod("bank");
                              setDrawer({ kind: "payout", summary: s });
                            }}
                          >
                            تسویه
                          </button>
                        ) : null}
                      </div>
                    ),
                  },
                ]}
                emptyTitle="امانت‌گذاری ثبت نشده است"
              />
            </section>

            <section className={styles.panel} aria-label="تاریخچهٔ شمارش">
              <div className={styles.panelHeading}>
                <div>
                  <h2>تاریخچهٔ شمارش</h2>
                </div>
              </div>
              {counts.length === 0 ? (
                <SpecialEmptyState title="شمارشی ثبت نشده است" />
              ) : (
                <SpecialDataTable
                  caption="تاریخچهٔ شمارش‌های وزنی"
                  rows={counts}
                  rowKey={(c) => c.id}
                  columns={[
                    { key: "date", label: "تاریخ", render: (c) => formatJalali(c.countDate, { withMonthName: true }) },
                    { key: "purity", label: "عیار", render: (c) => PURITY_LABELS[c.purity] },
                    { key: "counted", label: "شمارش", numeric: true, render: (c) => `${formatQuantity(c.countedWeight)} گرم` },
                    { key: "system", label: "سیستم", numeric: true, render: (c) => `${formatQuantity(c.systemWeight)} گرم` },
                    {
                      key: "variance",
                      label: "مغایرت",
                      render: (c) => (
                        <SpecialStatusPill tone={Number(c.variance) === 0 ? "success" : "danger"}>
                          <bdi dir="ltr">{formatQuantity(c.variance)}</bdi> گرم
                        </SpecialStatusPill>
                      ),
                    },
                  ]}
                />
              )}
            </section>
          </div>
        )
      ) : null}

      {/* Item Detail Drawer with canonical drawer-tabs sibling */}
      <SpecialDrawer
        open={drawer.kind === "item_detail" && selectedItem !== null}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title={selectedItem?.name ?? "جزئیات قطعه"}
        subtitle={
          selectedItem
            ? `${selectedItem.sku ? `${selectedItem.sku} · ` : ""}${PURITY_LABELS[selectedItem.purity]}`
            : undefined
        }
        tabs={[
          { key: "info", label: "اطلاعات و بها" },
          { key: "stones", label: "سنگ‌ها و مخراج" },
          { key: "history", label: "تاریخچهٔ قطعه" },
        ]}
        activeTab={detailTab}
        onTabChange={setDetailTab}
        footer={
          selectedItem ? (
            <>
              <button
                type="button"
                className={styles.btn}
                onClick={() => setDrawer({ kind: "none" })}
              >
                بستن
              </button>
              {canEditProduct ? (
                <Link href={`/accounting/products/${encodeURIComponent(selectedItem.id)}`} className={styles.btn}>
                  جزئیات محصول
                </Link>
              ) : null}
              {selectedItem.status === "in_stock" ? (
                <Link href="/accounting/pos" className={cn(styles.btn, styles.btnPrimary)}>
                  فروش در فاکتور
                </Link>
              ) : null}
            </>
          ) : null
        }
      >
        {selectedItem && detailTab === "info" ? (
          <>
            <SpecialMetaGrid
              items={[
                {
                  label: "وضعیت",
                  value: (
                    <SpecialStatusPill tone={statusTone(selectedItem.status)}>
                      {WEIGHT_ITEM_STATUS_LABELS[selectedItem.status]}
                    </SpecialStatusPill>
                  ),
                },
                { label: "عیار", value: PURITY_LABELS[selectedItem.purity] },
                {
                  label: "وزن خالص / ناخالص",
                  value: `${formatQuantity(selectedItem.netWeight)} / ${formatQuantity(selectedItem.grossWeight)} گرم`,
                },
                {
                  label: "بهای هر گرم",
                  value: selectedItem.unitCostPerGram
                    ? formatPerGram(selectedItem.unitCostPerGram, money.unit)
                    : "تعیین نشده",
                },
                {
                  label: "بهای سنگ‌ها",
                  value: selectedItem.stoneCost > 0 ? money.format(selectedItem.stoneCost) : "—",
                },
                {
                  label: "امانت‌گذار",
                  value: selectedItem.consignorName ?? "مالکیت فروشگاه",
                },
              ]}
            />

            {selectedItem.status !== "sold" ? (
              <form onSubmit={submitEditItem} className={styles.formGrid}>
                <div className={cn(styles.sectionTitle, styles.formSpan2)}>ویرایش وزن و بهای تمام‌شده</div>
                <SpecialField label="وزن ناخالص (گرم)">
                  <PersianNumberInput
                    className={styles.input}
                    dir="ltr"
                    inputMode="decimal"
                    value={editGross}
                    onChange={(e) => setEditGross(e.target.value)}
                    required
                  />
                </SpecialField>
                <SpecialField label="وزن خالص (گرم)">
                  <PersianNumberInput
                    className={styles.input}
                    dir="ltr"
                    inputMode="decimal"
                    value={editNet}
                    onChange={(e) => setEditNet(e.target.value)}
                    required
                  />
                </SpecialField>
                <SpecialField label={`بهای هر گرم (${money.unitLabel})`} spanFull>
                  <PersianNumberInput
                    className={styles.input}
                    dir="ltr"
                    inputMode="decimal"
                    value={editCostPerGram}
                    onChange={(e) => setEditCostPerGram(e.target.value)}
                    placeholder="اختیاری"
                  />
                </SpecialField>
                <div className={styles.formSpan2}>
                  <button
                    type="submit"
                    className={cn(styles.btn, styles.btnPrimary)}
                    disabled={busy}
                  >
                    ذخیرهٔ تغییرات
                  </button>
                </div>
              </form>
            ) : null}

            {!selectedItem.consignorId && selectedItem.status !== "sold" ? (
              <form onSubmit={submitConsignItem} className={styles.formGrid}>
                <div className={cn(styles.sectionTitle, styles.formSpan2)}>تبدیل به کالای امانی</div>
                {(consignors ?? []).length === 0 ? (
                  <div className={styles.formSpan2}>
                    <SpecialInfoBanner>
                      ابتدا از تب «امانت‌گذاران» یک امانت‌گذار ثبت کنید.
                    </SpecialInfoBanner>
                  </div>
                ) : (
                  <>
                    <SpecialField label="انتخاب امانت‌گذار" spanFull>
                      <select
                        className={styles.input}
                        value={selectedConsignorId}
                        onChange={(e) => setSelectedConsignorId(e.target.value)}
                      >
                        {(consignors ?? []).map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </SpecialField>
                    <div className={styles.formSpan2}>
                      <button type="submit" className={styles.btn} disabled={busy}>
                        ثبت به‌عنوان امانی
                      </button>
                    </div>
                  </>
                )}
              </form>
            ) : null}
          </>
        ) : null}

        {selectedItem && detailTab === "stones" ? (
          <>
            {stonesLoading ? (
              <SpecialTableSkeleton rows={3} label="در حال بارگذاری سنگ‌های قطعه" />
            ) : (stones ?? []).length === 0 ? (
              <SpecialInfoBanner>سنگی برای این قطعه ثبت نشده است.</SpecialInfoBanner>
            ) : (
              <div className="space-y-2">
                {(stones ?? []).map((st) => (
                  <div key={st.id} className={styles.lineCard}>
                    <div className={styles.lineCardHead}>
                      <strong>{st.stoneType}</strong>
                      <span className={styles.num}>
                        {formatQuantity(st.carat)} قیراط · {money.format(st.cost)}
                      </span>
                      {selectedItem.status !== "sold" ? (
                        <button
                          type="button"
                          className={cn(styles.btn, styles.btnDanger, styles.btnSm)}
                          disabled={busy}
                          onClick={() => void removeStone(st.id)}
                        >
                          حذف
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {selectedItem.status !== "sold" ? (
              <form onSubmit={submitAddStone} className={styles.formGrid}>
                <div className={cn(styles.sectionTitle, styles.formSpan2)}>افزودن سنگ جدید</div>
                <SpecialField label="نوع سنگ">
                  <input
                    className={styles.input}
                    value={stoneType}
                    onChange={(e) => setStoneType(e.target.value)}
                    placeholder="مثلاً برلیان"
                    required
                  />
                </SpecialField>
                <SpecialField label="وزن (قیراط)">
                  <PersianNumberInput
                    className={styles.input}
                    dir="ltr"
                    inputMode="decimal"
                    value={stoneCarat}
                    onChange={(e) => setStoneCarat(e.target.value)}
                    required
                  />
                </SpecialField>
                <SpecialField label={`بها (${money.unitLabel})`} spanFull>
                  <PersianNumberInput
                    className={styles.input}
                    dir="ltr"
                    inputMode="numeric"
                    value={stoneCost}
                    onChange={(e) => setStoneCost(e.target.value)}
                    required
                  />
                </SpecialField>
                <div className={styles.formSpan2}>
                  <button
                    type="submit"
                    className={cn(styles.btn, styles.btnPrimary)}
                    disabled={busy}
                  >
                    افزودن سنگ
                  </button>
                </div>
              </form>
            ) : null}
          </>
        ) : null}

        {selectedItem && detailTab === "history" ? (
          <ItemAuditPanel itemId={selectedItem.id} />
        ) : null}
      </SpecialDrawer>

      {/* Add Item Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_item"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="افزودن کالای وزنی طلا"
        subtitle="ثبت قطعهٔ جدید با عیار، وزن خالص/ناخالص و بهای تمام‌شده هر گرم"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
              انصراف
            </button>
            <button
              type="submit"
              form="jewelry-add-item-form"
              className={cn(styles.btn, styles.btnPrimary)}
              disabled={busy}
            >
              افزودن کالا
            </button>
          </>
        }
      >
        <form id="jewelry-add-item-form" onSubmit={submitNewItem} className={styles.formGrid}>
          <SpecialField label="نام کالا" spanFull>
            <input
              className={styles.input}
              maxLength={200}
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
              placeholder="مثلاً دستبند طرح بافت"
              required
            />
          </SpecialField>
          <SpecialField label="کد کالا">
            <input
              className={cn(styles.input, styles.mono)}
              dir="ltr"
              value={itemSku}
              onChange={(e) => setItemSku(e.target.value)}
              placeholder="اختیاری"
            />
          </SpecialField>
          <SpecialField label="عیار">
            <select
              className={styles.input}
              value={itemPurity}
              onChange={(e) => setItemPurity(e.target.value as Purity)}
            >
              {(Object.keys(PURITY_LABELS) as Purity[]).map((p) => (
                <option key={p} value={p}>
                  {PURITY_LABELS[p]}
                </option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label="وزن ناخالص (گرم)">
            <PersianNumberInput
              className={styles.input}
              dir="ltr"
              inputMode="decimal"
              value={itemGross}
              onChange={(e) => setItemGross(e.target.value)}
              required
            />
          </SpecialField>
          <SpecialField label="وزن خالص (گرم)">
            <PersianNumberInput
              className={styles.input}
              dir="ltr"
              inputMode="decimal"
              value={itemNet}
              onChange={(e) => setItemNet(e.target.value)}
              required
            />
          </SpecialField>
          <SpecialField
            label={`بهای تمام‌شده هر گرم (${money.unitLabel})`}
            hint="اگر هنوز مشخص نیست، خالی بگذارید."
            spanFull
          >
            <PersianNumberInput
              className={styles.input}
              dir="ltr"
              inputMode="decimal"
              value={itemCostPerGram}
              onChange={(e) => setItemCostPerGram(e.target.value)}
              placeholder="اختیاری"
            />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Add Gold Rate Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_rate"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="ثبت نرخ امروز طلا"
        subtitle={`نرخ هر گرم طلا (${money.unitLabel}) برای هر عیار جداگانه ثبت می‌شود.`}
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
              انصراف
            </button>
            <button
              type="submit"
              form="jewelry-add-rate-form"
              className={cn(styles.btn, styles.btnPrimary)}
              disabled={busy}
            >
              ثبت نرخ
            </button>
          </>
        }
      >
        <form id="jewelry-add-rate-form" onSubmit={submitRate} className={styles.formGrid}>
          <SpecialField label="عیار" spanFull>
            <select
              className={styles.input}
              value={ratePurity}
              onChange={(e) => setRatePurity(e.target.value as Purity)}
            >
              {(Object.keys(PURITY_LABELS) as Purity[]).map((p) => (
                <option key={p} value={p}>
                  {PURITY_LABELS[p]}
                </option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label={`قیمت هر گرم (${money.unitLabel})`} spanFull>
            <PersianNumberInput
              className={styles.input}
              dir="ltr"
              inputMode="numeric"
              value={rateValue}
              onChange={(e) => setRateValue(e.target.value)}
              placeholder={toPersianDigits("مثلاً 4500000")}
              required
            />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Add Consignor Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_consignor"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="افزودن امانت‌گذار"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
              انصراف
            </button>
            <button
              type="submit"
              form="jewelry-add-consignor-form"
              className={cn(styles.btn, styles.btnPrimary)}
              disabled={busy}
            >
              افزودن
            </button>
          </>
        }
      >
        <form id="jewelry-add-consignor-form" onSubmit={submitConsignor} className={styles.formGrid}>
          <SpecialField label="نام" spanFull>
            <input
              className={styles.input}
              value={consignorName}
              onChange={(e) => setConsignorName(e.target.value)}
              required
            />
          </SpecialField>
          <SpecialField label="تلفن" spanFull>
            <input
              className={styles.input}
              dir="ltr"
              value={consignorPhone}
              onChange={(e) => setConsignorPhone(e.target.value)}
              placeholder="اختیاری"
            />
          </SpecialField>
          <SpecialField label="یادداشت" spanFull>
            <input
              className={styles.input}
              value={consignorNotes}
              onChange={(e) => setConsignorNotes(e.target.value)}
              placeholder="اختیاری"
            />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Record Weight Count Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_count"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="ثبت شمارش فیزیکی"
        subtitle="وزن اندازه‌گیری‌شده با ترازو را ثبت کنید؛ وزن سیستمی همان لحظه ذخیره می‌شود."
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
              انصراف
            </button>
            <button
              type="submit"
              form="jewelry-add-count-form"
              className={cn(styles.btn, styles.btnPrimary)}
              disabled={busy}
            >
              ثبت شمارش
            </button>
          </>
        }
      >
        <form id="jewelry-add-count-form" onSubmit={submitWeightCount} className={styles.formGrid}>
          <SpecialField label="عیار" spanFull>
            <select
              className={styles.input}
              value={countPurity}
              onChange={(e) => setCountPurity(e.target.value as Purity)}
            >
              {(Object.keys(PURITY_LABELS) as Purity[]).map((p) => (
                <option key={p} value={p}>
                  {PURITY_LABELS[p]}
                </option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label="وزن شمارش‌شده (گرم)" spanFull>
            <PersianNumberInput
              className={styles.input}
              dir="ltr"
              inputMode="decimal"
              value={countedWeight}
              onChange={(e) => setCountedWeight(e.target.value)}
              required
            />
          </SpecialField>
          <SpecialField label="توضیح" spanFull>
            <input
              className={styles.input}
              value={countNotes}
              onChange={(e) => setCountNotes(e.target.value)}
              placeholder="اختیاری"
            />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Consignor Payout Drawer */}
      <SpecialDrawer
        open={drawer.kind === "payout"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title={drawer.kind === "payout" ? `تسویه با ${drawer.summary.name}` : "تسویه"}
        subtitle={
          drawer.kind === "payout"
            ? `ماندهٔ فعلی: ${money.format(drawer.summary.balance)}`
            : undefined
        }
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
              انصراف
            </button>
            <button
              type="submit"
              form="jewelry-payout-form"
              className={cn(styles.btn, styles.btnPrimary)}
              disabled={busy}
            >
              ثبت تسویه
            </button>
          </>
        }
      >
        <form id="jewelry-payout-form" onSubmit={submitPayout} className={styles.formGrid}>
          <SpecialField label={`مبلغ (${money.unitLabel})`} spanFull>
            <PersianNumberInput
              className={styles.input}
              dir="ltr"
              inputMode="numeric"
              value={payoutAmount}
              onChange={(e) => setPayoutAmount(e.target.value)}
              required
            />
          </SpecialField>
          <SpecialField label="روش پرداخت" spanFull>
            <select
              className={styles.input}
              value={payoutMethod}
              onChange={(e) => setPayoutMethod(e.target.value as "cash" | "bank")}
            >
              <option value="bank">بانکی</option>
              <option value="cash">نقدی</option>
            </select>
          </SpecialField>
        </form>
      </SpecialDrawer>
    </div>
  );
}
