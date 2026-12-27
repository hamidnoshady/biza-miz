"use client";

/**
 * «ارز و تسعیر» — the multicurrency workspace (issue #863).
 *
 * One section, five tabs, because these five things are one job done in
 * sequence: configure the currencies and their rates, post a foreign
 * document, settle it later at a different rate, restate what is still open,
 * and read the results. Splitting them across five menu entries would hide
 * the sequence; one screen keeps it visible.
 *
 * The arithmetic on this screen is the SERVER's arithmetic: the document
 * preview and the settlement preview run through the same pure functions the
 * posting service uses (`@/lib/multicurrency`), so what the person confirms
 * is what the ledger books — the preview cannot drift from the posting
 * because they are the same code.
 */

import { LoadingSkeleton, StatusBadge, cardClass } from "@/app/dashboard/page-chrome";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { api, ErrorBox, inputClass, PrimaryButton, SecondaryButton } from "@/app/dashboard/ui";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Switch } from "@/components/ui/switch";
import { reviewedRevaluation } from "@/lib/multicurrency";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useMoney } from "@/components/money/money-context";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali, todayIsoDate } from "@/lib/jalali";
import { journalMemoForDisplay } from "@/lib/journal-memo";
import {
  buildMulticurrencyDocument,
  consumeOpenLots,
  convertToBaseMinor,
  minorToMajorText,
  type ForeignOpenLot,
  type MulticurrencyLineInput,
} from "@/lib/multicurrency";
import { errorMessage } from "./accounting-errors";
import type { AccountRow, Runner } from "./accounting-manager";

type TabKey = "settings" | "documents" | "settlement" | "revaluation" | "reports";

const TABS: { key: TabKey; label: string }[] = [
  { key: "settings", label: "ارزها و نرخ‌ها" },
  { key: "documents", label: "سند ارزی" },
  { key: "settlement", label: "تسویه ارزی" },
  { key: "revaluation", label: "تجدید ارزیابی" },
  { key: "reports", label: "گزارش‌های ارزی" },
];

interface CurrencyRecord {
  code: string;
  name: string;
  symbol: string | null;
  precision: number;
  isActive: boolean;
}

interface BusinessCurrencyConfig {
  baseCurrencyCode: string;
  baseCurrency: CurrencyRecord | null;
  transactionCurrencies: (CurrencyRecord & { allowed: boolean })[];
}

interface RateRecord {
  id: string;
  currencyCode: string;
  rate: string;
  effectiveFrom: string;
  source: string;
  voidedAt: string | null;
}

interface OpenLot {
  lineId: string;
  entryId: string;
  entryDate: string;
  foreignRemaining: string;
  baseRemaining: string;
}

interface RevaluationPreview {
  expiresAt: number;
  reviewVersion: string;
  currencyCode: string;
  asOf: string;
  rate: string;
  totalGain: string;
  totalLoss: string;
  lines: {
    accountId: string;
    foreignBalance: string;
    bookBaseBalance: string;
    newBaseValue: string;
    difference: string;
  }[];
}

const REPORT_KINDS: { key: string; label: string }[] = [
  { key: "trial_balance", label: "تراز آزمایشی ارزی" },
  { key: "statement", label: "صورتحساب حساب" },
  { key: "party_balances", label: "مانده اشخاص ارزی" },
  { key: "gain_loss", label: "سود و زیان تحقق‌یافته تسعیر" },
  { key: "exposure", label: "مواجهه ارزی" },
  { key: "foreign_banks", label: "بانک‌های ارزی" },
];

