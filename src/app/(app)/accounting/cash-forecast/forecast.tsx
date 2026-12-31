"use client";

import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/app/dashboard/ui";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { BRANCH_CHANGED_EVENT } from "@/app/dashboard/branch-switcher";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { V18Alert, V18Button, V18Kpi, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { useMoney } from "@/components/money/money-context";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";

type ForecastItem = {
  id: string; amount: string; direction: "in" | "out"; label: string; href: string;
  due: string | null; promise: string | null; expected: string | null;
  included: boolean; overdue: boolean;
};
type Report = {
  asOf: string; branch: string; zone: string; opening: string; minimum: string; minimumDate: string;
  firstShortfall: string | null;
  daily: { date: string; inflow: string; outflow: string; balance: string }[];
  items: ForecastItem[];
};
const endpoint = "/api/ledger/cash-forecast";
const date = (iso: string | null) => iso ? toPersianDigits(formatJalali(iso)) : "—";

export function Forecast({ canEdit }: { canEdit: boolean }) {
  const [days, setDays] = useState("30");
  const [scenario, setScenario] = useState("base");
  const [version, setVersion] = useState(0);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const money = useMoney();
  const amount = (text: string) => {
    const value = BigInt(text);
    const magnitude = value < BigInt(0) ? -value : value;
    const toman = money.unit === "toman";
    const digits = (toman ? magnitude / BigInt(10) : magnitude).toLocaleString("fa-IR");
    const fraction = toman && magnitude % BigInt(10) ? `٫${toPersianDigits(String(magnitude % BigInt(10)))}` : "";
    return `\u2066${value < BigInt(0) ? "−" : ""}${digits}${fraction}\u2069`;
  };
  function reload(message = "") {
    setReport(null);
    setError(message);
    setVersion(v => v + 1);
  }
  useEffect(() => {
    const switched = () => reload();
    window.addEventListener(BRANCH_CHANGED_EVENT, switched);
    return () => window.removeEventListener(BRANCH_CHANGED_EVENT, switched);
  }, []);
  useEffect(() => {
    let active = true;
    api<Report & { error?: string }>(`${endpoint}?days=${days}&scenario=${scenario}`, { cache: "no-store" }).then(result => {
      if (!active) return;
      if (result.ok) setReport(result.data);
      else if (result.status === 403) setError("اجازهٔ مشاهدهٔ پیش‌بینی را ندارید.");
      else if (result.data?.error === "branch_changed") setError("شعبه تغییر کرده است. صفحه را تازه کنید.");
      else if (result.status === 422) setError("حساب‌های نقدی شعبه تنظیم نشده‌اند.");
      else setError("پیش‌بینی خوانده نشد. دسترسی و اتصال را بررسی کنید.");
    });
    return () => { active = false; };
  }, [days, scenario, version]);

  async function save(item: ForecastItem, promise: string | null) {
    if (!canEdit || !report || saving) return;
    setSaving(true);
    const result = await api(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, amount: item.amount, asOf: report.asOf, branch: report.branch, previous: item.promise, promise }),
    });
    setSaving(false);
    if (result.ok) reload();
    else if (result.status === 409) reload(result.data?.error === "branch_changed"
      ? "شعبه تغییر کرده است. وعده ثبت نشد."
      : "اطلاعات تغییر کرده است. وعده ثبت نشد؛ اطلاعات تازه را بررسی کنید.");
    else if (result.status === 403) setError("اجازهٔ ثبت وعده را ندارید.");
    else if (result.status === 400) setError("تاریخ وعده باید از امروز تا پنج سال آینده باشد.");
    else setError("تاریخ ثبت نشد. دوباره تلاش کنید.");
  }

  return <div className="v18-surface-root" dir="rtl">
    <div dir="rtl" className="v18-page-content grid gap-4">
    <header className="v19-command">
    <div className="v19-command-top">
      <div className="v19-command-title"><h1 id={PAGE_HEADING_ID} className="text-xl font-bold">پیش‌بینی جریان نقدی</h1></div>
      <Link className="v18-btn" href="/accounting/overview">میز کار حسابداری</Link>
    </div>
    <div className="v19-command-bottom"><div className="v19-command-controls">
      <label className="v19-control"><span>بازه</span>
        <select className="v18-select" disabled={saving} value={days} onChange={e => { setDays(e.target.value); reload(); }}>
          {[7, 30, 90].map(n => <option key={n} value={n}>{toPersianDigits(String(n))} روز</option>)}
        </select>
      </label>
      <label className="v19-control"><span>سناریو</span>
        <select className="v18-select" disabled={saving} value={scenario} onChange={e => { setScenario(e.target.value); reload(); }}>
          <option value="base">پایه</option><option value="conservative">محافظه‌کارانه</option><option value="optimistic">خوش‌بینانه</option>
        </select>
      </label>
      <V18Button disabled={saving} onClick={() => reload()}>به‌روزرسانی</V18Button>
    </div></div>
    </header>
    {error && <div role="alert" className="sticky top-2 z-10"><V18Alert tone="danger" title={error} /></div>}
    {!report && !error && <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال بارگیری پیش‌بینی جریان نقدی"><V18Skeleton style={{ height: 320 }} /></div>}
    {report && <>
      <p>مبنای پیش‌بینی: {date(report.asOf)} · منطقهٔ زمانی شعبه: <bdi>{report.zone}</bdi> · همهٔ مبالغ به {money.unitLabel}</p>
      <div className="grid gap-3 md:grid-cols-3">
        <V18Kpi label="ماندهٔ آغازین" value={amount(report.opening)} unit={money.unitLabel} />
        <V18Kpi label="کمترین مانده" value={amount(report.minimum)} unit={money.unitLabel} hint={date(report.minimumDate)} />
        <V18Kpi label="نخستین کسری" value={report.firstShortfall ? date(report.firstShortfall) : "بدون کسری"} />
      </div>
      <V18Panel title="روش محاسبه">
        <p>ماندهٔ آغازین از اسناد ثبت‌شده است؛ گردش روزانه صرفاً برآورد پایان روز است. مانده‌ها فقط برای شعبهٔ جاری و بدون حساب‌های واسط تسویه هستند. پرداخت‌ها ابتدا از قدیمی‌ترین بدهی کسر می‌شوند (FIFO).</p>
        <p>دریافت معوق بدون وعدهٔ معتبر فقط در حالت خوش‌بینانه لحاظ می‌شود. در حالت محافظه‌کارانه فقط دریافت‌های با وعدهٔ امروز یا آینده محاسبه می‌شوند. هزینه‌های معوق بلافاصله محاسبه می‌شوند. موارد بدون تاریخ در محاسبه نمی‌آیند؛ در این صورت پیش‌بینی ناقص است.</p>
      </V18Panel>
      <V18Panel title="ماندهٔ روزانه">
        {/* Keep the forecast's 769px cards and labels; DataTable's inner wrapper handles horizontal scroll. */}
        <DataTable caption="ماندهٔ روزانه" className="v19-table max-h-96 overflow-x-hidden overflow-y-auto" tableClassName="max-[769px]:block">
          <DataTableHead className="max-[769px]:sr-only">
            <Th>تاریخ</Th>
            <Th numeric>ورودی</Th>
            <Th numeric>خروجی</Th>
            <Th numeric>مانده</Th>
          </DataTableHead>
          <DataTableBody className="max-[769px]:grid max-[769px]:gap-3">
            {report.daily.map(row => <DataTableRow key={row.date} className="border-b-0 border-t max-[769px]:grid max-[769px]:rounded-lg max-[769px]:border">
              <Td><span className="hidden max-[769px]:inline">تاریخ: </span>{date(row.date)}</Td>
              <Td numeric className="max-[769px]:text-start"><span className="hidden max-[769px]:inline">ورودی: </span>{amount(row.inflow)}</Td>
              <Td numeric className="max-[769px]:text-start"><span className="hidden max-[769px]:inline">خروجی: </span>{amount(row.outflow)}</Td>
              <Td numeric className="max-[769px]:text-start"><span className="hidden max-[769px]:inline">مانده: </span>{BigInt(row.balance) < BigInt(0)
                ? <strong className="text-[var(--v18-danger)]">کسری: {amount(row.balance)}</strong> : amount(row.balance)}</Td>
            </DataTableRow>)}
          </DataTableBody>
        </DataTable>
      </V18Panel>
      <V18Panel title="دریافت‌ها و پرداخت‌ها" description="تاریخ وعده فقط برای برنامه‌ریزی است و سررسید سند را تغییر نمی‌دهد.">
        {!report.items.length && <p>موردی برای برنامه‌ریزی وجود ندارد.</p>}
        {report.items.map(item => <article key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
          <div>
            <Link className="font-bold underline" href={item.href}>{item.label}</Link>
            <p>{item.direction === "in" ? "دریافت" : "پرداخت"} · {amount(item.amount)} {money.unitLabel} {item.overdue && "· معوق"}</p>
            <p>سررسید: {date(item.due)} · اطمینان: {item.promise ? "وعدهٔ ثبت‌شده" : item.due ? "بر اساس سررسید" : "تاریخ نامشخص"} · پیش‌بینی: {date(item.expected)} · {item.included ? "لحاظ شده" : "خارج از محاسبه"}</p>
          </div>
          <p>وعده: {date(item.promise)}</p>
          {canEdit && <div className="flex min-w-0 flex-wrap items-center gap-2">
            <JalaliDatePicker className="v19-date-trigger" popoverClass="v19-calendar" timeZone={report.zone} value={item.promise ?? ""} ariaLabel={`تاریخ وعدهٔ ${item.label}`} disabled={saving} clearable={false} placeholder="ثبت وعده" onChange={iso => void save(item, iso || null)} />
            {item.promise && <V18Button disabled={saving} onClick={() => void save(item, null)}>حذف وعده</V18Button>}
          </div>}
        </article>)}
      </V18Panel>
    </>}
    </div>
  </div>;
}
