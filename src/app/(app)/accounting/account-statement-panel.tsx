"use client";

import { LoadingSkeleton } from "@/app/dashboard/page-chrome";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { useMoney } from "@/components/money/money-context";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { FilterChip } from "@/app/dashboard/filters";
import { api } from "@/app/dashboard/ui";
import { Button } from "@/components/ui/button";
import { overlayPanelClass, StatusBadge } from "@/app/dashboard/page-chrome";
import { OverlayDialog } from "./ledger-ui";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { ledgerSourceLabel } from "@/lib/ledger-source-labels";
import { journalMemoForDisplay } from "@/lib/journal-memo";
import { ExportButtons } from "@/app/dashboard/reports/export-buttons";
import { JournalPeekDialog } from "./journal-peek-dialog";
import { ACCOUNT_LEVEL_LABELS, type AccountLevel, type NormalBalance } from "@/lib/coa-template";
import {
  LEDGER_BALANCE_SCOPE_DESCRIPTIONS,
  LEDGER_BALANCE_SCOPE_LABELS,
  type LedgerBalanceScope,
} from "@/lib/ledger-hierarchy";
import { dimensionKindLabel, type DimensionFilter, type DimensionKind } from "@/lib/accounting-dimensions";

interface AccountStatementCounterpart {
  accountId: string;
  code: string;
  name: string;
  debit: string;
  credit: string;
}

interface AccountStatementDimension {
  kind: DimensionKind;
  valueId: string;
  code: string;
  name: string;
  isActive: boolean;
}

interface AccountStatementLine {
  lineId?: string;
  entryId: string;
  voucherNumber?: string | null;
  voucherReference?: string | null;
  date: string;
  postedAt?: string;
  memo: string | null;
  sourceType: string | null;
  sourceId?: string | null;
  accountId?: string;
  accountCode?: string;
  accountName?: string;
  accountLevel?: AccountLevel;
  debit: string;
  credit: string;
  balance: string;
  counterparts?: AccountStatementCounterpart[];
  party?: { id: string; name: string; roles: string[] } | null;
  location?: { id: string; name: string } | null;
  project?: { id: string; name: string } | null;
  dimensions?: AccountStatementDimension[];
  foreign?: { currencyCode: string; exchangeRate: string | null; debit: string; credit: string } | null;
  financialAccount?: { id: string; name: string; kind: string } | null;
}

interface AccountStatementDescendant {
  id: string;
  code: string;
  name: string;
  level: AccountLevel;
  depth: number;
  isActive: boolean;
  isContra: boolean;
  normalBalance: NormalBalance;
  openingBalance: string;
  periodDebit: string;
  periodCredit: string;
  closingBalance: string;
}

interface AccountStatementPathNode {
  id: string;
  code: string;
  name: string;
  level: AccountLevel;
  isActive: boolean;
}

interface AccountStatement {
  accountId?: string;
  accountCode: string;
  accountName: string;
  normalBalance: "debit" | "credit";
  isContra?: boolean;
  level?: AccountLevel;
  path?: AccountStatementPathNode[];
  scope?: LedgerBalanceScope;
  descendants?: AccountStatementDescendant[];
  linkedFinancialAccounts?: { id: string; name: string; kind: string; isActive: boolean }[];
  openingBalance: string;
  periodDebit?: string;
  periodCredit?: string;
  lines: AccountStatementLine[];
  closingBalance: string;
}

const NORMAL_BALANCE_LABELS: Record<NormalBalance, string> = {
  debit: "بدهکار",
  credit: "بستانکار",
};

/**
 * One account's دفتر معین/گردش حساب — opening balance, every movement in
 * the picked range with a running balance, closing balance. Reached from
 * the chart-of-accounts tab (Phase 22 Wave 5, issue #160 §7.3) and from the
 * trial balance (issue #1319).
 *
 * Issue #1319 makes the hierarchy navigable here: explicit Direct / Consolidated
 * scope, a breadcrumb path, subsidiary descendants with their own balances to
 * drill into, and each row's original voucher with its canonical attribution
 * (voucher number, counterparts, party, branch/project, dimensions, foreign
 * currency and the advisory dimensions). A leaf's direct and consolidated
 * results are identical.
 */
