"use client";

import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/app/dashboard/ui";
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

export function Forecast() {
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
  function reload() {
    setReport(null);
    setError("");
    setVersion(v => v + 1);
  }
  useEffect(() => {
    window.addEventListener(BRANCH_CHANGED_EVENT, reload);
    return () => window.removeEventListener(BRANCH_CHANGED_EVENT, reload);
  }, []);
  useEffect(() => {
    let active = true;
    api<Report>(`${endpoint}?days=${days}&scenario=${scenario}`, { cache: "no-store" }).then(result => {
      if (!active) return;
      if (result.ok) setReport(result.data);
      else setError("پیش‌بینی خوانده نشد. دسترسی و اتصال را بررسی کنید.");
    });
    return () => { active = false; };
  }, [days, scenario, version]);

  async function save(item: ForecastItem, promise: string | null) {
    if (!report || saving) return;
    setSaving(true);
    const result = await api(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: item.id, amount: item.amount, asOf: report.asOf, branch: report.branch, previous: item.promise, promise }),
    });
    setSaving(false);
    if (result.ok) reload();
    else setError("تاریخ ثبت نشد. اطلاعات را تازه کنید و دوباره تلاش کنید.");
  }

  return <div dir="rtl" className="v18-page-content grid gap-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 id={PAGE_HEADING_ID} className="text-xl font-bold">پیش‌بینی جریان نقدی</h1>
      <Link className="v18-btn" href="/accounting/overview">میز کار حسابداری</Link>
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <label className="v19-control">بازه
        <select disabled={saving} value={days} onChange={e => { setDays(e.target.value); reload(); }}>
          {[7, 30, 90].map(n => <option key={n} value={n}>{toPersianDigits(String(n))} روز</option>)}
        </select>
      </label>
      <label className="v19-control">سناریو
        <select disabled={saving} value={scenario} onChange={e => { setScenario(e.target.value); reload(); }}>
          <option value="base">پایه</option><option value="conservative">محافظه‌کارانه</option><option value="optimistic">خوش‌بینانه</option>
        </select>
      </label>
      <V18Button disabled={saving} onClick={reload}>به‌روزرسانی</V18Button>
    </div>
    {error && <V18Alert tone="danger" title={error} />}
    {!report && !error && <V18Skeleton style={{ height: 320 }} />}
    {report && <>
      <p>مبنای پیش‌بینی: {date(report.asOf)} · <bdi>{report.zone}</bdi> · همهٔ مبالغ به {money.unitLabel}</p>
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
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-right text-sm whitespace-nowrap">
            <thead><tr>{["تاریخ", "ورودی", "خروجی", "مانده"].map(t => <th className="p-2" key={t}>{t}</th>)}</tr></thead>
            <tbody>{report.daily.map(row => <tr key={row.date} className="border-t">
              <td className="p-2">{date(row.date)}</td><td>{amount(row.inflow)}</td><td>{amount(row.outflow)}</td>
              <td className={BigInt(row.balance) < BigInt(0) ? "text-red-600 font-bold" : ""}>{amount(row.balance)}</td>
            </tr>)}</tbody>
          </table>
        </div>
      </V18Panel>
      <V18Panel title="دریافت‌ها و پرداخت‌ها" description="تاریخ وعده فقط برای برنامه‌ریزی است و سررسید سند را تغییر نمی‌دهد.">
        {!report.items.length && <p>موردی برای برنامه‌ریزی وجود ندارد.</p>}
        {report.items.map(item => <article key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
          <div>
            <Link className="font-bold underline" href={item.href}>{item.label}</Link>
            <p>{item.direction === "in" ? "دریافت" : "پرداخت"} · {amount(item.amount)} {money.unitLabel} {item.overdue && "· معوق"}</p>
            <p>سررسید: {date(item.due)} · اطمینان: {item.promise ? "وعدهٔ ثبت‌شده" : item.due ? "بر اساس سررسید" : "تاریخ نامشخص"} · پیش‌بینی: {date(item.expected)} · {item.included ? "لحاظ شده" : "خارج از محاسبه"}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <JalaliDatePicker value={item.promise ?? ""} ariaLabel={`تاریخ وعدهٔ ${item.label}`} disabled={saving} clearable={false} placeholder="ثبت وعده" onChange={iso => void save(item, iso || null)} />
            {item.promise && <V18Button disabled={saving} onClick={() => void save(item, null)}>حذف وعده</V18Button>}
          </div>
        </article>)}
      </V18Panel>
    </>}
  </div>;
}
