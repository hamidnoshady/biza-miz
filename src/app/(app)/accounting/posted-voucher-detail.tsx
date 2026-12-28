"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { api } from "@/app/dashboard/ui";
import { DataTableBody, DataTableFoot, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { V18Alert, V18Button, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { dimensionKindLabel } from "@/lib/accounting-dimensions";
import { formatPersianNumericText, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { journalMemoForDisplay } from "@/lib/journal-memo";
import type { PostedVoucher } from "@/lib/journal-service";
import { ledgerSourceLabel } from "@/lib/ledger-source-labels";
import { printBrowserDocument } from "@/lib/printing/behavior-client";
import { isUuid } from "@/lib/uuid";
import { VOUCHER_DOCUMENT_TYPE_SPECS } from "@/lib/voucher-numbering";
import { JournalReversalSlideOver } from "./journal-reversal-dialog";
import { canReverseJournalEntry } from "./journal-view";
import { relatedVoucherHref, voucherReturnHref } from "./voucher-links";
import { voucherSourceHref } from "./voucher-source";
import styles from "./posted-voucher-print.module.css";

type EvidenceItem = { id: string; title: string; fileName: string; attachedAt: string; reason: string | null };
type Evidence =
  | { kind: "none" | "loading" | "restricted" | "error" }
  | { kind: "ready"; items: EvidenceItem[] };
type View = { entry: PostedVoucher } | { error: string } | null;

const dateTime = (value: string | null) => value ? formatJalali(value, { withTime: true }) : "—";
const rial = (value: string | bigint) => formatPersianNumericText(value);
const actionClass = "v18-btn min-h-11 whitespace-normal";

function Field({ label, children }: { label: string; children?: ReactNode }) {
  return <div className="min-w-0"><dt className="v18-muted">{label}</dt><dd className="break-words"><bdi>{children ?? "—"}</bdi></dd></div>;
}

function Identity({ entry }: { entry: PostedVoucher }) {
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <Field label="شمارهٔ سند">{entry.voucherNumber ? toPersianDigits(entry.voucherNumber) : "بدون شماره"}</Field>
        <Field label="دفتر">{VOUCHER_DOCUMENT_TYPE_SPECS[entry.documentType].label}</Field>
        <Field label="سال مالی">{entry.fiscalYearLabel ? toPersianDigits(entry.fiscalYearLabel) : null}</Field>
        <Field label="مرجع خارجی">{entry.voucherReference}</Field>
        <Field label="تاریخ سند">{formatJalali(entry.entryDate)}</Field>
        <Field label="منبع">{ledgerSourceLabel(entry.sourceType)}</Field>
        <Field label="شناسهٔ منبع">{entry.sourceId}</Field>
        <Field label="شعبه">{entry.locationName}</Field>
        <Field label="پروژه">{entry.projectName}</Field>
        <Field label="شناسهٔ سند">{entry.id}</Field>
        {entry.currencyCode ? <>
          <Field label="ارز سند">{entry.currencyCode}</Field>
          <Field label="ارز پایه">{entry.baseCurrencyCode ?? "IRR"}</Field>
          <Field label="نرخ ثبت‌شده">{entry.exchangeRate ? rial(entry.exchangeRate) : null}</Field>
          {entry.roundingDelta ? <Field label="اختلاف گرد کردن (ریال)">{rial(entry.roundingDelta)}</Field> : null}
        </> : null}
      </dl>
      <p className="mt-3 whitespace-pre-wrap break-words"><strong>شرح: </strong>{journalMemoForDisplay(entry.memo, entry.sourceType) || "—"}</p>
    </>
  );
}

function Audit({ entry }: { entry: PostedVoucher }) {
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
      <Field label="پیشنهاددهنده">{entry.proposedByName}</Field>
      <Field label="زمان پیشنهاد">{dateTime(entry.proposedAt)}</Field>
      <Field label="تأییدکننده">{entry.approvedByName}</Field>
      <Field label="زمان تأیید">{dateTime(entry.approvedAt)}</Field>
      <Field label="ثبت‌کننده">{entry.createdByName}</Field>
      <Field label="زمان ثبت">{dateTime(entry.postedAt)}</Field>
      {entry.reversedAt ? <>
        <Field label="برگشت‌زننده">{entry.reversedByName}</Field>
        <Field label="زمان برگشت">{dateTime(entry.reversedAt)}</Field>
      </> : null}
    </dl>
  );
}

function Lines({ entry, print = false }: { entry: PostedVoucher; print?: boolean }) {
  let debit = 0n;
  let credit = 0n;
  for (const line of entry.lines) {
    debit += BigInt(line.debit);
    credit += BigInt(line.credit);
  }
  const balanced = entry.lines.length > 0 && debit === credit;
  const balanceLabel = balanced ? "تراز است" : "تراز نیست";
  return (
    <>
      <div className={print ? undefined : "overflow-x-auto"} tabIndex={print ? undefined : 0} role={print ? undefined : "region"} aria-label="جدول ردیف‌های سند">
        <table className="w-full text-sm">
          <caption className="sr-only">ردیف‌های حسابداری سند</caption>
          <DataTableHead><Th className="p-2">حساب و مشخصات</Th><Th className="p-2" numeric>بدهکار (ریال)</Th><Th className="p-2" numeric>بستانکار (ریال)</Th></DataTableHead>
          <DataTableBody>
            {entry.lines.map((line, i) => <DataTableRow key={i} className="align-top">
              <Td className="p-2 [overflow-wrap:anywhere]"><bdi>{toPersianDigits(line.accountCode)}</bdi> · <bdi>{line.accountName}</bdi>
                {line.financialAccount ? <div>{line.financialAccount.name}</div> : null}
                {line.partyName ? <div>طرف حساب: <bdi>{line.partyName}</bdi></div> : null}
                {line.dimensions.map(d => <div key={d.kind}>{dimensionKindLabel(d.kind)}: <bdi>{d.name}</bdi></div>)}
                {entry.currencyCode && (line.foreignDebit !== "0" || line.foreignCredit !== "0") ? (
                  <div className="v18-muted">بدهکار / بستانکار (واحد خرد <bdi>{entry.currencyCode}</bdi>): <bdi>{rial(line.foreignDebit)}</bdi> / <bdi>{rial(line.foreignCredit)}</bdi></div>
                ) : null}
              </Td>
              <Td className="p-2" numeric nowrap><bdi>{rial(line.debit)}</bdi></Td>
              <Td className="p-2" numeric nowrap><bdi>{rial(line.credit)}</bdi></Td>
            </DataTableRow>)}
          </DataTableBody>
          <DataTableFoot><tr><Th className="p-2" scope="row">جمع (ریال)</Th><Td className="p-2" numeric nowrap><bdi>{rial(debit)}</bdi></Td><Td className="p-2" numeric nowrap><bdi>{rial(credit)}</bdi></Td></tr></DataTableFoot>
        </table>
      </div>
      <p className="mt-2">{print ? balanceLabel : <V18Pill tone={balanced ? "positive" : "danger"}>{balanceLabel}</V18Pill>}</p>
    </>
  );
}

function EvidenceIndex({ evidence, url }: { evidence: Evidence; url?: string }) {
  if (evidence.kind !== "ready") {
    return <p>{evidence.kind === "restricted" ? "فهرست پیوست‌ها با دسترسی فعلی قابل مشاهده نیست."
      : evidence.kind === "loading" ? "در حال دریافت پیوست‌ها…"
        : evidence.kind === "error" ? "دریافت پیوست‌ها ناموفق بود." : "پیوست‌های اسناد سیستمی در ماژول منبع نگهداری می‌شوند."}</p>;
  }
  if (!evidence.items.length) return <p>پیوستی ثبت نشده است.</p>;
  return <ol className="list-decimal space-y-2 ps-6">
    {evidence.items.map(item => {
      const href = `${url}?file=${encodeURIComponent(item.id)}`;
      return <li key={item.id} className="break-words">
        <bdi>{item.title}</bdi>{item.fileName !== item.title ? <> · <bdi>{item.fileName}</bdi></> : null}
        <span className="block v18-muted">{dateTime(item.attachedAt)}{item.reason ? <> · <bdi>{item.reason}</bdi></> : null}</span>
        {url ? <span className="flex flex-wrap gap-2">
          <a className={actionClass} href={href} target="_blank" rel="noopener noreferrer" aria-label={`پیش‌نمایش ${item.title}`}>پیش‌نمایش</a>
          <a className={actionClass} href={`${href}&download=1`} aria-label={`دریافت ${item.title}`}>دریافت</a>
        </span> : null}
      </li>;
    })}
  </ol>;
}

function counterpart(entry: PostedVoucher) {
  if (entry.isReversal) return { id: entry.reversesEntryId, label: "سند اصلی", number: entry.originalNumber };
  if (entry.reversedAt || entry.reversedByEntryId) return { id: entry.reversedByEntryId, label: "سند برگشتی", number: entry.reversalNumber };
  return null;
}

export function VoucherPrintSheet({ entry, evidence }: { entry: PostedVoucher; evidence: Evidence }) {
  const related = counterpart(entry);
  return (
    <article id="print-sheet-root" className={styles.sheet} dir="rtl" aria-hidden="true">
      <header>
        {/* The existing branding resolver supplies a bounded, tenant-scoped data URL for paper. */}
        {entry.logo ? <img src={entry.logo} alt="" /> : null}
        <h1>سند حسابداری</h1><p>{entry.businessName}</p>
      </header>
      <Identity entry={entry} />
      <Lines entry={entry} print />
      <section><h2>گردش تأیید و ثبت</h2><Audit entry={entry} />
        {related ? <p>{related.label}: <bdi>{related.number ? toPersianDigits(related.number) : related.id ?? "—"}</bdi></p> : null}
      </section>
      <section><h2>فهرست پیوست‌ها</h2><EvidenceIndex evidence={evidence} /></section>
    </article>
  );
}

export function PostedVoucherDetail({ id, params, canApprove, busy, onRefresh }: {
  id: string; params: string; canApprove: boolean | undefined; busy: boolean; onRefresh: () => void;
}) {
  const router = useRouter();
  const query = new URLSearchParams(params);
  const returnHref = voucherReturnHref(query);
  const heading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<View>(null);
  const [evidence, setEvidence] = useState<Evidence>({ kind: "none" });
  const [retry, setRetry] = useState(0);
  const [reversing, setReversing] = useState(false);
  const [printing, setPrinting] = useState(false);
  const entry = view && "entry" in view ? view.entry : null;
  const evidenceUrl = `/api/ledger/evidence/entry/${encodeURIComponent(id)}`;

  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    if (!isUuid(id)) return;
    const controller = new AbortController();
    const init = { signal: controller.signal, cache: "no-store" } as const;
    void (async () => {
      const result = await api<{ entry?: PostedVoucher }>(`/api/ledger/entries/${encodeURIComponent(id)}?voucher=1`, init);
      if (controller.signal.aborted) return;
      const doc = result.data?.entry;
      if (!result.ok || !doc) {
        setView({ error: [403, 404].includes(result.status) ? "سند یافت نشد یا دسترسی ندارید." : "بارگذاری سند ناموفق بود." });
        return;
      }
      const manual = doc.sourceType === "manual" && !doc.sourceId && !doc.isReversal;
      setEvidence({ kind: manual ? "loading" : "none" });
      setView({ entry: doc });
      if (!manual) return;
      const files = await api<{ items?: EvidenceItem[] }>(evidenceUrl, init);
      if (controller.signal.aborted) return;
      setEvidence(files.ok && Array.isArray(files.data?.items) ? { kind: "ready", items: files.data.items }
        : { kind: files.status === 403 || files.status === 404 ? "restricted" : "error" });
    })();
    return () => controller.abort();
  }, [id, evidenceUrl, retry]);

  useEffect(() => {
    if (!printing) return;
    let cancelled = false;
    const clear = () => setPrinting(false);
    window.addEventListener("afterprint", clear);
    const frame = requestAnimationFrame(() => {
      const logo = document.querySelector<HTMLImageElement>("#print-sheet-root img");
      void (async () => {
        await logo?.decode?.().catch(() => undefined);
        if (!cancelled && !await printBrowserDocument("accounting_document")) clear();
      })().catch(clear);
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      window.removeEventListener("afterprint", clear);
    };
  }, [printing]);

  function reload() {
    setView(null);
    setRetry(previous => previous + 1);
  }

  const related = entry ? counterpart(entry) : null;
  const relatedHref = relatedVoucherHref(query, related?.id ?? null);
  const sourceHref = entry ? voucherSourceHref(entry.sourceType, entry.sourceId) : null;
  return (
    <section className="v18-surface-root min-w-0 space-y-3" dir="rtl" aria-labelledby="posted-voucher-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="posted-voucher-title" ref={heading} tabIndex={-1} className="text-lg font-semibold">سند حسابداری</h2>
        <div className="flex flex-wrap items-center gap-2">
          <a href={returnHref} className={actionClass}>{query.get("origin") === "vouchers" ? "بازگشت به دفتر اسناد" : "بازگشت به دفتر روزنامه"}</a>
          {entry ? <V18Button className="min-h-11" variant="primary" disabled={printing || evidence.kind === "loading" || evidence.kind === "error"} onClick={() => setPrinting(true)}>چاپ سند</V18Button> : null}
        </div>
      </div>
      {!isUuid(id) ? <V18Alert tone="danger" title="سند یافت نشد." /> : !view ? (
        <div role="status" aria-label="در حال بارگذاری سند"><V18Skeleton className="h-24" /></div>
      ) : "error" in view ? <V18Alert tone="danger" title={view.error} action={<V18Button onClick={reload}>تلاش دوباره</V18Button>} /> : null}
      {entry ? <>
        <V18Panel title="مشخصات سند"><Identity entry={entry} /></V18Panel>
        <V18Panel title="ردیف‌های سند"><Lines entry={entry} /></V18Panel>
        <V18Panel title="گردش تأیید و ثبت">
          <Audit entry={entry} />
          <div className="mt-3 flex flex-wrap gap-2">
            {related && relatedHref ? <a className={actionClass} href={relatedHref}>مشاهدهٔ {related.label}{related.number ? <> · <bdi>{toPersianDigits(related.number)}</bdi></> : null}</a> : null}
            {!entry.isReversal && canReverseJournalEntry(entry, canApprove) ? <V18Button className="min-h-11" disabled={busy} onClick={() => setReversing(true)}>برگشت سند</V18Button> : null}
          </div>
        </V18Panel>
        <V18Panel title="پیوست‌های سند">
          <div aria-live="polite"><EvidenceIndex evidence={evidence} url={evidenceUrl} /></div>
          {evidence.kind === "error" ? <V18Button className="mt-2 min-h-11" onClick={reload}>تلاش دوباره</V18Button> : null}
          {sourceHref ? <a className={`${actionClass} mt-2`} href={sourceHref}>مشاهدهٔ سند و پیوست‌ها در ماژول منبع</a> : null}
        </V18Panel>
        {reversing ? <JournalReversalSlideOver entry={entry} onClose={() => setReversing(false)} onReversed={reversalId => {
          setReversing(false);
          onRefresh();
          const href = relatedVoucherHref(query, reversalId);
          if (href) router.replace(href, { scroll: false });
        }} /> : null}
        {printing ? createPortal(<VoucherPrintSheet entry={entry} evidence={evidence} />, document.body) : null}
      </> : null}
    </section>
  );
}
