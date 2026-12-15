/**
 * One Persian label per `journal_entries.source_type`.
 *
 * A journal entry's `source_type` is the machine name of whatever posted it
 * (`ar_receipt`, `gold_sale`, `stock_count_reversal`, …). Three screens used to
 * keep their own short map of those codes — the journal (`entries-section`),
 * bank reconciliation and the reports drill-down — and each covered fewer than
 * ten of the fifty-odd codes the posting engine actually emits, so «دفتر
 * روزنامه» printed raw English like `retail_invoice` or `cheque` next to its
 * Persian columns. That is the same failure the assistant's rule names — a
 * label is a fact the app owes the reader, never a code they must decode — so
 * the map lives here once, is complete, and is asserted complete by
 * `ledger-source-labels.test.ts`.
 *
 * Framework-free on purpose: the client components and the (future) export
 * paths read the same table.
 */

export const LEDGER_SOURCE_LABELS: Record<string, string> = {
  // Sales — F&B and the retail trades
  order: "فروش سفارش",
  order_item: "قلم سفارش",
  order_amendment: "اصلاح سفارش",
  retail_invoice: "فاکتور فروش",
  retail_invoice_void: "ابطال فاکتور فروش",
  sale: "فروش",
  accessory_sale: "فروش لوازم جانبی",
  service_sale: "فروش خدمات",
  cosmetic_sale: "فروش آرایشی و بهداشتی",
  gold_sale: "فروش طلا",
  gold_consignment_sale: "فروش طلای امانی",
  gold_buy_back: "خرید طلا از مشتری",
  gold_account_manual: "تعدیل حساب طلا",
  watch_sale: "فروش ساعت",
  // Issue #839 — the automotive trade. `automotive_vehicle` is the shared
  // source for the events that move the unit itself (acquisition, state
  // changes, transfers and the sale's own entries): one car, one document
  // series, so the journal does not grow a code per transition.
  automotive_vehicle: "خودرو",
  automotive_sale: "فروش خودرو",
  automotive_vehicle_sale: "فروش خودرو",
  automotive_vehicle_media: "رسانهٔ پروندهٔ خودرو",
  automotive_vehicle_cost: "هزینهٔ خودرو",
  automotive_vehicle_cost_void: "ابطال هزینهٔ خودرو",
  automotive_vehicle_trade_in: "معاوضهٔ خودرو",
  automotive_vehicle_transfer: "انتقال خودرو بین شعب",
  automotive_vehicle_acquisition: "تحصیل خودرو",
  automotive_vehicle_hold: "رزرو خودرو",
  automotive_reservation_deposit: "بیعانهٔ رزرو خودرو",
  automotive_reservation_deposit_refund: "بازگشت بیعانهٔ رزرو خودرو",
  custom_order_ticket: "سفارش ساخت",
  repair_ticket: "تعمیرات",
  serial_transfer: "انتقال دستگاه بین شعب",
  serial_reservation: "رزرو کالای سریالی",
  layaway_plan: "پیش‌فروش (رزرو کالا)",
  layaway_payment: "قسط پیش‌فروش",
  consignment_payout: "تسویهٔ امانی",
  customer_return: "مرجوعی مشتری",
  serial_return: "مرجوعی کالای سریالی",
  woocommerce_order: "سفارش ووکامرس",
  woocommerce_refund: "بازپرداخت ووکامرس",
  cms_store_order: "سفارش فروشگاه سایت",

  // Purchasing and stock
  purchase: "خرید",
  item_purchase: "خرید کالا",
  supplier_return: "برگشت به تأمین‌کننده",
  item_supplier_return: "برگشت کالا به تأمین‌کننده",
  production: "تولید",
  waste: "ضایعات",
  stock_count: "شمارش موجودی",
  stock_count_reversal: "برگشت شمارش موجودی",
  // سیستم ادواری — بستن دوره (periodic-closing-service.ts).
  periodic_closing: "بستن دوره انبار (ادواری)",
  item_stock_count: "شمارش موجودی کالا",
  item_production_order: "سفارش تولید",
  item_production_subcontract: "پیمانکار تولید",
  // GH #1567 6D — fashion consignment (امانی) by contract.
  fashion_consignment_contract: "قرارداد کالای امانی",
  fashion_consignment_sale: "فروش کالای امانی",
  item_stock_transfer: "انتقال موجودی کالا",
  item_audit: "بازبینی کالا",
  // GH #1567 F2/F3 — reviewed opening stock and items-model NRV write-downs.
  item_opening_stock: "موجودی افتتاحیه کالا",
  item_nrv_write_down: "کاهش ارزش موجودی کالا (خالص ارزش فروش)",
  item_nrv_write_down_reversal: "برگشت کاهش ارزش موجودی کالا",
  item: "کالا",
  inventory_transfer: "انتقال بین انبار",
  inventory_transfer_cancel: "لغو انتقال انبار",
  inventory_write_down: "کاهش ارزش موجودی",
  warehouse_issue: "حوالهٔ انبار",
  retail_warehouse_document: "سند انبار فروشگاهی",
  opening_inventory: "موجودی افتتاحیه",
  holoo_import: "ورود از هلو",
  cosmetic_tester: "تستر و کالای منقضی",
  cosmetic_write_off: "امحای کالای آرایشی",

  // Money in and out
  ar_receipt: "دریافت از مشتری",
  ap_payment: "پرداخت به تأمین‌کننده",
  ap_payment_reversal: "برگشت پرداخت به تأمین‌کننده",
  shareholder_event: "رویداد سرمایهٔ سهام‌دار",
  shareholder_event_reversal: "برگشت رویداد سرمایهٔ سهام‌دار",
  shareholder_distribution: "تخصیص سود سهام‌داران",
  shareholder_distribution_payment: "پرداخت سود سهام‌دار",
  shareholder_distribution_payment_reversal: "برگشت پرداخت سود سهام‌دار",
  shareholder_distribution_reversal: "برگشت تخصیص سود سهام‌داران",
  installment_interest: "سود برنامهٔ اقساط",
  cheque: "چک",
  expense: "هزینه",
  payroll_accrual: "تعهد حقوق",
  payroll_payment: "پرداخت حقوق",
  payroll_advance: "مساعده کارکنان",
  payroll_accrual_void: "ابطال تعهد حقوق",
  payroll_payment_void: "ابطال پرداخت حقوق",
  payroll_advance_void: "ابطال مساعده",
  payroll_engine_accrual: "حقوق و دستمزد (موتور قانونی)",
  payroll_engine_payment: "پرداخت حقوق (موتور قانونی)",
  // Commission settlement: a payout and the reversal of one (Growth → commission runs).
  commission_payout: "پرداخت پورسانت",
  commission_payout_reversal: "ابطال پرداخت پورسانت",
  // A run line carried over from an earlier run stores this code as its source.
  // No journal entry carries it; it is named here like every other stored code.
  carry_forward: "مانده پورسانت دورهٔ قبل",
  fixed_asset_depreciation: "استهلاک دارایی ثابت",
  fixed_asset_disposal: "واگذاری دارایی ثابت",
  fixed_asset_acquisition: "خرید دارایی ثابت",
  // Intangible assets (issue #1326) — a register of its own, so its documents
  // are named for it rather than borrowing the tangible labels above: a reader
  // of the journal must be able to tell «استهلاک دارایی نامشهود» from
  // «استهلاک دارایی ثابت» at a glance.
  intangible_asset_acquisition: "تحصیل دارایی نامشهود",
  intangible_asset_amortization: "استهلاک دارایی نامشهود",
  intangible_asset_impairment: "کاهش ارزش دارایی نامشهود",
  intangible_asset_disposal: "واگذاری دارایی نامشهود",
  // Internal transfers between the business's own financial accounts
  // (issue #862). One code for the document and one for its reversal, because
  // the journal shows both and a reader has to be able to tell them apart.
  financial_transfer: "انتقال وجه بین حساب‌ها",
  financial_transfer_reversal: "برگشت انتقال وجه",

  // Marketing and loyalty
  gift_card: "کارت هدیه",
  loyalty_points_redemption: "مصرف امتیاز وفاداری",
  loyalty_store_credit: "اعتبار فروشگاهی",
  loyalty_store_credit_use: "مصرف اعتبار فروشگاهی",
  message_campaign: "هزینهٔ کمپین پیامکی",
  // Issue #901 — campaign cashback. Two labels because the journal must show
  // which direction the reward liability moved: the accrual for a settled sale,
  // and the payout that settles it. (Reversals and expiry post under the same
  // `growth_campaign_reward` document, with their own posting kind.)
  growth_campaign_reward: "بازگشت وجه کمپین",
  growth_cashback_redemption: "پرداخت بازگشت وجه کمپین به مشتری",
  // A sale the customer paid for partly with a reward, returned: the reward
  // goes back to their wallet instead of the drawer, so the entry settles
  // against the campaign liability (2445) rather than cash.
  growth_cashback_tender: "برگشت فروش پرداخت‌شده با پاداش کمپین",

  // Issue #1128 §D — an advertising agency's pass-through cost. It needs its own
  // label rather than sharing one with an ordinary expense, because the two are not
  // the same thing to the reader of a journal: an expense is the business's own cost,
  // and this is money spent on a client's behalf that the client is going to be asked
  // for. The wording follows account 1270's own name («هزینه‌های قابل بازدریافت از
  // مشتری») so the entry and the account it debits read as one idea.
  agency_reimbursable_cost: "هزینهٔ بازدریافتی از کارفرما",
  // Issue #1128 §D — the payment that clears the agency's vendor payable (2140),
  // and its reversal. Two labels because a list of entries has to be able to say
  // which of the two a row is: «تسویه» and «برگشت تسویه» are opposite acts on the
  // same account, and one label for both would read as a payment either way.
  agency_vendor_settlement: "تسویهٔ پرداختنی رسانه و تولید",
  agency_vendor_settlement_reversal: "برگشت تسویهٔ پرداختنی رسانه و تولید",

  // The ledger's own documents
  manual: "سند دستی",
  manual_adjustment: "تعدیل دستی",
  opening: "تراز افتتاحیه",
  closing: "بستن سال مالی",

  // حسابداری چندارزی (issue #863) — the foreign-currency documents
  multicurrency: "سند ارزی",
  fx_settlement: "تسویه ارزی",
  fx_revaluation: "تجدید ارزیابی ارز",

  // شرکت پلتفرم — the internal company's own accounting, posted from the
  // platform billing outbox (migration 0193). Subscription revenue and wallet
  // settlements of a customer's subscription invoice are the company's trades,
  // so they land in this ledger with a label the company's accountant reads.
  platform_billing: "صورتحساب پلتفرم",
  reconciliation_import: "سند وارداتی تطبیق‌یافته",
};

/**
 * The Persian label for a `source_type`, or a readable fallback.
 *
 * A code this table has never heard of (a newer posting rule on an older
 * deploy) falls back to «سند سیستمی» rather than to the raw English code: a
 * reader who cannot act on `foo_bar` is better served by knowing it was posted
 * by the system than by being handed the identifier. `null`/empty — an entry
 * with no source at all — reads as an em dash.
 */
export function ledgerSourceLabel(sourceType: string | null | undefined): string {
  const code = sourceType?.trim();
  if (!code) return "—";
  return LEDGER_SOURCE_LABELS[code] ?? "سند سیستمی";
}
