/**
 * The channel capability contract (issue #1087).
 *
 * The inbox must never offer a Reply button for a channel that cannot send, or
 * claim a conversation for a channel that has no verified inbound integration.
 * That rule is only enforceable if "what can this channel do" is a *document*
 * rather than a habit spread across screens, so it lives here: one declaration
 * per channel, framework-free, read by the API, the UI and the tests.
 *
 * The declarations are deliberately conservative. A capability is `true` only
 * where this repository already has working code and provider support:
 *
 *  - **woocommerce** — inbound order/refund/customer webhooks and the
 *    `crm_external_profiles` identity mirror exist (`webhook-ingest-service`,
 *    `crm-external-identity`). There is no official two-way chat API, so
 *    messages cannot be sent and history cannot be fetched.
 *  - **cms_store** — the platform's own store checkout emits order events into
 *    `cms_store_order_inbox`. Same limitation: an order event is not a chat.
 *  - **telegram** — this repository integrates Telegram for *staff identity*
 *    (#976 phase 1): linking a platform user and launching the business from
 *    the bot. A business-to-customer conversation inbox is not implemented, so
 *    neither receiving nor sending customer messages is claimed.
 *  - **instagram / whatsapp** — no approved provider access exists. They stay
 *    unavailable; nothing scrapes or automates a private inbox.
 *  - **manual** — a staff member logs an inquiry they received through any
 *    other route (a phone call, a walk-in, a copied DM). The record is real and
 *    can become a draft order; the platform does not claim to have sent it.
 */

export const CHANNEL_KEYS = [
  "woocommerce",
  "cms_store",
  "telegram",
  "instagram",
  "whatsapp",
  "manual",
] as const;

export type ChannelKey = (typeof CHANNEL_KEYS)[number];

/** The operations a connection may or may not support. */
export const CHANNEL_OPERATIONS = [
  "receiveMessages",
  "sendMessages",
  "fetchHistory",
  "receiveOrderEvents",
  "identifySender",
  "attachMedia",
  "deliveryState",
  "logManualInquiry",
] as const;

export type ChannelOperation = (typeof CHANNEL_OPERATIONS)[number];

/**
 * `ready` means the code path exists and is used today. `requires_configuration`
 * means the contract exists but the business (or the platform) must finish a
 * setup step. `unavailable` means there is no approved integration at all.
 */
export type ChannelAvailability = "ready" | "requires_configuration" | "unavailable";

export interface ChannelDefinition {
  key: ChannelKey;
  /** Persian-first product name. */
  label: string;
  description: string;
  availability: ChannelAvailability;
  operations: Readonly<Record<ChannelOperation, boolean>>;
  /**
   * Shown in the UI next to the channel so an employee is never surprised by a
   * missing control. One sentence, customer-facing Persian.
   */
  limitation: string;
}

export const CHANNEL_OPERATION_LABELS: Readonly<Record<ChannelOperation, string>> = {
  receiveMessages: "دریافت پیام",
  sendMessages: "ارسال پاسخ",
  fetchHistory: "خواندن تاریخچه",
  receiveOrderEvents: "دریافت رویداد سفارش",
  identifySender: "تشخیص هویت فرستنده",
  attachMedia: "پیوست فایل",
  deliveryState: "وضعیت تحویل پیام",
  logManualInquiry: "ثبت دستی پرسش",
};

const NONE: Readonly<Record<ChannelOperation, boolean>> = {
  receiveMessages: false,
  sendMessages: false,
  fetchHistory: false,
  receiveOrderEvents: false,
  identifySender: false,
  attachMedia: false,
  deliveryState: false,
  logManualInquiry: false,
};