/** Foreign major-unit text (`120.50`, Persian digits tolerated) → minor text, or null. */
function majorToMinorText(input: string, precision: number): string | null {
  const trimmed = input.trim().replace(/,/g, "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  if (!new RegExp(`^(0|[1-9]\\d*)(\\.\\d{1,${Math.max(precision, 1)}})?$`).test(trimmed)) return null;
  const [whole, frac = ""] = trimmed.split(".");
  return (whole + frac.padEnd(precision, "0").slice(0, precision)) || "0";
}

/** One shared loader: the catalogue + this business's currency configuration. */
function useCurrencyCatalogue() {
  const [currencies, setCurrencies] = useState<CurrencyRecord[]>([]);
  const [config, setConfig] = useState<BusinessCurrencyConfig | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    api<{ currencies: CurrencyRecord[]; config: BusinessCurrencyConfig }>("/api/currencies")
      .then((res) => {
        if (!alive) return;
        if (!res.ok) {
          setFailed(true);
          return;
        }
        setCurrencies(res.data.currencies);
        setConfig(res.data.config);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);
  return { currencies, config, failed, setConfig };
}

/** The latest live rate for one currency, as state (null until loaded). */
function useLatestRate(currencyCode: string | null): { rate: string | null; loading: boolean } {
  const [rate, setRate] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setRate(null);
    if (!currencyCode) return;
    let alive = true;
    setLoading(true);
    api<{ rates: RateRecord[] }>(`/api/currencies/rates?currency=${currencyCode}&limit=5`)
      .then((res) => {
        if (!alive) return;
        const live = res.data.rates?.find((r) => !r.voidedAt);
        setRate(live ? live.rate : null);
      })
      .catch(() => alive && setRate(null))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [currencyCode]);
  return { rate, loading };
}

export function MulticurrencySection({
  accounts,
  busy,
  run,
}: {
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
}) {
  const [tab, setTab] = useState<TabKey>("settings");
  const [visited, setVisited] = useState<Set<string>>(new Set());
  useEffect(() => {
    const restore = () => {
      const key = new URLSearchParams(window.location.search).get("fx");
      const restored = TABS.find((item) => item.key === key)?.key ?? "settings";
      setVisited((previous) => new Set([...previous, restored]));
      setTab(restored);
    };
    restore();
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const panels = {
    settings: <SettingsTab busy={busy} run={run} />,
    documents: <DocumentsTab accounts={accounts} busy={busy} run={run} />,
    settlement: <SettlementTab accounts={accounts} busy={busy} run={run} />,
    revaluation: <RevaluationTab accounts={accounts} busy={busy} run={run} />,
    reports: <ReportsTab accounts={accounts} />,
  };
  return (
    <Tabs dir="rtl" value={tab} className="min-w-0 gap-4" onValueChange={(key) => {
      const url = new URL(window.location.href);
      url.searchParams.set("fx", key);
      window.history.pushState(null, "", url);
      setVisited((previous) => new Set([...previous, key]));
      setTab(key as TabKey);
    }}>
      <div className="overflow-x-auto p-1">
        <TabsList aria-label="بخش‌های ارز و تسعیر">
          {TABS.map(({ key, label }) => <TabsTrigger key={key} value={key}>{label}</TabsTrigger>)}
        </TabsList>
      </div>
      {TABS.map(({ key }) => (
        <TabsContent key={key} value={key} forceMount hidden={key !== tab} className="min-w-0">
          {key === tab || (visited.has(key) && (key === "documents" || key === "settlement")) ? panels[key] : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

/**
 * Reversal for an FX document/settlement this screen just produced: the API
 * endpoint exists (`POST /entries/[id]/reverse`) but no surface called it, so
 * a mistaken posting or settlement was only correctable from raw API calls.
 * Succeeding replaces the control with the reversal's own entry id.
 */
function ReverseEntryButton({
  entryId,
  busy,
  label,
  onReversed,
}: {
  entryId: string;
  busy: boolean;
  label: string;
  onReversed: (reversalEntryId: string) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const reverse = () => {
    setError(null);
    void (async () => {
      const res = await api<{ entryId: string; error?: string }>(`/api/ledger/multicurrency/entries/${entryId}/reverse`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (res.ok) onReversed(res.data.entryId);
      else setError(errorMessage((res.data as { error?: string }).error));
    })();
  };
  return (
    <span className="inline-flex flex-col gap-1">
      <SecondaryButton onClick={reverse} disabled={busy}>
        {label}
      </SecondaryButton>
      {error ? (
        <span role="alert" className="text-xs text-red-700 dark:text-red-300">
          {error}
        </span>
      ) : null}
    </span>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-200"
    >
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings & rates
// ---------------------------------------------------------------------------

function SettingsTab({ busy, run }: { busy: boolean; run: Runner }) {
  const { config, failed, setConfig } = useCurrencyCatalogue();
  const [ratesCurrency, setRatesCurrency] = useState("");
  const [rates, setRates] = useState<RateRecord[]>([]);
  const [newRate, setNewRate] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (config && !config.transactionCurrencies.some((c) => c.allowed && c.code === ratesCurrency)) {
      setRatesCurrency(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, ratesCurrency]);

  const rateSequence = useRef(0);
  const [ratesFailed, setRatesFailed] = useState(false);
  const [loadingRates, setLoadingRates] = useState(false);
  const loadRates = useCallback(async (code: string) => {
    const request = ++rateSequence.current;
    setRates([]);
    setRatesFailed(false);
    setLoadingRates(Boolean(code));
    if (!code) return;
    try {
      const res = await api<{ rates: RateRecord[] }>(`/api/currencies/rates?currency=${code}&limit=50`);
      if (request !== rateSequence.current) return;
      if (res.ok) setRates(res.data.rates);
      else setRatesFailed(true);
    } catch {
      if (request === rateSequence.current) setRatesFailed(true);
    } finally {
      if (request === rateSequence.current) setLoadingRates(false);
    }
  }, []);

  useEffect(() => {
    void loadRates(ratesCurrency);
  }, [ratesCurrency, loadRates]);

  if (failed) return <ErrorBox>تنظیمات ارز بارگیری نشد.</ErrorBox>;
  if (!config) return <LoadingSkeleton rows={4} />;

  const toggleCurrency = (code: string, allowed: boolean) => {
    const next = config.transactionCurrencies
      .filter((c) => (c.code === code ? allowed : c.allowed))
      .map((c) => c.code);
    setNotice(null);
    return run(async () => {
      const res = await api<BusinessCurrencyConfig & { error?: string }>("/api/currencies/settings", {
        method: "PUT",
        body: JSON.stringify({ baseCurrencyCode: config.baseCurrencyCode, transactionCurrencyCodes: next }),
      });
      if (res.ok) {
        setConfig(res.data);
        setNotice(allowed ? `${code} فعال شد.` : `${code} خاموش شد؛ سابقهٔ اسناد آن باقی می‌ماند.`);
      }
      return res;
    });
  };

  const recordRate = () => {
    if (!ratesCurrency || !newRate.trim()) return;
    setNotice(null);
    return run(async () => {
      const res = await api<{ rate: RateRecord; error?: string }>("/api/currencies/rates", {
        method: "POST",
        body: JSON.stringify({ currencyCode: ratesCurrency, rate: newRate.trim() }),
      });
      if (res.ok) {
        setNewRate("");
        setNotice("نرخ ثبت شد و از این لحظه برای اسناد جدید به کار می‌رود.");
        await loadRates(ratesCurrency);
      }
      return res;
    });
  };

  const voidRate = (id: string) => {
    setNotice(null);
    return run(async () => {
      const res = await api<{ rate: RateRecord; error?: string }>(`/api/currencies/rates/${id}/void`, {
        method: "POST",
        body: JSON.stringify({ reason: "ابطال دستی" }),
      });
      if (res.ok) {
        setNotice("نرخ باطل شد؛ اسناد ثبت‌شده با همان نرخ باقی می‌مانند.");
        await loadRates(ratesCurrency);
      }
      return res;
    });
  };

  return (
    <div className="space-y-4">
      {notice ? <Notice>{notice}</Notice> : null}

      <section className={cardClass}>
        <h3 className="mb-1 text-sm font-semibold">ارز پایه</h3>
        <p className="text-sm text-muted-foreground">
          همهٔ دفاتر به <strong>{config.baseCurrency?.name ?? config.baseCurrencyCode}</strong> («
          {config.baseCurrencyCode}») نگه‌داری می‌شوند. با سابقهٔ اسناد ارزی، تغییر ارز پایه قفل است و تاریخ
          بازنویسی نمی‌شود.
        </p>
      </section>

      <section className={cardClass}>
        <h3 className="mb-2 text-sm font-semibold">ارزهای معامله</h3>
        <ul className="divide-y divide-border">
          {config.transactionCurrencies.map((c) => (
            <li key={c.code} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm">
                <strong>{c.code}</strong> — {c.name}
                <span className="ms-2 text-xs text-muted-foreground">دقت: {toPersianDigits(c.precision)} رقم اعشار</span>
              </span>
              <label className="flex items-center gap-2 text-sm">
                <Switch
                  checked={c.allowed}
                  disabled={busy}
                  onCheckedChange={(checked) => void toggleCurrency(c.code, checked)}
                  aria-label={`فعال بودن ${c.code}`}
                />
                {c.allowed ? "فعال" : "خاموش"}
              </label>
            </li>
          ))}
        </ul>
      </section>

      <section className={cardClass}>
        <h3 className="mb-2 text-sm font-semibold">نرخ‌های تسعیر</h3>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="mb-1 block">ارز</span>
            <SearchableSelect ariaLabel="ارز نرخ" value={ratesCurrency} onChange={setRatesCurrency}
              options={config.transactionCurrencies.filter((c) => c.allowed).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block">نرخ جدید (ریال به ازای هر واحد ارز)</span>
            <input
              className={`${inputClass} w-40`}
              dir="ltr"
              inputMode="decimal"
              value={newRate}
              onChange={(e) => setNewRate(e.target.value)}
              placeholder="مثلاً 600000"
              aria-label="نرخ جدید"
            />
          </label>
          <PrimaryButton onClick={recordRate} disabled={busy || !newRate.trim()}>
            ثبت نرخ
          </PrimaryButton>
        </div>
        {ratesFailed ? <div role="alert">دریافت نرخ‌ها ناموفق بود. <SecondaryButton onClick={() => void loadRates(ratesCurrency)}>تلاش دوباره</SecondaryButton></div>
          : loadingRates ? <LoadingSkeleton rows={3} /> : <DataTable caption="نرخ‌های تسعیر ثبت‌شده">
          <DataTableHead>
            <Th>نرخ (ریال)</Th>
            <Th>از لحظه</Th>
            <Th>منبع</Th>
            <Th>وضعیت</Th>
            <Th>
              <span className="sr-only">کنش</span>
            </Th>
          </DataTableHead>
          <DataTableBody>
            {rates.map((r) => (
              <DataTableRow key={r.id}>
                <Td numeric>
                  <span dir="ltr">{toPersianDigits(r.rate)}</span>
                </Td>
                <Td>{formatJalali(r.effectiveFrom.slice(0, 10))}</Td>
                <Td>{r.source === "manual" ? "دستی" : r.source}</Td>
                <Td>
                  <StatusBadge tone={r.voidedAt ? "danger" : "positive"}>{r.voidedAt ? "باطل‌شده" : "معتبر"}</StatusBadge>
                </Td>
                <Td>
                  {!r.voidedAt ? (
                    <SecondaryButton onClick={() => void voidRate(r.id)} disabled={busy}>
                      ابطال
                    </SecondaryButton>
                  ) : null}
                </Td>
              </DataTableRow>
            ))}
            {rates.length === 0 ? (
              <DataTableRow>
                <Td>هنوز نرخی برای این ارز ثبت نشده است.</Td>
              </DataTableRow>
            ) : null}
          </DataTableBody>
        </DataTable>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Foreign documents
// ---------------------------------------------------------------------------

interface DocLineDraft {
  accountId: string;
  side: "debit" | "credit";
  amount: string;
}

const EMPTY_LINES: DocLineDraft[] = [
  { accountId: "", side: "debit", amount: "" },
  { accountId: "", side: "credit", amount: "" },
];

function DocumentsTab({
  accounts,
  busy,
  run,
}: {
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
}) {
  const money = useMoney();
  const { currencies, config } = useCurrencyCatalogue();
  const [currencyCode, setCurrencyCode] = useState("");
  const [entryDate, setEntryDate] = useState(todayIsoDate());
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState<DocLineDraft[]>(EMPTY_LINES);
  const [posted, setPosted] = useState<{ entryId: string; foreignTotal: string; baseTotal: string } | null>(null);
  // The invoice's party — the settlement screen resolves open items through
  // the party attribution on the A/R (or A/P) line, so a document posted
  // without one can never be settled. The field stamps every CONTROL line
  // (the 1200/2100 legs); revenue/expense legs stay unattributed.
  const [partyId, setPartyId] = useState("");

  useEffect(() => {
    if (!currencyCode && config) {
      setCurrencyCode(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, currencyCode]);

  const { rate, loading: rateLoading } = useLatestRate(currencyCode || null);
  const currency = currencies.find((c) => c.code === currencyCode);
  const precision = currency?.precision ?? 2;

  /** The live preview — the server's own builder over the typed lines. */
  const preview = useMemo(() => {
    if (!currency) return { state: "waiting" as const };
    if (!rate) return { state: rateLoading ? ("waiting" as const) : ("no_rate" as const) };
    const inputs: MulticurrencyLineInput[] = [];
    for (const line of lines) {
      if (!line.accountId && !line.amount) continue;
      const minor = majorToMinorText(line.amount, precision);
      if (minor === null) return { state: "amount" as const };
      if (!line.accountId) return { state: "account" as const };
      inputs.push({ accountId: line.accountId, side: line.side, foreignMinor: BigInt(minor) });
    }
    if (inputs.length === 0) return { state: "waiting" as const };
    const built = buildMulticurrencyDocument(inputs, rate, precision);
    if (!built.ok) return { state: "problem" as const, problem: built.problem };
    return { state: "ok" as const, value: built.value, rate };
  }, [lines, currency, rate, rateLoading, precision]);

  const post = () => {
    if (preview.state !== "ok" || busy) return;
    if (!window.confirm(`ثبت سند ${currencyCode} به مبلغ ${money.formatText(preview.value.baseTotal.toString(), { withUnit: true })} با نرخ ${preview.rate}؟`)) return;
    setPosted(null);
    return run(async () => {
      const res = await api<{ entryId: string; foreignTotal: string; baseTotal: string; error?: string }>(
        "/api/ledger/multicurrency/entries",
        {
          method: "POST",
          body: JSON.stringify({
            currencyCode,
            rateId: null,
            entryDate,
            memo,
            lines: postLines(),
          }),
        },
      );
      if (res.ok) {
        setPosted({ entryId: res.data.entryId, foreignTotal: res.data.foreignTotal, baseTotal: res.data.baseTotal });
        setLines(EMPTY_LINES);
        setMemo("");
        setPartyId("");
      }
      return res;
    });
  };

  const postable = accounts.filter((a) => a.is_postable !== false);
  // Control accounts are the ones whose balance IS somebody's open item.
  const CONTROL_CODES = new Set(["1200", "2100"]);
  const postLines = () =>
    lines
      .filter((l) => l.accountId && l.amount)
      .map((l) => ({
        accountId: l.accountId,
        side: l.side,
        foreignAmount: majorToMinorText(l.amount, precision),
        // `code` rides only for the attribution decision below.
        ...(CONTROL_CODES.has(accounts.find((a) => a.id === l.accountId)?.code ?? "") && partyId
          ? { partyId }
          : {}),
      }));

  return (
    <div className="space-y-4">
      {posted ? (
        <Notice>
          سند ثبت شد — ارزی {toPersianDigits(minorToMajorText(BigInt(posted.foreignTotal), precision))}{" "}
          {currencyCode}، معادل {money.formatText(posted.baseTotal, { withUnit: true })}.{" "}
          <ReverseEntryButton
            entryId={posted.entryId}
            busy={busy}
            label="برگشت سند"
            onReversed={(reversalId) =>
              setPosted({
                entryId: reversalId,
                foreignTotal: posted.foreignTotal,
                baseTotal: posted.baseTotal,
              })
            }
          />
        </Notice>
      ) : null}

      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap gap-3">
          <label className="text-sm">
            <span className="mb-1 block">ارز سند</span>
            <SearchableSelect ariaLabel="ارز سند" value={currencyCode} onChange={setCurrencyCode}
              options={currencies.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} />
          </label>
          <label className="text-sm">
            <span className="mb-1 block">تاریخ سند</span>
            <JalaliDatePicker value={entryDate} onChange={setEntryDate} />
          </label>
          <div className="text-sm">
            <span className="mb-1 block">طرف حساب (اختیاری — برای اقلام باز)</span>
            <PartyPicker onPick={setPartyId} direction="receivable" />
          </div>
          <label className="grow text-sm">
            <span className="mb-1 block">شرح</span>
            <input
              className={inputClass}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder="مثلاً: فروش ارزی به شرکت آلفا"
            />
          </label>
        </div>

        <table className="w-full text-sm">
          <caption className="sr-only">سطرهای سند ارزی</caption>
          <thead>
            <tr className="text-xs text-muted-foreground">
              <th scope="col" className="p-1 text-start">حساب</th>
              <th scope="col" className="p-1 text-start">بدهکار / بستانکار</th>
              <th scope="col" className="p-1 text-start">مبلغ ({currencyCode || "ارز"})</th>
              <th scope="col">
                <span className="sr-only">حذف</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line, i) => (
              <tr key={i}>
                <td className="p-1">
                  <SearchableSelect
                    value={line.accountId}
                    onChange={(v) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, accountId: v } : l)))}
                    options={postable.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
                    placeholder="انتخاب حساب"
                    ariaLabel={`حساب سطر ${toPersianDigits(i + 1)}`}
                  />
                </td>
                <td className="p-1">
                  <select
                    className={inputClass}
                    value={line.side}
                    onChange={(e) =>
                      setLines((ls) =>
                        ls.map((l, j) => (j === i ? { ...l, side: e.target.value as "debit" | "credit" } : l)),
                      )
                    }
                    aria-label={`سمت سطر ${toPersianDigits(i + 1)}`}
                  >
                    <option value="debit">بدهکار</option>
                    <option value="credit">بستانکار</option>
                  </select>
                </td>
                <td className="p-1">
                  <input
                    className={`${inputClass} w-36`}
                    dir="ltr"
                    inputMode="decimal"
                    value={line.amount}
                    onChange={(e) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, amount: e.target.value } : l)))}
                    aria-label={`مبلغ سطر ${toPersianDigits(i + 1)}`}
                  />
                </td>
                <td className="p-1">
                  {lines.length > 2 ? (
                    <button
                      type="button"
                      className="text-red-600 dark:text-red-400"
                      onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                      aria-label={`حذف سطر ${toPersianDigits(i + 1)}`}
                    >
                      حذف
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          type="button"
          className="mt-2 text-sm text-primary underline"
          onClick={() => setLines((ls) => [...ls, { accountId: "", side: "credit", amount: "" }])}
        >
          افزودن سطر
        </button>

        <div className="mt-3 rounded-lg bg-muted p-3 text-sm" aria-live="polite">
          {preview.state === "waiting" ? (
            <span className="text-muted-foreground">ارز، نرخ و سطرها را کامل کنید تا پیش‌نمایش محاسبه شود.</span>
          ) : preview.state === "no_rate" ? (
            <span className="text-amber-700 dark:text-amber-300">
              برای این ارز نرخ فعالی ثبت نشده است — نخست در «ارزها و نرخ‌ها» نرخ ثبت کنید.
            </span>
          ) : preview.state === "amount" ? (
            <span className="text-amber-700 dark:text-amber-300">مبلغ سطرها معتبر نیست.</span>
          ) : preview.state === "account" ? (
            <span className="text-amber-700 dark:text-amber-300">حساب سطرها را انتخاب کنید.</span>
          ) : preview.state === "ok" && preview.value ? (
            <span>
              جمع ارزی {toPersianDigits(minorToMajorText(preview.value.foreignTotal, precision))} {currencyCode} ·
              معادل {money.formatText(preview.value.baseTotal.toString(), { withUnit: true })} · نرخ{" "}
              <span dir="ltr">{toPersianDigits(preview.rate)}</span>
              {preview.value.roundingDelta !== 0n
                ? ` · اختلاف گرد کردن ${money.formatText(preview.value.roundingDelta.toString())}`
                : ""}
            </span>
          ) : null}
        </div>

        <div className="mt-3">
          <PrimaryButton onClick={post} disabled={busy || preview.state !== "ok"}>
            ثبت سند ارزی
          </PrimaryButton>
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

function SettlementTab({
  accounts,
  busy,
  run,
}: {
  accounts: AccountRow[];
  busy: boolean;
  run: Runner;
}) {
  const money = useMoney();
  const { currencies, config } = useCurrencyCatalogue();
  const [direction, setDirection] = useState<"receivable" | "payable">("receivable");
  const [partyId, setPartyId] = useState("");
  const [currencyCode, setCurrencyCode] = useState("");
  const [lots, setLots] = useState<OpenLot[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [amount, setAmount] = useState("");
  const [bankAccountId, setBankAccountId] = useState("");
  const [memo, setMemo] = useState("");
  const [done, setDone] = useState<{ entryId: string; difference: string } | null>(null);
  const lotsSequence = useRef(0);
  const [lotsError, setLotsError] = useState(false);
  const [loadedFor, setLoadedFor] = useState("");
  const selection = `${direction}:${currencyCode}:${partyId}`;
  const [loadingLots, setLoadingLots] = useState(false);

  useEffect(() => {
    if (!currencyCode && config) {
      setCurrencyCode(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, currencyCode]);

  const { rate, loading: rateLoading } = useLatestRate(currencyCode || null);
  const precision = currencies.find((c) => c.code === currencyCode)?.precision ?? 2;
  const postable = accounts.filter((a) => a.is_postable !== false);

  const loadLots = useCallback(async () => {
    const request = ++lotsSequence.current;
    setLotsError(false);
    setLoadedFor("");
    setSelected(new Set());
    setLots([]);
    if (!partyId || !currencyCode) {
      setLoadingLots(false);
      setLots([]);
      return;
    }
    setLoadingLots(true);
    try {
      const res = await api<{ lots: OpenLot[] }>(
        `/api/ledger/multicurrency/settlements/lots?direction=${direction}&currency=${currencyCode}&partyId=${partyId}`,
      );
      if (request !== lotsSequence.current) return;
      if (!res.ok) { setLotsError(true); return; }
      setLots(res.data.lots);
      setLoadedFor(selection);
    } catch {
      if (request === lotsSequence.current) setLotsError(true);
    } finally {
      if (request === lotsSequence.current) setLoadingLots(false);
    }
  }, [direction, currencyCode, partyId, selection]);

  useEffect(() => {
    loadLots();
  }, [loadLots]);

  /** The exact settlement preview — the server's own lot consumer. */
  const preview = useMemo(() => {
    if (!rate) return { state: rateLoading ? ("waiting" as const) : ("no_rate" as const) };
    if (lots.length === 0) return { state: "waiting" as const };
    const chosen =
      amount.trim() !== ""
        ? majorToMinorText(amount, precision)
        : [...selected].reduce(
            (sum, id) => sum + BigInt(lots.find((l) => l.lineId === id)?.foreignRemaining ?? "0"),
            0n,
          );
    if (chosen === null) return { state: "amount" as const };
    const chosenMinor = typeof chosen === "string" ? BigInt(chosen) : chosen;
    const lotInputs: ForeignOpenLot[] = lots
      .filter((l) => selected.size === 0 || selected.has(l.lineId))
      .map((l) => ({
        lineId: l.lineId,
        entryId: l.entryId,
        entryDate: l.entryDate,
        foreignRemaining: BigInt(l.foreignRemaining),
        baseRemaining: BigInt(l.baseRemaining),
      }));
    const consumed = consumeOpenLots(lotInputs, chosenMinor);
    if (!consumed.ok) return { state: "problem" as const, problem: consumed.problem };
    const foreignApplied = consumed.value.reduce((s, a) => s + a.foreignApplied, 0n);
    const booked = consumed.value.reduce((s, a) => s + a.baseApplied, 0n);
    const settled = convertToBaseMinor(foreignApplied, rate, precision);
    // The obligation view — the same sign the server books.
    const difference = direction === "receivable" ? settled - booked : booked - settled;
    return {
      state: "ok" as const,
      foreignApplied: foreignApplied.toString(),
      booked: booked.toString(),
      settled: settled.toString(),
      difference: difference.toString(),
    };
  }, [amount, selected, lots, rate, rateLoading, precision, direction]);

  const submit = () => {
    if (preview.state !== "ok" || !bankAccountId || loadedFor !== selection || loadingLots || rateLoading || busy) return;
    if (!window.confirm(`ثبت تسویه ${currencyCode} برای ${toPersianDigits(selected.size)} قلم با نرخ ${rate}؟`)) return;
    setDone(null);
    return run(async () => {
      /* Two submission modes, matching the API's XOR: an explicit amount goes
         as `autoAmount` (FIFO across the selection); an empty amount settles
         each selected lot IN FULL, which the wire expresses as per-lot
         `items` — sending both empty used to be a guaranteed 400, so the
         «empty = whole selection» mode advertised by the field could never
         actually submit. */
      const settleItems =
        amount.trim() !== ""
          ? []
          : [...selected].map((lineId) => {
              const lot = lots.find((l) => l.lineId === lineId);
              return { entryId: lot?.entryId ?? lineId, amount: lot?.foreignRemaining ?? "0" };
            });
      const res = await api<{ entryId: string; realizedDifference: string; error?: string }>(
        "/api/ledger/multicurrency/settlements", {
        method: "POST",
        body: JSON.stringify({
          direction,
          partyId,
          currencyCode,
          rateId: null,
          settlementAccountId: bankAccountId,
          autoAmount: amount.trim() !== "" ? majorToMinorText(amount, precision) : null,
          items: settleItems,
          entryDate: null,
          memo,
        }),
      });
      if (res.ok) {
        setDone({ entryId: res.data.entryId, difference: res.data.realizedDifference });
        setAmount("");
        setMemo("");
        await loadLots();
      }
      return res;
    });
  };

  return (
    <div className="space-y-4">
      {done ? (
        <Notice>
          تسویه ثبت شد —{" "}
          {done.difference.startsWith("-")
            ? `زیان تسعیر ${money.formatText(done.difference.slice(1), { withUnit: true })}`
            : done.difference !== "0"
              ? `سود تسعیر ${money.formatText(done.difference, { withUnit: true })}`
              : "بدون اثر تسعیر"}
          .{" "}
          <ReverseEntryButton
            entryId={done.entryId}
            busy={busy}
            label="برگشت تسویه"
            onReversed={(reversalId) => {
              setDone({ entryId: reversalId, difference: "0" });
              // The reversal re-opens the settled lot server-side; reload so
              // the open-items table shows it instead of the stale settled view.
              void loadLots();
            }}
          />
        </Notice>
      ) : null}

      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block">جهت</span>
            <select
              className={inputClass}
              value={direction}
              onChange={(e) => { setPartyId(""); setDirection(e.target.value as "receivable" | "payable"); }}
            >
              <option value="receivable">دریافت از مشتری</option>
              <option value="payable">پرداخت به تأمین‌کننده</option>
            </select>
          </label>
          <label className="text-sm">
            <span className="mb-1 block">ارز</span>
            <SearchableSelect ariaLabel="ارز تسویه" value={currencyCode} onChange={setCurrencyCode}
              options={currencies.map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))} />
          </label>
          <div className="text-sm">
            <span className="mb-1 block">طرف حساب</span>
            <PartyPicker key={direction} onPick={setPartyId} direction={direction} />
          </div>
          <div className="text-sm">
            <span className="mb-1 block">حساب تسویه (بانک / صندوق)</span>
            <SearchableSelect
              value={bankAccountId}
              onChange={setBankAccountId}
              options={postable.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
              placeholder="انتخاب حساب"
              ariaLabel="حساب تسویه"
            />
          </div>
        </div>

        {partyId && currencyCode ? (
          lotsError ? (
            <div className="space-y-2">
              <ErrorBox>دریافت اقلام باز ناموفق بود.</ErrorBox>
              <SecondaryButton onClick={() => void loadLots()}>تلاش دوباره</SecondaryButton>
            </div>
          ) : loadingLots || loadedFor !== selection ? (
            <LoadingSkeleton rows={2} />
          ) : lots.length === 0 ? (
            <p className="text-sm text-muted-foreground">قلم باز ارزی برای این طرف حساب در این ارز وجود ندارد.</p>
          ) : (
            <>
              <DataTable caption="اقلام باز ارزی">
                <DataTableHead>
                  <Th>انتخاب</Th>
                  <Th>سند</Th>
                  <Th>تاریخ</Th>
                  <Th>باقیمانده ارزی</Th>
                  <Th>مانده به نرخ ثبت</Th>
                </DataTableHead>
                <DataTableBody>
                  {lots.map((l) => (
                    <DataTableRow key={l.lineId}>
                      <Td>
                        <input
                          type="checkbox"
                          checked={selected.has(l.lineId)}
                          onChange={(e) =>
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) next.add(l.lineId);
                              else next.delete(l.lineId);
                              return next;
                            })
                          }
                          aria-label={`انتخاب سند ${l.entryId.slice(0, 8)}`}
                        />
                      </Td>
                      <Td nowrap>
                        <span dir="ltr">{l.entryId.slice(0, 8)}</span>
                      </Td>
                      <Td>{formatJalali(l.entryDate)}</Td>
                      <Td numeric>
                        <span dir="ltr">{toPersianDigits(minorToMajorText(BigInt(l.foreignRemaining), precision))}</span>
                      </Td>
                      <Td numeric>{money.formatText(l.baseRemaining)}</Td>
                    </DataTableRow>
                  ))}
                </DataTableBody>
              </DataTable>
              <label className="mt-2 block text-sm">
                <span className="mb-1 block">مبلغ تسویه (خالی = کل انتخاب‌شده‌ها)</span>
                <input
                  className={`${inputClass} w-40`}
                  dir="ltr"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-label="مبلغ تسویه"
                />
              </label>
              <label className="mt-2 block text-sm">
                <span className="mb-1 block">شرح</span>
                <input
                  className={inputClass}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  aria-label="شرح تسویه"
                />
              </label>
              <div className="mt-3 rounded-lg bg-muted p-3 text-sm" aria-live="polite">
                {preview.state === "waiting" ? (
                  <span className="text-muted-foreground">انتخاب یا مبلغ را مشخص کنید.</span>
                ) : preview.state === "no_rate" ? (
                  <span className="text-amber-700 dark:text-amber-300">برای این ارز نرخ فعالی ثبت نشده است.</span>
                ) : preview.state === "amount" ? (
                  <span className="text-amber-700 dark:text-amber-300">مبلغ معتبر نیست.</span>
                ) : preview.state === "ok" && preview.foreignApplied ? (
                  <span>
                    تسویهٔ ارزی {toPersianDigits(minorToMajorText(BigInt(preview.foreignApplied), precision))}{" "}
                    {currencyCode} · به نرخ ثبت: {money.formatText(preview.booked)} · به نرخ امروز:{" "}
                    {money.formatText(preview.settled)} ·{" "}
                    {preview.difference.startsWith("-")
                      ? `زیان ${money.formatText(preview.difference.slice(1))}`
                      : preview.difference !== "0"
                        ? `سود ${money.formatText(preview.difference)}`
                        : "بدون اثر"}
                  </span>
                ) : null}
              </div>
              <div className="mt-3">
                <PrimaryButton onClick={submit} disabled={busy || preview.state !== "ok" || !bankAccountId}>
                  ثبت تسویه
                </PrimaryButton>
              </div>
            </>
          )
        ) : (
          <p className="text-sm text-muted-foreground">طرف حساب و ارز را انتخاب کنید تا اقلام باز بیاید.</p>
        )}
      </section>
    </div>
  );
}

function PartyPicker({
  onPick,
  direction,
}: {
  onPick: (id: string) => void;
  direction: "receivable" | "payable";
}) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      let alive = true;
      setLoading(true);
      api<{ parties?: { id: string; name: string }[]; items?: { id: string; name: string }[] }>(
        `/api/parties?q=${encodeURIComponent(query)}`,
      )
        .then((res) => {
          if (!alive) return;
          const rows = res.data.parties ?? res.data.items ?? [];
          setOptions(rows.map((p) => ({ value: p.id, label: p.name })));
        })
        .catch(() => alive && setOptions([]))
        .finally(() => alive && setLoading(false));
      return () => {
        alive = false;
      };
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  // The direction only names the screen the picker sits on; the server
  // resolves the party's open lots per direction.
  void direction;
  return (
    <SearchableSelect
      value={value}
      onChange={(v) => {
        setValue(v);
        onPick(v);
      }}
      onQueryChange={setQuery}
      options={options}
      loading={loading}
      placeholder="انتخاب طرف حساب"
      searchPlaceholder="نام طرف حساب…"
      emptyText="یافت نشد"
      ariaLabel="طرف حساب تسویه"
    />
  );
}

// ---------------------------------------------------------------------------
// Revaluation
// ---------------------------------------------------------------------------

function RevaluationTab({ accounts, busy, run }: { accounts: AccountRow[]; busy: boolean; run: Runner }) {
  const money = useMoney();
  const { config, failed } = useCurrencyCatalogue();
  const [currencyCode, setCurrencyCode] = useState("");
  const [asOf, setAsOf] = useState(todayIsoDate());
  const [preview, setPreview] = useState<(RevaluationPreview & { idempotencyKey: string }) | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (!currencyCode && config) {
      setCurrencyCode(config.transactionCurrencies.find((c) => c.allowed)?.code ?? "");
    }
  }, [config, currencyCode]);

  const sequence = useRef(0);
  const posting = useRef(false);
  const invalidate = () => {
    sequence.current++;
    setPreview(null);
    setError(null);
    setDone(null);
    setLoading(false);
  };
  useEffect(() => {
    if (!preview) return;
    const timeout = window.setTimeout(() => {
      setPreview(null);
      setError("مهلت بررسی پایان یافت. دوباره پیش‌نمایش بگیرید.");
    }, Math.max(0, preview.expiresAt - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [preview]);

  const loadPreview = useCallback(async () => {
    if (!currencyCode || !asOf || busy || posting.current) return;
    const request = ++sequence.current;
    setDone(null);
    setLoading(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api<RevaluationPreview & { error?: string }>(
        `/api/ledger/multicurrency/revaluations/preview?currency=${currencyCode}&asOf=${asOf}`,
      );
      if (request !== sequence.current) return;
      if (res.ok && res.data.currencyCode === currencyCode && res.data.asOf === asOf && res.data.reviewVersion && res.data.expiresAt > Date.now()) {
        setPreview({ ...res.data, idempotencyKey: crypto.randomUUID() });
      } else setError(res.ok ? "پیش‌نمایش با انتخاب فعلی سازگار نیست." : errorMessage(res.data.error));
    } catch {
      if (request === sequence.current) setError(errorMessage("network_error"));
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [currencyCode, asOf, busy]);

  const confirm = () => {
    if (!preview || busy || posting.current || loading) return;
    const request = reviewedRevaluation(preview, currencyCode, asOf, Date.now());
    if (!request) { invalidate(); return; }
    if (!window.confirm(`ثبت سند ${preview.currencyCode} تا ${formatJalali(preview.asOf)} با نرخ ${preview.rate}؟`)) return;
    if (Date.now() >= preview.expiresAt) { invalidate(); return; }
    posting.current = true;
    setDone(null);
    return run(async () => {
      const res = await api<{ entryId: string | null; totalGain: string; totalLoss: string; error?: string }>(
        "/api/ledger/multicurrency/revaluations",
        {
          method: "POST",
          body: JSON.stringify(request),
        },
      );
      if (res.data?.error === "stale_revaluation_preview") {
        setPreview(null);
        setError("نرخ یا مانده‌ها تغییر کرده‌اند. دوباره پیش‌نمایش بگیرید.");
      }
      if (res.ok) {
        setError(null);
        setDone(
          res.data.entryId
            ? `تجدید ارزیابی ثبت شد — سود ${money.formatText(res.data.totalGain, { withUnit: true })}، زیان ${money.formatText(res.data.totalLoss, { withUnit: true })}.`
            : "در این تاریخ چیزی برای بازارزش‌گذاری نبود؛ سندی ثبت نشد.",
        );
        setPreview(null);
      }
      return res;
    }).finally(() => { posting.current = false; });
  };

  if (failed) return <ErrorBox>دریافت فهرست ارزها ناموفق بود.</ErrorBox>;
  if (!config) return <LoadingSkeleton rows={3} />;
  if (!config.transactionCurrencies.some((c) => c.allowed)) return <Notice>ابتدا یک ارز معامله را فعال کنید.</Notice>;

  return (
    <div className="space-y-4">
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      {done ? <Notice>{done}</Notice> : null}
      <section className={cardClass}>
        <p className="mb-3 text-sm text-muted-foreground">
          ماندهٔ حساب‌های ارزی تا پایان تاریخ انتخاب‌شده به نرخ همان روز بازارزش‌گذاری می‌شود؛ تفاوت از طریق سود
          (۴۹۳۵) و زیان (۵۸۷۵) تسعیر تحقق‌نیافته ثبت می‌گردد. اسناد قبلی هرگز بازنویسی نمی‌شوند.
        </p>
        <fieldset disabled={busy} className="flex flex-wrap items-end gap-3">
          <div className="text-sm">
            <span className="mb-1 block">ارز</span>
            <SearchableSelect ariaLabel="ارز تجدید ارزیابی" value={currencyCode}
              options={(config?.transactionCurrencies ?? []).filter((c) => c.allowed).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }))}
              onChange={(code) => { invalidate(); setCurrencyCode(code); }} />
          </div>
          <label className="text-sm">
            <span className="mb-1 block">تا تاریخ</span>
            <JalaliDatePicker value={asOf} onChange={(date) => { invalidate(); setAsOf(date); }} />
          </label>
          <SecondaryButton onClick={() => void loadPreview()} disabled={busy || loading || !currencyCode || !asOf}>
            پیش‌نمایش
          </SecondaryButton>
        </fieldset>

        {loading ? <LoadingSkeleton rows={3} /> : null}
        {preview ? (
          preview.lines.length === 0 ? (
            <p className="mt-3 text-sm text-muted-foreground">در این تاریخ چیزی برای بازارزش‌گذاری نیست.</p>
          ) : (
            <>
              <div className="my-3 grid gap-3 rounded-lg bg-muted p-3 text-sm sm:grid-cols-3">
                <span>نرخ {preview.currencyCode} · <bdi>{toPersianDigits(preview.rate)}</bdi></span>
                <span>جمع سود: {money.formatText(preview.totalGain, { withUnit: true })}</span>
                <span>جمع زیان: {money.formatText(preview.totalLoss, { withUnit: true })}</span>
              </div>
              <DataTable caption="پیش‌نمایش تجدید ارزیابی">
                <DataTableHead>
                  <Th>حساب</Th>
                  <Th>مانده ارزی</Th>
                  <Th>ارزش دفتری</Th>
                  <Th>ارزش جدید</Th>
                  <Th>اثر</Th>
                </DataTableHead>
                <DataTableBody>
                  {preview.lines.map((l) => (
                    <DataTableRow key={l.accountId}>
                      <Td nowrap>
                        {accounts.find((a) => a.id === l.accountId)?.code} · {accounts.find((a) => a.id === l.accountId)?.name ?? l.accountId}
                      </Td>
                      <Td numeric>
                        <span dir="ltr">{toPersianDigits(minorToMajorText(BigInt(l.foreignBalance), config?.transactionCurrencies.find((c) => c.code === preview.currencyCode)?.precision ?? 2))}</span>
                      </Td>
                      <Td numeric>{money.formatText(l.bookBaseBalance)}</Td>
                      <Td numeric>{money.formatText(l.newBaseValue)}</Td>
                      <Td numeric>
                        {l.difference.startsWith("-") ? (
                          <span className="text-red-700 dark:text-red-300">
                            زیان {money.formatText(l.difference.slice(1))}
                          </span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-300">
                            سود {money.formatText(l.difference)}
                          </span>
                        )}
                      </Td>
                    </DataTableRow>
                  ))}
                </DataTableBody>
              </DataTable>
              <div className="mt-3">
                <PrimaryButton onClick={confirm} disabled={busy || loading || preview.currencyCode !== currencyCode || preview.asOf !== asOf}>
                  ثبت تجدید ارزیابی
                </PrimaryButton>
              </div>
            </>
          )
        ) : null}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

function ReportsTab({ accounts }: { accounts: AccountRow[] }) {
  const money = useMoney();
  const [kind, setKind] = useState("trial_balance");
  const [accountId, setAccountId] = useState("");
  const [rows, setRows] = useState<Record<string, unknown>[]>([]);
  const [columns, setColumns] = useState<{ key: string; label: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const reportSequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++reportSequence.current;
    setError(null);
    setLoading(false);
    setRows([]);
    if (kind === "statement" && !accountId) {
      setRows([]);
      setColumns([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ kind });
      if (kind === "statement" && accountId) params.set("accountId", accountId);
      const res = await api<Record<string, unknown> & { error?: string }>(`/api/ledger/multicurrency/reports?${params}`);
      if (request !== reportSequence.current) return;
      if (!res.ok) {
        setError(errorMessage((res.data as { error?: string }).error));
        setRows([]);
        setColumns([]);
        return;
      }
      const shaped = shapeReport(kind, res.data);
      setColumns(shaped.columns);
      setRows(shaped.rows);
    } catch {
      if (request !== reportSequence.current) return;
      setError(errorMessage("network_error"));
      setRows([]);
    } finally {
      if (request === reportSequence.current) setLoading(false);
    }
  }, [kind, accountId]);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = () => {
    const header = columns.map((c) => c.label).join(",");
    const body = rows
      .map((r) => columns.map((c) => `"${String(r[c.key] ?? "").replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([`\uFEFF${header}\n${body}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `multicurrency-${kind}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {error ? <ErrorBox>{error}</ErrorBox> : null}
      <section className={cardClass}>
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="mb-1 block">گزارش</span>
            <SearchableSelect ariaLabel="گزارش ارزی" value={kind} onChange={setKind}
              options={REPORT_KINDS.map((k) => ({ value: k.key, label: k.label }))} />
          </label>
          {kind === "statement" ? (
            <div className="text-sm">
              <span className="mb-1 block">حساب</span>
              <SearchableSelect
                value={accountId}
                onChange={setAccountId}
                options={accounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }))}
                placeholder="انتخاب حساب"
                ariaLabel="حساب صورت‌حساب"
              />
            </div>
          ) : null}
          <SecondaryButton onClick={exportCsv} disabled={loading || rows.length === 0}>
            دریافت CSV
          </SecondaryButton>
        </div>
        {loading ? (
          <LoadingSkeleton rows={4} />
        ) : columns.length > 0 ? (
          <div className="overflow-x-auto">
            <DataTable caption="گزارش ارزی">
              <DataTableHead>
                {columns.map((c) => (
                  <Th key={c.key}>{c.label}</Th>
                ))}
              </DataTableHead>
              <DataTableBody>
                {rows.map((r, i) => (
                  <DataTableRow key={i}>
                    {columns.map((c) => (
                      <Td key={c.key} numeric={isMoneyKey(c.key)}>
                        {formatCell(r[c.key], c.key, money)}
                      </Td>
                    ))}
                  </DataTableRow>
                ))}
                {rows.length === 0 ? (
                  <DataTableRow>
                    <Td>داده‌ای برای این گزارش نیست.</Td>
                  </DataTableRow>
                ) : null}
              </DataTableBody>
            </DataTable>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            {kind === "statement" ? "برای صورت‌حساب، نخست حساب را انتخاب کنید." : "گزارش را انتخاب کنید."}
          </p>
        )}
      </section>
    </div>
  );
}

function isMoneyKey(key: string): boolean {
  return /base|difference|gain|loss|debit|credit|open|booked|restated|net|applied|settle|foreign/i.test(key);
}

/** Report JSON → {columns, rows} per kind. The response shapes are the service's own. */
function shapeReport(
  kind: string,
  res: Record<string, unknown>,
): { columns: { key: string; label: string }[]; rows: Record<string, unknown>[] } {
  if (kind === "trial_balance") {
    const report = res as { rows?: Record<string, unknown>[] };
    return {
      columns: [
        { key: "code", label: "کد" },
        { key: "name", label: "حساب" },
        { key: "currencyCode", label: "ارز" },
        { key: "foreignDebit", label: "بدهکار ارزی" },
        { key: "foreignCredit", label: "بستانکار ارزی" },
        { key: "baseDebit", label: "بدهکار (پایه)" },
        { key: "baseCredit", label: "بستانکار (پایه)" },
      ],
      rows: report.rows ?? [],
    };
  }
  if (kind === "statement") {
    const report = res as { lines?: Record<string, unknown>[] };
    return {
      columns: [
        { key: "entryDate", label: "تاریخ" },
        { key: "memo", label: "شرح" },
        { key: "foreignAmount", label: "ارزی" },
        { key: "exchangeRate", label: "نرخ" },
        { key: "baseAmount", label: "پایه" },
        { key: "baseRunning", label: "مانده (پایه)" },
      ],
      // Issue #1060: the statement covers every line of the account, FX or
      // not, so its شرح gets the same display rule as the journal's — the
      // report rows already carry each entry's sourceType.
      rows: (report.lines ?? []).map((line) => ({
        ...line,
        memo: journalMemoForDisplay(
          typeof line.memo === "string" ? line.memo : null,
          typeof line.sourceType === "string" ? line.sourceType : null,
        ) ?? "",
      })),
    };
  }
  if (kind === "party_balances") {
    const report = res as { balances?: Record<string, unknown>[] };
    return {
      columns: [
        { key: "partyName", label: "طرف حساب" },
        { key: "direction", label: "نوع" },
        { key: "currencyCode", label: "ارز" },
        { key: "foreignOpen", label: "مانده ارزی" },
        { key: "baseBooked", label: "مانده دفتری" },
        { key: "baseRestated", label: "مانده به نرخ روز" },
      ],
      rows: report.balances ?? [],
    };
  }
  if (kind === "gain_loss") {
    const report = res as { realized?: Record<string, unknown>[] };
    return {
      columns: [
        { key: "entryDate", label: "تاریخ" },
        { key: "direction", label: "نوع" },
        { key: "currencyCode", label: "ارز" },
        { key: "foreignApplied", label: "ارز تسویه‌شده" },
        { key: "baseAtBooking", label: "به نرخ ثبت" },
        { key: "baseAtSettlement", label: "به نرخ تسویه" },
        { key: "difference", label: "سود / (زیان)" },
      ],
      rows: report.realized ?? [],
    };
  }
  if (kind === "exposure") {
    const report = res as { currencies?: Record<string, unknown>[] };
    return {
      columns: [
        { key: "currencyCode", label: "ارز" },
        { key: "currentRate", label: "نرخ روز" },
        { key: "netForeign", label: "موضع خالص ارزی" },
        { key: "baseRestated", label: "به نرخ روز" },
        { key: "unrealizedDifference", label: "سود/زیان تحقق‌نیافته" },
      ],
      rows: report.currencies ?? [],
    };
  }
  const report = res as { accounts?: Record<string, unknown>[] };
  return {
    columns: [
      { key: "code", label: "کد" },
      { key: "name", label: "حساب" },
      { key: "currencyCode", label: "ارز" },
      { key: "foreignBalance", label: "مانده ارزی" },
      { key: "bookBase", label: "دفتری" },
      { key: "restatedBase", label: "به نرخ روز" },
      { key: "unrealizedDifference", label: "سود/زیان تحقق‌نیافته" },
    ],
    rows: report.accounts ?? [],
  };
}

function formatCell(value: unknown, key: string, money: ReturnType<typeof useMoney>): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string" && /^-?\d+$/.test(value) && isMoneyKey(key) && !/rate/i.test(key)) {
    if (key === "difference" || key === "unrealizedDifference") {
      return value.startsWith("-") ? `(${money.formatText(value.slice(1))})` : money.formatText(value);
    }
    return money.formatText(value);
  }
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return formatJalali(value.slice(0, 10));
  if (value === "receivable") return "دریافتنی";
  if (value === "payable") return "پرداختنی";
  if (typeof value === "string" && /^\d+$/.test(value)) return toPersianDigits(value);
  return String(value);
}
