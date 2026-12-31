import { ACCOUNTING_SECTIONS } from "./accounting-nav";
import type { AccountingSectionKey } from "./accounting-routes";

/**
 * The one-line description per section (dashboard audit F15).
 *
 * The title is the section's own menu label from `ACCOUNTING_SECTIONS`, so the
 * heading and the sidebar can never name the same page two ways; only the
 * description lives here. Most sections used to share one generic
 * «فضای کار حسابداری» heading, which left a person on «ثبت سند دستی» with a
 * page that did not say where they were. The few entries with a `title` are
 * pages whose heading deliberately differs from the shorter menu label.
 */
const ACCOUNTING_HEADINGS: Record<AccountingSectionKey, { title?: string; description: string }> = {
  dashboard: {
    title: "حسابداری",
    description:
      "میز کار حسابداری — نمای مالی کسب‌وکار، اشخاص و دسترسی به همهٔ بخش‌های کاری از منوی کناری.",
  },
  // The workspace landing itself. Its title is deliberately the menu's own
  // words («فضای کار حسابداری», from `ACCOUNTING_SECTIONS`) — this is the one
  // page that *is* the workspace, so the rule below ("a section never wears
  // the generic workspace name") turns around here on purpose.
  ledger: {
    description:
      "همهٔ ابزارهای دفترداری در یک‌جا — دفتر و اسناد، دریافتنی و پرداختنی، وجوه و هزینه، دوره، مالیات و حقوق.",
  },
  "trial-balance": {
    title: "تراز آزمایشی",
    description: "ماندهٔ افتتاحیه، گردش و ماندهٔ پایان دورهٔ انتخاب‌شده؛ توازن حساب‌ها و سلامت اسناد را جداگانه بررسی کنید.",
  },
  entries: { description: "همهٔ اسناد ثبت‌شده به ترتیب تاریخ، با منبع هر سند و امکان برگشت." },
  vouchers: {
    description:
      "شمارهٔ سندِ پایدار هر سند در سال مالی — دفتر اسناد، شماره‌های جا افتاده، شماره‌گذاری دوبارهٔ با مجوز و سند خلاصه.",
  },
  manual: { description: "ثبت سند دستی دوطرفه، با پیش‌نویس و تأیید پیش از ورود به دفتر." },
  "recurring-vouchers": {
    description:
      "قالب اسناد تکرارشونده (اجاره، بیمه، اشتراک) با سررسید هفتگی، ماهانه، فصلی یا سالانه؛ هر رخداد فقط پیش‌نویس می‌سازد و پس از تأیید در صف بازبینی به دفتر می‌رود.",
  },
  "period-adjustments": {
    description:
      "برنامه‌ریزی و ثبت تعدیلات پایان دوره در دفتر روزنامه: هزینهٔ تعهدی، درآمد تعهدی، پیش‌پرداخت هزینه و درآمد معوق (پیش‌دریافت).",
  },
  expenses: { description: "ثبت هزینه‌های جاری کسب‌وکار و حساب پرداخت آن‌ها." },
  "fiscal-periods": {
    title: "سال‌ها و دوره‌های مالی",
    description: "تعریف سال شمسی، بررسی وضعیت دوازده دورهٔ ماهانه و کنترل مجازِ بستن، قفل‌کردن یا بازگشایی دوره‌ها.",
  },
  "opening-balances": {
    description:
      "ترازات افتتاحیهٔ هر سال مالی — ثبت دستی، در‌آوردن و انتقال از سال قبل، تطبیق دقیق و ثبت پس از بازبینی.",
  },
  directory: {
    title: "اشخاص",
    description:
      "یک فهرست برای همهٔ طرف‌حساب‌ها — مشتریان، تأمین‌کنندگان، فروشندگان و کارکنان. یک پرونده برای هر نفر، حتی وقتی چند نقش دارد.",
  },
  receivables: { description: "طلب از مشتریان، سن بدهی و دریافت‌ها." },
  payables: { description: "بدهی به تأمین‌کنندگان، سررسیدها و پرداخت‌ها." },
  receipts: { description: "ثبت دریافت از مشتری و پرداخت به تأمین‌کننده." },
  "financial-accounts": {
    title: "حساب‌های مالی",
    description:
      "بانک، صندوق، تنخواه و کارت‌خوان‌ها؛ هر حساب به یک سرفصل دفتر کل وصل است و مانده‌اش از دفتر خوانده می‌شود، نه از جایی دیگر.",
  },
  transfers: {
    description:
      "انتقال وجه بین حساب‌های مالی کسب‌وکار، با سند دوطرفهٔ خودکار، پیش‌نمایش سند و برگشت سند (بدون ویرایش یا حذف).",
  },
  installments: { description: "فروش اقساطی، سررسید قسط‌ها و وصول آن‌ها." },
  cheques: { description: "چک‌های دریافتی و پرداختی و وضعیت هر کدام." },
  reconciliation: { description: "تطبیق گردش بانک با دفاتر و پیدا کردن اقلام باز." },
  "chart-of-accounts": {
    title: "سرفصل حساب‌ها",
    description:
      "مدیریت ساختار درختی حساب‌ها در چهار سطح گروه، کل، معین و تفصیلی. حساب‌های سیستمی محافظت می‌شوند؛ حساب‌های دارای سند قابل حذف نیستند و فقط بایگانی می‌شوند؛ وضعیت فعال/بایگانی، نوع حساب و کد حساب همیشه سالم و سازگار با ساختار می‌ماند.",
  },
  multicurrency: {
    description:
      "حسابداری چندارزی — تنظیم ارزها و نرخ‌ها، ثبت اسناد ارزی، تسویه دریافت‌ها و پرداخت‌های ارزی، تجدید ارزیابی و گزارش‌های ارزی.",
  },
  dimensions: {
    description:
      "مرکز هزینه، مرکز سود، واحد سازمانی و بعد تحلیلی: تعریف مقدارها و گزارش هزینه و سود به تفکیک هر بُعد.",
  },
  payroll: { description: "دوره‌های حقوق، تعهد حقوق کارکنان و پرداخت آن." },
  vat: { description: "مالیات بر ارزش افزودهٔ فروش و خرید در هر دوره." },
  "tax-invoices": {
    title: "صورتحساب مؤدیان",
    description: "ارسال صورتحساب‌های الکترونیکی به سامانه مودیان، پیگیری پذیرش آن‌ها و تطبیق با فروش.",
  },
  "fixed-assets": {
    description:
      "دفتر اموال، استهلاک ماهانه، واگذاری و اسقاط دارایی‌ها، و تطبیق آن با دفتر کل.",
  },
  "intangible-assets": {
    description:
      "دفتر دارایی‌های نامشهود — نرم‌افزار، مجوز، اختراع و علامت تجاری؛ استهلاک، کاهش ارزش، تغییر برآورد آتی، واگذاری، گزارش و تطبیق با دفتر کل.",
  },
  shareholders: {
    title: "سهام‌داران، سرمایه و تقسیم سود",
    description:
      "پروندهٔ مالکیت مؤثر از تاریخ، رویدادهای سرمایه و وام، تقسیم سود از نتیجهٔ سال بسته‌شده و تطبیق مانده‌ها با دفتر کل.",
  },
  "financial-reports": {
    title: "گزارش‌های مالی",
    description: "گزارش‌های حسابداری و راه رسیدن به گزارش‌های کسب‌وکار.",
  },
  income: { title: "مدیریت درآمد", description: "درآمد ثبت‌شده در دفتر حسابداری." },
  growth: { description: "اثر مالی باشگاه مشتریان، کمپین‌ها و پورسانت در دفاتر." },
  settings: {
    title: "تنظیمات حسابداری",
    description:
      "تنظیمات مخصوص برنامهٔ حسابداری — سرفصل حساب‌ها، دوره‌های مالی و قواعد سندزنی. تنظیمات کسب‌وکار و پلتفرم جای دیگری است.",
  },
};

/** The heading a section's page draws: its own title, never the app's generic one. */
export function accountingSectionHeading(section: AccountingSectionKey): { title: string; description: string } {
  const entry = ACCOUNTING_HEADINGS[section];
  const label = ACCOUNTING_SECTIONS.find((candidate) => candidate.key === section)?.label ?? "حسابداری";
  return { title: entry.title ?? label, description: entry.description };
}

/**
 * What «از دستیار بپرس» carries into the chat (dashboard audit F16): the
 * Accounting app and the section the person is on — a question to start from,
 * never a figure. The assistant reads the numbers itself through its tools,
 * under the member's own permissions, once the person sends.
 */
export function accountingAssistantContext(section: AccountingSectionKey): string {
  const { title } = accountingSectionHeading(section);
  return section === "dashboard"
    ? "در برنامهٔ حسابداری هستم. وضعیت مالی کسب‌وکار را برای دورهٔ جاری مرور کن و موارد نیازمند توجه را بگو."
    : `در برنامهٔ حسابداری، بخش «${title}» هستم. وضعیت همین بخش را برای دورهٔ جاری مرور کن و موارد نیازمند توجه را بگو.`;
}
