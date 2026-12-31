import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { memberAccessFor } from "@/lib/member-access";
import { PERMISSIONS } from "@/lib/permissions";
import { requireFeatureForPage } from "@/lib/features";
import { isModuleEnabled } from "@/lib/industry-guard";
import { authorizedReportBranchScope } from "@/lib/report-scope-service";
import { getBusinessDayStatus } from "@/lib/business-day-service";
import { resolveBusinessMoneyUnit } from "@/lib/ai-money-unit";
import { parseIncomeDates, parseIncomeFilters, readIncomeRegister, type IncomeLine } from "@/lib/income-register";
import { moneyUnitLabel } from "@/lib/money";
import { formatJalali, isoDateToJalali, jalaliToIsoDate } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { LEDGER_SOURCE_LABELS, ledgerSourceLabel } from "@/lib/ledger-source-labels";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "@/app/dashboard/data-table";
import { V18Alert, V18Kpi, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { accountingSectionHref } from "../accounting-routes";
import { canViewAccountingSection } from "../accounting-nav";
import { IncomeDates } from "./income-dates";
import { IncomeAmount, IncomeAmountValue } from "./income-amount";

const KINDS: Record<IncomeLine["kind"], string> = {
  income: "درآمد ثبت‌شده",
  contra: "کاهندهٔ درآمد",
  gain: "سود غیرعملیاتی",
  unclassified: "طبقه‌بندی‌نشده",
  closing: "بستن سال مالی",
};

export default async function IncomePage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  if (!access || !canViewAccountingSection(access.permissions, "income")) redirect("/accounting");
  await requireFeatureForPage(session.businessId, "ledger");

  const search = await searchParams;
  return withTenant(session.businessId, async () => {
    const branch = await authorizedReportBranchScope(session);
    const day = branch.ok ? await getBusinessDayStatus(branch.scope.locationId) : null;
    if (!branch.ok || !day) return (
      <div className="v18-surface-root" dir="rtl">
        <div className="v18-page-content">
          <V18Alert tone="warn" title="شعبهٔ قابل دسترس پیدا نشد">برای دیدن درآمدها، یک شعبهٔ فعال انتخاب کنید.</V18Alert>
        </div>
      </div>
    );
    const month = isoDateToJalali(day.businessDate);
    const defaults = {
      from: month ? jalaliToIsoDate(month.jy, month.jm, 1) : day.businessDate,
      to: day.businessDate,
    };
    const parsed = parseIncomeFilters(search, defaults);
    const dates = parsed ?? parseIncomeDates(search, defaults);
    const filters = parsed ?? { ...(dates ?? defaults), page: 1 };
    const canLinkOrders = parsed !== null && access.permissions.has(PERMISSIONS.ordersView)
      && (await isModuleEnabled(session.businessId, "pos"));
    const result = parsed ? await readIncomeRegister(
      session.businessId, branch.scope, parsed, canLinkOrders,
    ) : null;
    const unit = await resolveBusinessMoneyUnit(session.businessId);
    const unitLabel = moneyUnitLabel(unit);
    const money = (value: string) => <IncomeAmount rial={value} unit={unit} />;
    const href = accountingSectionHref("income");
    const pageHref = (page: number) => `${href}?${new URLSearchParams({ from: filters.from, to: filters.to, page: String(page) })}`;
    return (
      <div className="v18-surface-root" dir="rtl">
        <div className="v18-page-content">
          <header className="v18-page-header">
            <div>
              <div className="v18-page-eyebrow">فروش و درآمد</div>
              <h1>مدیریت درآمد</h1>
              <p>درآمد شناسایی‌شده در دفتر حسابداری؛ نه وجه دریافتی یا سود کسب‌وکار.</p>
            </div>
            <V18Pill>{branch.scope.location.name}</V18Pill>
          </header>
          <V18Panel title="بازهٔ گزارش">
            <IncomeDates key={`${filters.from}:${filters.to}`} href={href} from={filters.from} to={filters.to} timeZone={day.timeZone} />
          </V18Panel>
          {!result ? (dates ? (
            <V18Alert tone="warn" title="شمارهٔ صفحه معتبر نیست" action={<Link className="v18-btn" href={pageHref(1)}>صفحهٔ اول</Link>}>
              برای همین بازه به صفحهٔ اول برگردید.
            </V18Alert>
          ) : (
            <V18Alert tone="warn" title="بازهٔ گزارش معتبر نیست">تاریخ شروع و پایان را برای بازه‌ای حداکثر ۳۶۶ روزه انتخاب کنید.</V18Alert>
          )) : (
            <>
              <V18Panel title="خلاصهٔ درآمد" description={`${formatJalali(filters.from, { timeZone: "UTC" })} تا ${formatJalali(filters.to, { timeZone: "UTC" })} · ${branch.scope.location.name}`}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <V18Kpi label="درآمد شناسایی‌شده (پیش از بستن سال)" value={<IncomeAmountValue rial={(BigInt(result.recognized) - BigInt(result.closing)).toString()} unit={unit} />} unit={unitLabel} emphasis />
                  <V18Kpi label="برگشت و تخفیف ثبت‌شده" value={<IncomeAmountValue rial={result.contra} unit={unit} />} unit={unitLabel} />
                  <V18Kpi label="گردش سند بستن سال مالی این شعبه" value={<IncomeAmountValue rial={result.closing} unit={unit} />} unit={unitLabel} />
                  <V18Kpi label="خالص گردش حساب‌های درآمد" value={<IncomeAmountValue rial={result.recognized} unit={unit} />} unit={unitLabel} />
                </div>
              </V18Panel>
              <V18Panel title="دفتر درآمد" description="هر ردیف یک آرتیکل درآمد است. مبالغ منفی، درآمد را کاهش می‌دهند.">
                {result.lines.length === 0 ? (
                  <V18Alert title={filters.page === 1 ? "در این بازه درآمدی ثبت نشده است" : "ردیفی در این صفحه نیست"}>
                    {filters.page === 1 ? "برای دیدن سندهای دیگر، بازهٔ گزارش را تغییر دهید." : "برای همین بازه به صفحهٔ اول برگردید."}
                  </V18Alert>
                ) : (
                  <DataTable caption="جدول درآمدها" className="v19-table">
                    <DataTableHead>
                      <Th>تاریخ</Th>
                      <Th>سند</Th>
                      <Th>منبع ثبت</Th>
                      <Th>سرفصل و نوع</Th>
                      <Th numeric>مبلغ ثبت‌شده</Th>
                    </DataTableHead>
                    <DataTableBody>
                      {result.lines.map((line) => (
                        <DataTableRow key={line.id}>
                          <Td>{formatJalali(line.date, { timeZone: "UTC" })}</Td>
                          <Td>
                            <Link className="underline" href={`${accountingSectionHref("entries")}?entryId=${encodeURIComponent(line.journalId)}`}>
                              {line.voucher ? toPersianDigits(line.voucher) : "مشاهدهٔ سند"}
                            </Link>
                            {line.reversal && <span> · سند برگشتی</span>}
                          </Td>
                          <Td>
                            {line.orderId ? (
                              <Link className="underline" href={`/accounting/orders?order=${encodeURIComponent(line.orderId)}`}>سفارش فروش</Link>
                            ) : line.source && Object.hasOwn(LEDGER_SOURCE_LABELS, line.source) ? ledgerSourceLabel(line.source) : "منبع نامشخص"}
                          </Td>
                          <Td>{toPersianDigits(line.code)} · {line.account}<div><V18Pill>{KINDS[line.kind]}</V18Pill></div></Td>
                          <Td numeric nowrap>{money(line.rial)}</Td>
                        </DataTableRow>
                      ))}
                    </DataTableBody>
                  </DataTable>
                )}
                <nav className="mt-3 flex flex-wrap items-center gap-3" aria-label="صفحه‌های دفتر درآمد">
                  {filters.page > 1 && (result.lines.length === 0
                    ? <Link className="v18-btn" href={pageHref(1)}>صفحهٔ اول</Link>
                    : <Link className="v18-btn" href={pageHref(filters.page - 1)}>صفحهٔ قبل</Link>)}
                  <span>صفحهٔ {toPersianDigits(filters.page)}</span>
                  {result.more && <Link className="v18-btn" href={pageHref(filters.page + 1)}>صفحهٔ بعد</Link>}
                </nav>
              </V18Panel>
            </>
          )}
        </div>
      </div>
    );
  });
}