export function AccountStatementPanel({
  accountId,
  accountCode,
  accountName,
  initialDateFrom = "",
  initialDateTo = "",
  initialScope = "direct",
  initialLocationId,
  initialProjectId,
  dimension = null,
  canExport = false,
  onClose,
}: {
  accountId: string;
  accountCode: string;
  accountName: string;
  initialDateFrom?: string;
  initialDateTo?: string;
  initialScope?: LedgerBalanceScope;
  initialLocationId?: string;
  initialProjectId?: string;
  dimension?: DimensionFilter | null;
  canExport?: boolean;
  onClose: () => void;
}) {
  const money = useMoney();
  const [selected, setSelected] = useState({ id: accountId, code: accountCode, name: accountName });
  const [dateFrom, setDateFrom] = useState(initialDateFrom);
  const [dateTo, setDateTo] = useState(initialDateTo);
  const [scope, setScope] = useState<LedgerBalanceScope>(initialScope);
  const [statement, setStatement] = useState<AccountStatement | null>(null);
  const [error, setError] = useState("");
  const [voucherTarget, setVoucherTarget] = useState<{ entryId: string; title: string } | null>(null);
  // Monotonic request token: increments for every effect run so a late response
  // from a superseded request cannot overwrite newer state even if AbortController
  // somehow fails to cancel the body stream (review item 3).
  const requestTokenRef = useRef(0);

  useEffect(() => {
    setSelected({ id: accountId, code: accountCode, name: accountName });
    setScope(initialScope);
  }, [accountId, accountCode, accountName, initialScope]);

  // Both pickers hand back ISO YYYY-MM-DD, so this comparison is chronological.
  const rangeInvalid = dateFrom !== "" && dateTo !== "" && dateFrom > dateTo;
  const dimensionKind = dimension?.kind ?? null;
  const dimensionValueId = dimension?.valueId ?? null;

  useEffect(() => {
    setStatement(null);
    // A reversed range used to round-trip to the server and come back as a
    // confusingly «empty» statement; name the mistake instead of fetching it.
    if (rangeInvalid) {
      setError("");
      return;
    }
    const params = new URLSearchParams();
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (scope !== "direct") params.set("scope", scope);
    if (initialLocationId) params.set("locationId", initialLocationId);
    if (initialProjectId) params.set("projectId", initialProjectId);
    if (dimensionKind && dimensionValueId) {
      params.set("dimension", dimensionKind);
      params.set("value", dimensionValueId);
    }
    setError("");

    // Stale-response guard (issue #824 §12 + review item 3):
    //
    //   * Monotonic request token guards against the A-then-B-then-A-out-of-order
    //     race even if abort somehow fails; the signal is the primary guard.
    //   * AbortController cancels the previous fetch when the effect re-runs or
    //     the panel unmounts.
    //   * The `api` helper now reports `aborted: true` if abort fires between
    //     headers and body or during JSON parsing (it previously swallowed that
    //     into {} and returned ok).
    //   * We also check `signal.aborted` directly right before every state write,
    //     so even a surprise path that forgot to propagate aborted cannot
    //     install stale data.
    const controller = new AbortController();
    const token = ++requestTokenRef.current;
    void api<AccountStatement>(`/api/ledger/accounts/${selected.id}/statement?${params}`, {
      signal: controller.signal,
    }).then(({ ok, data, aborted }) => {
      if (controller.signal.aborted || aborted || token !== requestTokenRef.current) return;
      if (ok) setStatement(data);
      else setError("بارگذاری گردش این حساب ناموفق بود.");
    });
    return () => {
      controller.abort();
    };
  }, [selected.id, dateFrom, dateTo, rangeInvalid, scope, initialLocationId, initialProjectId, dimensionKind, dimensionValueId]);

  const level = statement?.level;
  const path = statement?.path ?? [];
  const descendants = statement?.descendants ?? [];
  const linkedFinancialAccounts = statement?.linkedFinancialAccounts ?? [];
  const activeScope = statement?.scope ?? scope;
  const selectedName = statement?.accountName ?? selected.name;
  const selectedCode = statement?.accountCode ?? selected.code;

  function openDescendant(descendant: AccountStatementDescendant) {
    setSelected({ id: descendant.id, code: descendant.code, name: descendant.name });
  }

  function lineDetails(line: AccountStatementLine) {
    const counterparts = line.counterparts ?? [];
    const dimensions = line.dimensions ?? [];
    const party = line.party;
    return (
      <div className="space-y-1 text-xs leading-5 text-muted-foreground">
        {counterparts.length > 0 ? (
          <p>
            <span className="text-foreground">مقابل:</span>{" "}
            {counterparts.map((c) => `${toPersianDigits(c.code)} ${c.name}`).join("، ")}
          </p>
        ) : null}
        {party ? (
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="text-foreground">طرف‌حساب:</span> {party.name}
            {party.roles.includes("customer") ? (
              <Link
                href={`/accounting/receivables?party=${encodeURIComponent(party.id)}`}
                className="font-medium text-primary underline underline-offset-2"
              >
                صورت‌حساب دریافتنی
              </Link>
            ) : null}
            {party.roles.includes("supplier") ? (
              <Link
                href={`/accounting/payables?party=${encodeURIComponent(party.id)}`}
                className="font-medium text-primary underline underline-offset-2"
              >
                صورت‌حساب پرداختنی
              </Link>
            ) : null}
          </p>
        ) : null}
        {line.location || line.project ? (
          <p>
            {[
              line.location ? `شعبه: ${line.location.name}` : null,
              line.project ? `پروژه: ${line.project.name}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        ) : null}
        {dimensions.length > 0 ? (
          <p>
            ابعاد:{" "}
            {dimensions
              .map((d) => `${dimensionKindLabel(d.kind)}: ${d.code} ${d.name}${d.isActive ? "" : " (بایگانی)"}`)
              .join(" · ")}
          </p>
        ) : null}
        {line.foreign ? (
          <p dir="ltr" className="text-start">
            {line.foreign.currencyCode}
            {line.foreign.exchangeRate ? ` × ${line.foreign.exchangeRate}` : ""} — D:{line.foreign.debit} C:{line.foreign.credit}
          </p>
        ) : null}
        {line.financialAccount ? (
          <p>
            حساب مالی:{" "}
            <Link
              href={`/accounting/financial-accounts?account=${encodeURIComponent(line.financialAccount.id)}`}
              className="font-medium text-primary underline underline-offset-2"
            >
              {line.financialAccount.name}
            </Link>
          </p>
        ) : null}
        {line.sourceType === "order" && line.sourceId ? (
          <p>
            <Link
              href={`/accounting/orders?order=${encodeURIComponent(line.sourceId)}`}
              className="font-medium text-primary underline underline-offset-2"
            >
              مشاهدهٔ سفارش
            </Link>
          </p>
        ) : null}
      </div>
    );
  }

  function voucherLabel(line: AccountStatementLine) {
    if (line.voucherNumber) return toPersianDigits(line.voucherNumber);
    return `سند ${toPersianDigits(line.entryId.slice(0, 8))}`;
  }

  return (
    <>
      <OverlayDialog
        headingId="account-statement-heading"
        onClose={onClose}
        className={`${overlayPanelClass} max-h-[88vh] w-full max-w-5xl overflow-y-auto p-4 sm:max-h-[80vh] sm:p-5`}
      >
        <header className="mb-4 flex items-start justify-between gap-3 border-b border-border pb-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">
              گردش حساب{level ? ` (${ACCOUNT_LEVEL_LABELS[level]})` : " (دفتر معین)"}
            </p>
            <h3 id="account-statement-heading" className="mt-1 text-lg font-bold">
              <span dir="ltr">{selectedCode}</span> — {selectedName}
            </h3>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
              <span>ماهیت: {NORMAL_BALANCE_LABELS[statement?.normalBalance ?? "debit"]}</span>
              {statement?.isContra ? <StatusBadge tone="neutral">کاهنده</StatusBadge> : null}
              {statement?.normalBalance ? <span>خالص بر مبنای {NORMAL_BALANCE_LABELS[statement.normalBalance]}</span> : null}
            </p>
            {path.length > 0 ? (
              <nav aria-label="مسیر حساب" className="mt-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                {path.map((node, index) => (
                  <span key={node.id} className="inline-flex items-center gap-1">
                    {index > 0 ? <span aria-hidden="true">←</span> : null}
                    <button
                      type="button"
                      onClick={() => setSelected({ id: node.id, code: node.code, name: node.name })}
                      disabled={node.id === selected.id}
                      className="rounded-sm underline decoration-dotted underline-offset-2 hover:text-amber-800 disabled:no-underline disabled:opacity-80 dark:hover:text-amber-300"
                    >
                      {toPersianDigits(node.code)} {node.name}
                    </button>
                  </span>
                ))}
              </nav>
            ) : null}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            بستن
          </Button>
        </header>

        <div className="grid gap-3 rounded-xl border border-border/80 bg-muted/60 p-3 sm:grid-cols-[1fr_auto_1fr] sm:items-end sm:p-4">
          <label className="block text-sm font-medium">
            <span className="mb-1.5 block text-xs text-muted-foreground">از تاریخ</span>
            <JalaliDatePicker value={dateFrom} onChange={setDateFrom} placeholder="از ابتدا" />
          </label>
          <span aria-hidden="true" className="hidden pb-3 text-sm text-muted-foreground sm:block">تا</span>
          <label className="block text-sm font-medium">
            <span className="mb-1.5 block text-xs text-muted-foreground">تا تاریخ</span>
            <JalaliDatePicker value={dateTo} onChange={setDateTo} placeholder="تا امروز" />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="دامنهٔ ماندهٔ گردش حساب">
          {(["direct", "consolidated"] as const).map((candidate) => (
            <FilterChip key={candidate} selected={scope === candidate} onClick={() => setScope(candidate)}>
              {LEDGER_BALANCE_SCOPE_LABELS[candidate]}
            </FilterChip>
          ))}
          <span className="text-xs leading-5 text-muted-foreground">
            {LEDGER_BALANCE_SCOPE_DESCRIPTIONS[scope]}
          </span>
          {canExport && statement ? (
            <div className="ms-auto">
              <ExportButtons
                request={{
                  kind: "account_statement",
                  title: `گردش حساب ${selectedCode} ${selectedName}`,
                  accountId: selected.id,
                  dateFrom: dateFrom || undefined,
                  dateTo: dateTo || undefined,
                  balanceScope: scope,
                  ...(initialLocationId ? { locationId: initialLocationId } : {}),
                  ...(initialProjectId ? { projectId: initialProjectId } : {}),
                  ...(dimensionKind && dimensionValueId
                    ? { dimensionKind, dimensionValue: dimensionValueId }
                    : {}),
                }}
              />
            </div>
          ) : null}
        </div>
        {initialLocationId || initialProjectId || dimensionKind ? (
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            فیلتر شعبه، پروژه یا بُعد حسابداری از گزارش فعلی حفظ شده است.
          </p>
        ) : null}

        {rangeInvalid ? (
          <p role="alert" className="mt-4 rounded-xl border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
            «از تاریخ» باید قبل از «تا تاریخ» باشد؛ بازه را اصلاح کنید.
          </p>
        ) : error ? (
          <p role="alert" className="mt-4 rounded-xl border border-destructive/20 bg-destructive/5 px-3 py-2 text-sm text-destructive">
            {error}
          </p>
        ) : statement === null ? (
          <LoadingSkeleton rows={3} />
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-border/80 bg-muted/60 px-4 py-3 text-sm">
                <span className="block text-xs text-muted-foreground">مانده افتتاحیه</span>
                <span className="mt-1 block font-semibold tabular-nums text-foreground">{money.formatText(statement.openingBalance)}</span>
              </div>
              <div className="rounded-xl border border-border/80 bg-muted/60 px-4 py-3 text-sm">
                <span className="block text-xs text-muted-foreground">گردش بدهکار دوره</span>
                <span className="mt-1 block font-semibold tabular-nums text-foreground">{money.formatText(statement.periodDebit ?? "0")}</span>
              </div>
              <div className="rounded-xl border border-border/80 bg-muted/60 px-4 py-3 text-sm">
                <span className="block text-xs text-muted-foreground">گردش بستانکار دوره</span>
                <span className="mt-1 block font-semibold tabular-nums text-foreground">{money.formatText(statement.periodCredit ?? "0")}</span>
              </div>
              <div className="rounded-xl border border-border/80 bg-muted/60 px-4 py-3 text-sm">
                <span className="block text-xs text-muted-foreground">مانده اختتامیه</span>
                <span className="mt-1 block font-bold tabular-nums text-foreground">{money.formatText(statement.closingBalance)}</span>
              </div>
            </div>

            {linkedFinancialAccounts.length > 0 ? (
              <p className="flex flex-wrap items-center gap-2 rounded-xl border border-border/80 bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                <span>حساب مالی متصل به این سرفصل:</span>
                {linkedFinancialAccounts.map((account) => (
                  <Link
                    key={account.id}
                    href={`/accounting/financial-accounts?account=${encodeURIComponent(account.id)}`}
                    className="font-medium text-primary underline underline-offset-2"
                  >
                    {account.name}
                  </Link>
                ))}
              </p>
            ) : null}

            {activeScope === "consolidated" && descendants.length > 0 ? (
              <section aria-labelledby="statement-descendants-heading" className="rounded-xl border border-border/80 p-3 sm:p-4">
                <h4 id="statement-descendants-heading" className="text-sm font-semibold text-foreground">
                  حساب‌های زیرمجموعه
                </h4>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  ماندهٔ هر زیرمجموعه شامل همهٔ زیرمجموعه‌های خودش است؛ برای گردش تفصیلی روی نام حساب کلیک کنید.
                </p>
                <DataTable
                  caption="حساب‌های زیرمجموعه و ماندهٔ تجمیعی"
                  className="mt-3 hidden lg:block"
                  tableClassName="min-w-[760px]"
                >
                  <DataTableHead>
                    <Th>کد</Th>
                    <Th>حساب</Th>
                    <Th>سطح</Th>
                    <Th numeric>مانده افتتاحیه</Th>
                    <Th numeric>گردش بدهکار</Th>
                    <Th numeric>گردش بستانکار</Th>
                    <Th numeric>مانده اختتامیه</Th>
                  </DataTableHead>
                  <DataTableBody>
                    {descendants.map((descendant) => (
                      <DataTableRow key={descendant.id}>
                        <Td muted nowrap>{toPersianDigits(descendant.code)}</Td>
                        <Td>
                          <span style={{ paddingInlineStart: `${Math.max(0, descendant.depth - 1) * 0.75}rem` }}>
                            <button
                              type="button"
                              onClick={() => openDescendant(descendant)}
                              className="text-start font-medium underline decoration-dotted underline-offset-2 hover:text-amber-800 dark:hover:text-amber-300"
                            >
                              {descendant.name}
                            </button>
                            {!descendant.isActive ? <StatusBadge>بایگانی‌شده</StatusBadge> : null}
                          </span>
                        </Td>
                        <Td muted>{ACCOUNT_LEVEL_LABELS[descendant.level]}</Td>
                        <Td numeric nowrap>{money.formatText(descendant.openingBalance)}</Td>
                        <Td numeric nowrap>{money.formatText(descendant.periodDebit)}</Td>
                        <Td numeric nowrap>{money.formatText(descendant.periodCredit)}</Td>
                        <Td numeric nowrap className="font-semibold">{money.formatText(descendant.closingBalance)}</Td>
                      </DataTableRow>
                    ))}
                  </DataTableBody>
                </DataTable>
                <div className="mt-3 space-y-2 lg:hidden">
                  {descendants.map((descendant) => (
                    <article key={descendant.id} className="rounded-xl border border-border/80 bg-muted/60 p-3">
                      <button
                        type="button"
                        onClick={() => openDescendant(descendant)}
                        className="text-start text-sm font-semibold underline decoration-dotted underline-offset-2 hover:text-amber-800 dark:hover:text-amber-300"
                      >
                        {toPersianDigits(descendant.code)} — {descendant.name}
                      </button>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {ACCOUNT_LEVEL_LABELS[descendant.level]}
                        {!descendant.isActive ? " · بایگانی‌شده" : ""}
                      </p>
                      <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
                        <div><dt className="text-muted-foreground">مانده افتتاحیه</dt><dd className="mt-0.5 font-semibold tabular-nums">{money.formatText(descendant.openingBalance)}</dd></div>
                        <div><dt className="text-muted-foreground">مانده اختتامیه</dt><dd className="mt-0.5 font-bold tabular-nums">{money.formatText(descendant.closingBalance)}</dd></div>
                      </dl>
                    </article>
                  ))}
                </div>
              </section>
            ) : null}

            {statement.lines.length === 0 ? (
              <p className="rounded-xl border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground">
                در این بازه هیچ سندی به این حساب ثبت نشده است.
              </p>
            ) : (
              <>
                <DataTable
                  caption="گردش این حساب در بازه انتخاب‌شده"
                  className="hidden lg:block"
                  tableClassName="min-w-[1000px]"
                >
                  <DataTableHead>
                    <Th>تاریخ</Th>
                    <Th>سند و شرح</Th>
                    <Th>حساب</Th>
                    <Th>جزئیات</Th>
                    <Th numeric>بدهکار</Th>
                    <Th numeric>بستانکار</Th>
                    <Th numeric>مانده</Th>
                  </DataTableHead>
                  <DataTableBody>
                    {/* An entry can post two lines to the same account, so the
                        entry id alone is not a unique key. */}
                    {statement.lines.map((l, i) => (
                      <DataTableRow key={`${l.lineId ?? l.entryId}-${i}`}>
                        <Td muted nowrap>{toPersianDigits(formatJalali(l.date))}</Td>
                        <Td>
                          <div className="min-w-36">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-medium text-foreground">{voucherLabel(l)}</span>
                              <button
                                type="button"
                                onClick={() => setVoucherTarget({ entryId: l.entryId, title: voucherLabel(l) })}
                                className="text-xs font-medium text-primary underline decoration-dotted underline-offset-2 hover:text-amber-800 dark:hover:text-amber-300"
                              >
                                مشاهدهٔ سند
                              </button>
                            </div>
                            <p className="mt-0.5"><bdi>{journalMemoForDisplay(l.memo, l.sourceType) ?? "—"}</bdi></p>
                            <span className="text-xs text-muted-foreground">{ledgerSourceLabel(l.sourceType)}</span>
                          </div>
                        </Td>
                        <Td>
                          <span dir="ltr" className="font-mono text-xs text-muted-foreground">{l.accountCode ?? selectedCode}</span>{" "}
                          <span className="font-medium">{l.accountName ?? selectedName}</span>
                        </Td>
                        <Td>{lineDetails(l)}</Td>
                        <Td numeric nowrap>{l.debit !== "0" ? money.formatText(l.debit) : "—"}</Td>
                        <Td numeric nowrap>{l.credit !== "0" ? money.formatText(l.credit) : "—"}</Td>
                        <Td numeric nowrap className="font-semibold">{money.formatText(l.balance)}</Td>
                      </DataTableRow>
                    ))}
                  </DataTableBody>
                </DataTable>

                <div className="space-y-3 lg:hidden">
                  {statement.lines.map((l, i) => (
                    <article key={`${l.lineId ?? l.entryId}-${i}`} className="rounded-xl border border-border/80 bg-muted/60 p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="text-xs text-muted-foreground">{toPersianDigits(formatJalali(l.date))}</p>
                        <button
                          type="button"
                          onClick={() => setVoucherTarget({ entryId: l.entryId, title: voucherLabel(l) })}
                          className="text-xs font-medium text-primary underline decoration-dotted underline-offset-2 hover:text-amber-800 dark:hover:text-amber-300"
                        >
                          {voucherLabel(l)} — مشاهدهٔ سند
                        </button>
                      </div>
                      <h4 className="mt-1 font-semibold text-foreground"><bdi>{journalMemoForDisplay(l.memo, l.sourceType) ?? "—"}</bdi></h4>
                      <p className="mt-0.5 text-xs text-muted-foreground">{ledgerSourceLabel(l.sourceType)}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        <span dir="ltr" className="font-mono">{l.accountCode ?? selectedCode}</span> — {l.accountName ?? selectedName}
                      </p>
                      <div className="mt-2">{lineDetails(l)}</div>
                      <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-border pt-3 text-sm">
                        <div>
                          <dt className="text-xs text-muted-foreground">بدهکار</dt>
                          <dd className="mt-1 whitespace-nowrap font-semibold tabular-nums text-foreground">{l.debit !== "0" ? money.formatText(l.debit) : "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">بستانکار</dt>
                          <dd className="mt-1 whitespace-nowrap font-semibold tabular-nums text-foreground">{l.credit !== "0" ? money.formatText(l.credit) : "—"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">مانده</dt>
                          <dd className="mt-1 whitespace-nowrap font-bold tabular-nums text-foreground">{money.formatText(l.balance)}</dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>
              </>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-muted/60 px-4 py-3 text-sm">
              <span className="text-muted-foreground">مانده اختتامیه</span>
              <span className="font-bold tabular-nums text-foreground">{money.formatText(statement.closingBalance)}</span>
            </div>
          </div>
        )}
      </OverlayDialog>
      {voucherTarget ? (
        <JournalPeekDialog
          entryId={voucherTarget.entryId}
          title={voucherTarget.title}
          onClose={() => setVoucherTarget(null)}
        />
      ) : null}
    </>
  );
}