export const CHANNEL_DEFINITIONS: Readonly<Record<ChannelKey, ChannelDefinition>> = {
  woocommerce: {
    key: "woocommerce",
    label: "ووکامرس",
    description: "سفارش‌ها و مشتریان فروشگاه وردپرسی، از طریق کانکتور رسمی",
    availability: "ready",
    operations: {
      ...NONE,
      receiveOrderEvents: true,
      identifySender: true,
    },
    limitation: "رویداد سفارش و مشتری دریافت می‌شود؛ ووکامرس API گفتگوی دوطرفه ندارد و پاسخ از این‌جا ارسال نمی‌شود.",
  },
  cms_store: {
    key: "cms_store",
    label: "فروشگاه سایت",
    description: "سفارش‌های ثبت‌شده در فروشگاه ساخته‌شده با سایت‌ساز",
    availability: "requires_configuration",
    operations: {
      ...NONE,
      receiveOrderEvents: true,
      identifySender: true,
    },
    limitation: "پس از اتصال فروشگاه، رویداد سفارش دریافت می‌شود؛ ارسال پیام از این کانال پشتیبانی نمی‌شود.",
  },
  telegram: {
    key: "telegram",
    label: "تلگرام",
    description: "ربات اختصاصی بیزامیز برای ورود کارکنان و اجرای کسب‌وکار",
    availability: "requires_configuration",
    operations: {
      ...NONE,
      identifySender: true,
    },
    limitation: "ربات فعلی برای هویت کارکنان است، نه گفتگوی مشتری؛ دریافت و ارسال پیام مشتری هنوز فعال نیست.",
  },
  instagram: {
    key: "instagram",
    label: "اینستاگرام",
    description: "پیام مستقیم اینستاگرام",
    availability: "unavailable",
    operations: NONE,
    limitation: "بدون دسترسی رسمی و تأییدشدهٔ اینستاگرام غیرفعال است؛ هیچ روش غیررسمی برای خواندن صندوق پیام استفاده نمی‌شود.",
  },
  whatsapp: {
    key: "whatsapp",
    label: "واتساپ",
    description: "گفتگوی واتساپ تجاری",
    availability: "unavailable",
    operations: NONE,
    limitation: "بدون حساب تجاری تأییدشده و API رسمی غیرفعال است.",
  },
  manual: {
    key: "manual",
    label: "ثبت دستی",
    description: "پرسشی که کارمند از تلفن، حضوری یا کانال دیگر دریافت کرده است",
    availability: "ready",
    operations: {
      ...NONE,
      receiveMessages: true,
      identifySender: true,
      logManualInquiry: true,
    },
    limitation: "متن پرسش را کارمند ثبت می‌کند؛ پاسخ در همان کانال اصلی داده می‌شود و این‌جا ارسال نمی‌شود.",
  },
};

export function isChannelKey(value: unknown): value is ChannelKey {
  return typeof value === "string" && (CHANNEL_KEYS as readonly string[]).includes(value);
}

export function channelDefinition(key: ChannelKey): ChannelDefinition {
  return CHANNEL_DEFINITIONS[key];
}

/** Whether this channel can act on this operation. Unknown input is `false`. */
export function channelSupports(key: string, operation: ChannelOperation): boolean {
  if (!isChannelKey(key)) return false;
  return CHANNEL_DEFINITIONS[key].operations[operation];
}

/** The one question the reply composer asks. */
export function channelCanSend(key: string): boolean {
  return channelSupports(key, "sendMessages");
}

/** Channels that can currently hold a conversation in the inbox. */
export function availableChannels(): ChannelDefinition[] {
  return CHANNEL_KEYS.map((key) => CHANNEL_DEFINITIONS[key]).filter(
    (channel) => channel.availability !== "unavailable",
  );
}

/**
 * A channel's honest state for the UI, including the reason. Kept beside the
 * table so a screen never has to invent a sentence about a provider.
 */
export function channelStateLabel(key: ChannelKey): string {
  const channel = CHANNEL_DEFINITIONS[key];
  if (channel.availability === "ready") return "فعال";
  if (channel.availability === "requires_configuration") return "نیازمند تنظیم";
  return "غیرفعال";
}
