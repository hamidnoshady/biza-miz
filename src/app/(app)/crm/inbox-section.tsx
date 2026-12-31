"use client";

/**
 * CRM → صندوق گفتگو (issue #1087).
 *
 * Three regions on a desktop, one column on a phone:
 *
 *  - the conversation list (channel, customer, last line, unread, assignee);
 *  - the conversation itself (timeline, internal notes, staff actions);
 *  - the customer's context (canonical profile, purchase history, open orders,
 *    and the draft-order editor).
 *
 * ## What this screen deliberately does not do
 *
 * There is no reply box. `channelCanSend` is the only question asked before a
 * send control could be drawn, and today no channel answers yes — so the
 * screen shows the channel's own limitation sentence instead of a control that
 * could only fail. When a verified outbound API exists, the registry changes
 * and the composer appears here; the screen invents nothing.
 *
 * ## The draft is not a sale
 *
 * «ساخت پیش‌نویس» stages a proposal priced by the server. The confirmation is a
 * separate, explicit step guarded by `orders.create`: only then does
 * `createOrder` run and stock, payment and accounting effects begin.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowRightIcon,
  CheckIcon,
  InboxIcon,
  Link2Icon,
  MessageSquareIcon,
  PackageIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  EmptyState,
  LoadingSkeleton,
  SectionCard,
  SectionCardSkeleton,
  StatusBadge,
} from "@/app/dashboard/page-chrome";
import { SearchField } from "@/app/dashboard/filters";
import { api, ErrorBox, Field, InfoBox, inputClass } from "@/app/dashboard/ui";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useMoney } from "@/components/money/money-context";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { PERMISSIONS, type Permission } from "@/lib/permissions";
import { canWriteCrmSection } from "@/lib/crm-permissions";
import {
  CHANNEL_DEFINITIONS,
  CHANNEL_KEYS,
  channelCanSend,
  channelDefinition,
  channelStateLabel,
  type ChannelKey,
} from "@/lib/channels/channel-capabilities";
import { INBOX_STATUS_FILTERS, type InboxStatusFilter } from "@/lib/conversations/inbox-filters";
import {
  canonicalOrderStatusLabel,
  canonicalOrderStatusTone,
  conversationStatusLabel,
  conversationStatusTone,
  identityStateLabel,
  identityStateTone,
  proposedOrderStatusLabel,
  proposedOrderStatusTone,
  syncStateLabel,
  syncStateTone,
  type StatusTone,
} from "@/lib/conversations/order-status";
import { JalaliDatePicker } from "@/app/dashboard/jalali-date-picker";
import { crmCustomerHref } from "./crm-routes";
import styles from "./inbox-section.module.css";

interface ConversationSummary {
  id: string;
  location_id: string | null;
  channel: ChannelKey;
  provider_conversation_id: string;
  party_id: string | null;
  party_name: string | null;
  identity_state: string;
  contact_label: string;
  contact_phone: string | null;
  assigned_membership_id: string | null;
  assignee_name: string | null;
  status: string;
  needs_attention: boolean;
  unread_count: number;
  last_event_at: string | null;
  last_preview: string | null;
  source_url: string | null;
  sync_state: string;
  sync_error: string | null;
}

interface ConversationEvent {
  id: string;
  direction: "inbound" | "outbound" | "internal" | "system";
  kind: string;
  occurred_at: string;
  body: string | null;
  actor_name: string | null;
  actor_label: string | null;
  delivery_state: string;
  error: string | null;
}

interface CanonicalOrder {
  id: string;
  order_number: string;
  status: string;
  type: string;
  total: string;
  opened_at: string;
}

interface ProposedOrder {
  id: string;
  status: string;
  fulfillment: string;
  note: string | null;
  delivery_address: string | null;
  lines: { menuItemId: string; name: string; unitPrice: number; quantity: number; lineTotal: number }[];
  preview_subtotal: string;
  preview_discount: string;
  preview_tax: string;
  preview_total: string;
  canonical_order_id: string | null;
  canonical_order_status: string | null;
  canonical_order_number: string | null;
  created_at: string;
}

interface Candidate {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
}

interface ConversationDetail extends ConversationSummary {
  events: ConversationEvent[];
  orders: CanonicalOrder[];
  proposedOrders: ProposedOrder[];
  suggestedCustomers: Candidate[];
}

interface Member {
  id: string;
  name: string;
  role: string;
  isActive: boolean;
}

interface CatalogueItem {
  id: string;
  name: string;
  price: number;
}

const ERROR_LABELS: Record<string, string> = {
  customer_required: "پیش از ساخت سفارش، هویت مشتری باید مشخص شود.",
  no_location: "شعبه‌ای برای ساخت سفارش پیدا نشد.",
  invalid_location: "شعبهٔ انتخاب‌شده معتبر نیست.",
  address_required: "برای ارسال، نشانی تحویل لازم است.",
  item_not_found: "یکی از کالاها در فهرست فعال نیست.",
  item_not_available: "یکی از کالاها در دسترس نیست.",
  price_changed: "قیمت یا موجودی از زمان پیش‌نویس تغییر کرده است؛ پیش‌نویس را دوباره بسازید.",
  cancelled: "این پیش‌نویس لغو شده است.",
  not_found: "گفتگو یا پیش‌نویس پیدا نشد.",
  empty_note: "متن یادداشت خالی است.",
  note_too_long: "یادداشت بلندتر از حد مجاز است.",
  invalid_party: "این مشتری قابل اتصال نیست.",
  invalid_member: "کارمند انتخاب‌شده معتبر نیست.",
  bad_request: "درخواست معتبر نبود.",
  bad_filter: "فیلتر انتخابی معتبر نیست.",
  unauthorized: "نشست شما منقضی شده است.",
  forbidden: "اجازهٔ این کار را ندارید.",
  no_items: "سبد خالی است.",
  invalid_lines: "ردیف‌های سفارش معتبر نیستند.",
};

function errorLabel(code: string | undefined | null): string {
  if (!code) return "انجام این کار ممکن نشد.";
  return ERROR_LABELS[code] ?? code;
}

function toneFor(tone: StatusTone): "active" | "positive" | "neutral" | "danger" {
  return tone;
}

function jalaliStamp(value: string | null): string {
  if (!value) return "—";
  return toPersianDigits(formatJalali(value, { withTime: true }));
}

const CHANNEL_ICON_TONE: Record<ChannelKey, string> = {
  woocommerce: "bg-muted text-foreground",
  cms_store: "bg-muted text-foreground",
  telegram: "bg-muted text-foreground",
  instagram: "bg-muted text-muted-foreground",
  whatsapp: "bg-muted text-muted-foreground",
  manual: "bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-100",
};

export function InboxSection({ permissions }: { permissions?: readonly string[] }) {
  const held = useMemo(() => new Set(permissions ?? []) as ReadonlySet<Permission>, [permissions]);
  const canWrite = canWriteCrmSection(held, "inbox");
  const canConfirm = held.has(PERMISSIONS.ordersCreate);

  const [status, setStatus] = useState<InboxStatusFilter>("all");
  const [channel, setChannel] = useState<string>("");
  const [member, setMember] = useState<string>("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [syncFailure, setSyncFailure] = useState(false);
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [page, setPage] = useState(1);

  const [rows, setRows] = useState<ConversationSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [members, setMembers] = useState<Member[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [note, setNote] = useState("");
  const noteKey = useRef<string>(crypto.randomUUID());

  const [customerQuery, setCustomerQuery] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]);

  const [activeLocationId, setActiveLocationId] = useState<string | null>(null);
  const [draftOpen, setDraftOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<ProposedOrder | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    setPage(1);
  }, [status, channel, member, from, to, syncFailure, debouncedQ]);

  const loadList = useCallback(async () => {
    setListLoading(true);
    setListError(null);
    const params = new URLSearchParams({ status, page: String(page) });
    if (channel) params.set("channel", channel);
    if (member) params.set("member", member);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (debouncedQ) params.set("q", debouncedQ);
    if (syncFailure) params.set("sync", "failed");

    const result = await api<{
      conversations?: ConversationSummary[];
      total?: number;
      pageSize?: number;
      members?: Member[];
      error?: string;
    }>(`/api/crm/inbox?${params.toString()}`);
    setListLoading(false);
    if (!result.ok) {
      setListError(errorLabel(result.data?.error));
      setRows([]);
      return;
    }
    setRows(result.data.conversations ?? []);
    setTotal(result.data.total ?? 0);
    setPageSize(result.data.pageSize ?? 20);
    setMembers(result.data.members ?? []);
  }, [status, channel, member, from, to, syncFailure, debouncedQ, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void (async () => {
      const result = await api<{ active?: { id: string } | null }>("/api/locations/active");
      if (result.ok) setActiveLocationId(result.data.active?.id ?? null);
    })();
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    setDetailLoading(true);
    setDetailError(null);
    const result = await api<{ conversation?: ConversationDetail; error?: string }>(
      `/api/crm/inbox/${id}`,
    );
    setDetailLoading(false);
    if (!result.ok || !result.data.conversation) {
      setDetail(null);
      setDetailError(errorLabel(result.data?.error));
      return;
    }
    setDetail(result.data.conversation);
  }, []);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const selectConversation = useCallback(
    async (conversation: ConversationSummary) => {
      setSelectedId(conversation.id);
      setActionError(null);
      setCandidates([]);
      setCustomerQuery("");
      if (conversation.unread_count > 0 && canWrite) {
        await api(`/api/crm/inbox/${conversation.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "read" }),
        });
        void loadList();
      }
    },
    [canWrite, loadList],
  );

  const refresh = useCallback(async () => {
    await loadList();
    if (selectedId) await loadDetail(selectedId);
  }, [loadList, loadDetail, selectedId]);

  const applyAction = useCallback(
    async (body: Record<string, unknown>) => {
      if (!selectedId) return;
      setBusy(true);
      setActionError(null);
      const result = await api<{ error?: string }>(`/api/crm/inbox/${selectedId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      setBusy(false);
      if (!result.ok) {
        setActionError(errorLabel(result.data?.error));
        return;
      }
      await refresh();
    },
    [selectedId, refresh],
  );

  const submitNote = useCallback(async () => {
    if (!selectedId || !note.trim()) return;
    setBusy(true);
    setActionError(null);
    const result = await api<{ error?: string }>(`/api/crm/inbox/${selectedId}/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body: note, idempotencyKey: noteKey.current }),
    });
    setBusy(false);
    if (!result.ok) {
      setActionError(errorLabel(result.data?.error));
      return;
    }
    setNote("");
    noteKey.current = crypto.randomUUID();
    await refresh();
  }, [selectedId, note, refresh]);

  const searchCustomers = useCallback(async () => {
    const term = customerQuery.trim();
    if (!term) return;
    const result = await api<{ customers?: Candidate[]; error?: string }>(
      `/api/crm/inbox/customers?q=${encodeURIComponent(term)}`,
    );
    setCandidates(result.ok ? result.data.customers ?? [] : []);
    if (!result.ok) setActionError(errorLabel(result.data?.error));
  }, [customerQuery]);

  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-300">ارتباط با مشتری</p>
          <h2 className="mt-1 text-lg font-bold text-foreground">صندوق گفتگو</h2>
          <p className="mt-1 max-w-3xl text-xs leading-6 text-muted-foreground">
            پرسش‌های مشتریان از کانال‌های متصل، هویت مشتری، یادداشت داخلی و تبدیل پرسش به سفارش —
            بدون جابه‌جایی بین چند برنامه.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={() => void refresh()} disabled={listLoading}>
          <RefreshCwIcon aria-hidden="true" />
          به‌روزرسانی
        </Button>
      </div>

      <div className="space-y-3">
        <div className="v18-surface-root">
          <div className="v19-filter-row" role="group" data-tour-id="page.filters" aria-label="فیلتر وضعیت گفتگو">
            {INBOX_STATUS_FILTERS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={`v19-filter-chip ${styles.filterChip}`}
                aria-pressed={status === entry.key}
                onClick={() => setStatus(entry.key)}
                title={entry.description}
              >
                {status === entry.key ? <CheckIcon size={14} aria-hidden="true" /> : null}
                {entry.label}
              </button>
            ))}
            <button
              type="button"
              className={`v19-filter-chip ${styles.filterChip}`}
              aria-pressed={syncFailure}
              onClick={() => setSyncFailure((value) => !value)}
            >
              {syncFailure ? <CheckIcon size={14} aria-hidden="true" /> : null}
              خطای همگام‌سازی
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <SearchField
            value={q}
            onChange={setQ}
            label="جست‌وجوی گفتگو"
            placeholder="نام، متن آخرین پیام یا شناسهٔ کانال"
            className="min-w-56 flex-1"
          />
          <select
            aria-label="فیلتر کانال"
            className={`${inputClass} min-h-10 w-auto`}
            value={channel}
            onChange={(event) => setChannel(event.target.value)}
          >
            <option value="">همهٔ کانال‌ها</option>
            {CHANNEL_KEYS.map((key) => (
              <option key={key} value={key}>
                {CHANNEL_DEFINITIONS[key].label}
              </option>
            ))}
          </select>
          <select
            aria-label="فیلتر کارمند"
            className={`${inputClass} min-h-10 w-auto`}
            value={member}
            onChange={(event) => setMember(event.target.value)}
          >
            <option value="">همهٔ کارکنان</option>
            {members.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
          <div className="w-40">
            <JalaliDatePicker
              value={from}
              onChange={setFrom}
              ariaLabel="از تاریخ"
              placeholder="از تاریخ"
            />
          </div>
          <div className="w-40">
            <JalaliDatePicker
              value={to}
              onChange={setTo}
              ariaLabel="تا تاریخ"
              placeholder="تا تاریخ"
            />
          </div>
        </div>
      </div>

      {listError ? <ErrorBox>{listError}</ErrorBox> : null}

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)_minmax(0,19rem)]">
        {/* Conversation list — first in RTL, so it takes the start side. */}
        <div className={`min-w-0 ${selectedId ? "hidden lg:block" : ""}`}>
          <SectionCard
            title={`گفتگوها (${toPersianDigits(String(total))})`}
            description="تازه‌ترین فعالیت، خوانده‌نشده‌ها و نیازمند توجه"
            flush
          >
            {listLoading ? (
              <div className="p-4">
                <LoadingSkeleton rows={5} label="در حال بارگذاری گفتگوها" />
              </div>
            ) : rows.length === 0 ? (
              <EmptyState icon={InboxIcon} title="گفتگویی با این فیلتر نیست">
                با کانال یا وضعیت دیگری جست‌وجو کنید. گفتگوی تازه وقتی رویدادی از کانال متصل برسد
                ساخته می‌شود.
              </EmptyState>
            ) : (
              <ul className="max-h-[70vh] divide-y divide-border/70 overflow-y-auto">
                {rows.map((row) => {
                  const definition = channelDefinition(row.channel);
                  const selected = row.id === selectedId;
                  return (
                    <li key={row.id}>
                      <button
                        type="button"
                        aria-current={selected ? "true" : undefined}
                        onClick={() => void selectConversation(row)}
                        className={`flex w-full min-w-0 flex-col gap-2 px-4 py-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/50 ${
                          selected ? "bg-amber-50 dark:bg-amber-500/10" : "hover:bg-muted"
                        }`}
                      >
                        <span className="flex min-w-0 items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-foreground">
                            {row.party_name ?? (row.contact_label || "مشتری ناشناس")}
                          </span>
                          {row.unread_count > 0 ? (
                            <span className="shrink-0 rounded-full bg-amber-100 px-2 text-xs font-bold text-amber-950 dark:bg-amber-500/20 dark:text-amber-100">
                              {toPersianDigits(String(row.unread_count))}
                            </span>
                          ) : null}
                        </span>
                        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] ${CHANNEL_ICON_TONE[row.channel]}`}
                          >
                            {definition.label}
                          </span>
                          <span>{conversationStatusLabel(row.status)}</span>
                          {row.sync_state !== "live" ? (
                            <StatusBadge tone={toneFor(syncStateTone(row.sync_state))}>
                              {syncStateLabel(row.sync_state)}
                            </StatusBadge>
                          ) : null}
                        </span>
                        <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">
                          {row.last_preview ?? "بدون متن"}
                        </span>
                        <span className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                          <span>{jalaliStamp(row.last_event_at)}</span>
                          <span>{row.assignee_name ?? "سپرده‌نشده"}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            {pageCount > 1 ? (
              <div className="flex items-center justify-between gap-2 border-t border-border/70 px-4 py-3 text-xs text-muted-foreground">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page <= 1}
                  onClick={() => setPage((value) => Math.max(1, value - 1))}
                >
                  قبلی
                </Button>
                <span>
                  صفحهٔ {toPersianDigits(String(page))} از {toPersianDigits(String(pageCount))}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={page >= pageCount}
                  onClick={() => setPage((value) => value + 1)}
                >
                  بعدی
                </Button>
              </div>
            ) : null}
          </SectionCard>
        </div>

        {/* Conversation */}
        <div className={`min-w-0 ${!selectedId ? "hidden lg:block" : ""}`}>
          {!selectedId ? (
            <SectionCard title="گفتگو">
              <EmptyState icon={MessageSquareIcon} title="یک گفتگو را انتخاب کنید">
                فهرست سمت راست را باز کنید تا پیام‌ها، هویت مشتری و گزینهٔ ساخت سفارش را ببینید.
              </EmptyState>
            </SectionCard>
          ) : detailLoading && !detail ? (
            <SectionCardSkeleton />
          ) : detailError ? (
            <SectionCard title="گفتگو">
              <ErrorBox>{detailError}</ErrorBox>
            </SectionCard>
          ) : detail ? (
            <ConversationPanel
              conversation={detail}
              members={members}
              canWrite={canWrite}
              busy={busy}
              actionError={actionError}
              note={note}
              setNote={setNote}
              submitNote={() => void submitNote()}
              onBack={() => setSelectedId(null)}
              onAction={(body) => void applyAction(body)}
              onRefresh={() => void refresh()}
            />
          ) : null}
        </div>

        {/* Customer context */}
        <div className={`min-w-0 ${!selectedId ? "hidden lg:block" : ""}`}>
          {detail ? (
            <ContextPanel
              conversation={detail}
              canWrite={canWrite}
              canConfirm={canConfirm}
              busy={busy}
              customerQuery={customerQuery}
              setCustomerQuery={setCustomerQuery}
              candidates={candidates}
              onSearchCustomers={() => void searchCustomers()}
              onLink={(partyId) => void applyAction({ action: "link_party", partyId })}
              onNewDraft={() => setDraftOpen(true)}
              onConfirm={(proposal) => setPendingConfirm(proposal)}
            />
          ) : (
            <SectionCard title="پروندهٔ مشتری">
              <p className="text-xs leading-6 text-muted-foreground">
                با انتخاب یک گفتگو، مشخصات مشتری، سابقهٔ خرید و سفارش‌های باز او این‌جا دیده می‌شود.
              </p>
            </SectionCard>
          )}
        </div>
      </div>

      {detail && draftOpen ? (
        <DraftDialog
          open={draftOpen}
          onOpenChange={setDraftOpen}
          conversation={detail}
          locationId={detail.location_id ?? activeLocationId}
          onCreated={async () => {
            setDraftOpen(false);
            await refresh();
          }}
          onError={setActionError}
        />
      ) : null}

      {pendingConfirm ? (
        <ConfirmDialog
          proposal={pendingConfirm}
          canConfirm={canConfirm}
          onClose={() => setPendingConfirm(null)}
          onConfirmed={async () => {
            setPendingConfirm(null);
            await refresh();
          }}
          onError={setActionError}
        />
      ) : null}

      {actionError && !detailError ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {actionError}
        </p>
      ) : null}
    </div>
  );
}

function ConversationPanel({
  conversation,
  members,
  canWrite,
  busy,
  actionError,
  note,
  setNote,
  submitNote,
  onBack,
  onAction,
  onRefresh,
}: {
  conversation: ConversationDetail;
  members: Member[];
  canWrite: boolean;
  busy: boolean;
  actionError: string | null;
  note: string;
  setNote: (value: string) => void;
  submitNote: () => void;
  onBack: () => void;
  onAction: (body: Record<string, unknown>) => void;
  onRefresh: () => void;
}) {
  const definition = channelDefinition(conversation.channel);
  const canSend = channelCanSend(conversation.channel);

  return (
    <SectionCard
      title={
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1 text-muted-foreground hover:bg-muted lg:hidden"
            aria-label="بازگشت به فهرست گفتگوها"
          >
            <ArrowRightIcon className="size-4" aria-hidden="true" />
          </button>
          <span className="truncate">
            {conversation.party_name ?? (conversation.contact_label || "مشتری ناشناس")}
          </span>
          <StatusBadge tone={toneFor(conversationStatusTone(conversation.status))}>
            {conversationStatusLabel(conversation.status)}
          </StatusBadge>
          <StatusBadge tone={toneFor(syncStateTone(conversation.sync_state))}>
            {syncStateLabel(conversation.sync_state)}
          </StatusBadge>
        </span>
      }
      description={
        <span className="flex flex-wrap items-center gap-2">
          <span>{definition.label}</span>
          <span aria-hidden="true">·</span>
          <span>{channelStateLabel(conversation.channel)}</span>
          {conversation.source_url ? (
            <>
              <span aria-hidden="true">·</span>
              <a
                className="underline underline-offset-4 hover:text-foreground"
                href={conversation.source_url}
                target="_blank"
                rel="noreferrer"
              >
                مشاهدهٔ منبع در کانال
              </a>
            </>
          ) : null}
        </span>
      }
      actions={
        canWrite ? (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="سپردن گفتگو به کارمند"
              className={`${inputClass} min-h-9 w-auto py-1`}
              value={conversation.assigned_membership_id ?? ""}
              disabled={busy}
              onChange={(event) => onAction({ action: "assign", memberId: event.target.value || null })}
            >
              <option value="">سپرده‌نشده</option>
              {members
                .filter((entry) => entry.isActive)
                .map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
            </select>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onAction({ action: "status", status: conversation.status === "resolved" ? "open" : "resolved" })}
            >
              {conversation.status === "resolved" ? "بازگشایی" : "حل شد"}
            </Button>
          </div>
        ) : null
      }
      footer={
        <span className="flex flex-wrap items-center justify-between gap-2">
          <span>{definition.limitation}</span>
          <Button type="button" variant="ghost" size="sm" onClick={onRefresh}>
            <RefreshCwIcon aria-hidden="true" />
            تازه‌سازی
          </Button>
        </span>
      }
    >
      <div className="space-y-3">
        {actionError ? <ErrorBox>{actionError}</ErrorBox> : null}
        {conversation.sync_error ? (
          <InfoBox>خطای همگام‌سازی کانال: {conversation.sync_error}</InfoBox>
        ) : null}

        <ol className="max-h-[52vh] space-y-3 overflow-y-auto pe-1">
          {conversation.events.length === 0 ? (
            <li>
              <EmptyState>هنوز رویدادی ثبت نشده است.</EmptyState>
            </li>
          ) : (
            conversation.events.map((event) => <TimelineEvent key={event.id} event={event} />)
          )}
        </ol>

        {canWrite ? (
          <div className="space-y-2 border-t border-border/70 pt-3">
            <Field label="یادداشت داخلی" hint="فقط برای همکاران؛ برای مشتری ارسال نمی‌شود.">
              <textarea
                className={`${inputClass} min-h-24`}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="مثلاً: مشتری گفت تا ساعت ۱۸ منتظر تماس است."
                maxLength={2000}
              />
            </Field>
            <div className="flex justify-end">
              <Button type="button" onClick={submitNote} disabled={busy || !note.trim()}>
                <PlusIcon aria-hidden="true" />
                ثبت یادداشت
              </Button>
            </div>
          </div>
        ) : null}

        {/* A send control exists only where the channel says it can send. */}
        {canSend ? (
          <div className="border-t border-border/70 pt-3">
            <Button type="button" disabled>
              <SendIcon aria-hidden="true" />
              ارسال پاسخ
            </Button>
          </div>
        ) : null}
      </div>
    </SectionCard>
  );
}

function TimelineEvent({ event }: { event: ConversationEvent }) {
  if (event.kind === "note") {
    return (
      <li className="rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 dark:border-amber-500/30 dark:bg-amber-500/10">
        <p className="text-xs font-semibold text-amber-900 dark:text-amber-100">یادداشت داخلی</p>
        <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-foreground">{event.body}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">
          {event.actor_name ?? event.actor_label ?? "همکار"} · {jalaliStamp(event.occurred_at)}
        </p>
      </li>
    );
  }

  if (event.kind === "identity" || event.kind === "assignment" || event.kind === "status") {
    return (
      <li className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/60 px-3 py-1.5 text-[11px] text-muted-foreground">
        <CheckIcon className="size-3" aria-hidden="true" />
        <span>{event.body}</span>
        <span aria-hidden="true">·</span>
        <span>{jalaliStamp(event.occurred_at)}</span>
      </li>
    );
  }

  const inbound = event.direction === "inbound";
  return (
    <li className={`flex ${inbound ? "justify-start" : "justify-end"}`}>
      <div
        className={`max-w-[85%] rounded-xl border px-3 py-2 ${
          inbound
            ? "border-border/80 bg-card"
            : "border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10"
        }`}
      >
        <p className="flex items-center gap-1 text-[11px] font-semibold text-muted-foreground">
          {event.kind === "order" ? <PackageIcon className="size-3" aria-hidden="true" /> : null}
          {event.kind === "order" ? "رویداد سفارش" : inbound ? "دریافتی" : "خروجی"}
          <span aria-hidden="true">·</span>
          <span>{jalaliStamp(event.occurred_at)}</span>
        </p>
        <p className="mt-1 whitespace-pre-wrap text-sm leading-6 text-foreground">{event.body ?? "—"}</p>
        {event.delivery_state === "failed" ? (
          <p className="mt-1 text-[11px] font-medium text-destructive">
            تحویل ناموفق{event.error ? `: ${event.error}` : ""}
          </p>
        ) : null}
      </div>
    </li>
  );
}

function ContextPanel({
  conversation,
  canWrite,
  canConfirm,
  busy,
  customerQuery,
  setCustomerQuery,
  candidates,
  onSearchCustomers,
  onLink,
  onNewDraft,
  onConfirm,
}: {
  conversation: ConversationDetail;
  canWrite: boolean;
  canConfirm: boolean;
  busy: boolean;
  customerQuery: string;
  setCustomerQuery: (value: string) => void;
  candidates: Candidate[];
  onSearchCustomers: () => void;
  onLink: (partyId: string) => void;
  onNewDraft: () => void;
  onConfirm: (proposal: ProposedOrder) => void;
}) {
  const money = useMoney();
  const matched = conversation.identity_state === "matched" && Boolean(conversation.party_id);
  const openOrders = conversation.orders.filter((order) => order.status === "open");
  const openDrafts = conversation.proposedOrders.filter((proposal) => proposal.status === "draft");

  return (
    <div className="space-y-4">
      <SectionCard title="پروندهٔ مشتری">
        <dl className="space-y-2 text-xs">
          <div className="flex items-start justify-between gap-2">
            <dt className="text-muted-foreground">هویت</dt>
            <dd>
              <StatusBadge tone={toneFor(identityStateTone(conversation.identity_state))}>
                {identityStateLabel(conversation.identity_state)}
              </StatusBadge>
            </dd>
          </div>
          <div className="flex items-start justify-between gap-2">
            <dt className="text-muted-foreground">مشتری</dt>
            <dd className="min-w-0 text-end font-medium text-foreground">
              {conversation.party_id ? (
                <Link className="underline underline-offset-4" href={crmCustomerHref(conversation.party_id)}>
                  {conversation.party_name ?? "پروندهٔ مشتری"}
                </Link>
              ) : (
                <span>{conversation.contact_label || "شناسایی نشده"}</span>
              )}
            </dd>
          </div>
          {conversation.contact_phone ? (
            <div className="flex items-start justify-between gap-2">
              <dt className="text-muted-foreground">تلفن کانال</dt>
              <dd dir="ltr" className="font-medium text-foreground">
                {toPersianDigits(conversation.contact_phone)}
              </dd>
            </div>
          ) : null}
        </dl>

        {!matched && canWrite ? (
          <div className="mt-3 space-y-2 border-t border-border/70 pt-3">
            <p className="text-xs leading-6 text-muted-foreground">
              اتصال به مشتری فقط با تأیید شما انجام می‌شود و هیچ پرونده‌ای خودکار ادغام نمی‌شود.
            </p>
            {conversation.suggestedCustomers.length > 0 ? (
              <ul className="space-y-1.5">
                {conversation.suggestedCustomers.map((candidate) => (
                  <li key={candidate.id} className="rounded-lg border border-border/70 p-2">
                    <p className="text-xs font-semibold text-foreground">{candidate.name}</p>
                    <p className="mt-0.5 flex flex-wrap gap-2 text-[11px] text-muted-foreground">
                      {candidate.phone ? <span dir="ltr">{toPersianDigits(candidate.phone)}</span> : null}
                      {candidate.email ? <span dir="ltr">{candidate.email}</span> : null}
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="mt-2"
                      disabled={busy}
                      onClick={() => onLink(candidate.id)}
                    >
                      <Link2Icon aria-hidden="true" />
                      اتصال به این مشتری
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex items-end gap-2">
              <SearchField
                value={customerQuery}
                onChange={setCustomerQuery}
                label="جست‌وجوی مشتری برای اتصال"
                placeholder="نام یا تلفن مشتری"
                className="flex-1"
              />
              <Button type="button" variant="outline" onClick={onSearchCustomers} disabled={!customerQuery.trim()}>
                جست‌وجو
              </Button>
            </div>
            {candidates.length > 0 ? (
              <ul className="space-y-1.5">
                {candidates.map((candidate) => (
                  <li
                    key={candidate.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/70 p-2"
                  >
                    <span className="min-w-0 text-xs font-medium text-foreground">{candidate.name}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onLink(candidate.id)}
                    >
                      اتصال
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </SectionCard>

      <SectionCard title="سفارش‌ها" description="سفارش‌های باز و خریدهای پیشین این مشتری">
        {openOrders.length > 0 ? (
          <ul className="mb-3 space-y-1.5">
            {openOrders.map((order) => (
              <li key={order.id} className="flex items-center justify-between gap-2 text-xs">
                <Link
                  className="font-medium underline underline-offset-4"
                  href={`/accounting/orders?order=${order.id}`}
                >
                  سفارش #{toPersianDigits(order.order_number)}
                </Link>
                <span className="flex items-center gap-2">
                  <span className="text-muted-foreground">{money.formatText(order.total)}</span>
                  <StatusBadge tone={toneFor(canonicalOrderStatusTone(order.status))}>
                    {canonicalOrderStatusLabel(order.status)}
                  </StatusBadge>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">سفارش بازی ندارد.</p>
        )}

        {conversation.orders.length > 0 ? (
          <div className="space-y-1.5 border-t border-border/70 pt-3">
            <p className="text-[11px] font-semibold text-muted-foreground">آخرین خریدها</p>
            {conversation.orders.slice(0, 4).map((order) => (
              <div key={order.id} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-muted-foreground">
                  {jalaliStamp(order.opened_at)} · #{toPersianDigits(order.order_number)}
                </span>
                <span className="text-foreground">{money.formatText(order.total)}</span>
              </div>
            ))}
          </div>
        ) : null}
      </SectionCard>

      <SectionCard
        title="پیشنویس سفارش"
        description="پیش‌نویس هیچ اثر انبار و حسابداری ندارد؛ فقط تأیید شما سفارش واقعی می‌سازد."
        actions={
          canWrite ? (
            <Button type="button" size="sm" onClick={onNewDraft} disabled={!matched}>
              <PlusIcon aria-hidden="true" />
              ساخت پیش‌نویس
            </Button>
          ) : null
        }
      >
        {!matched ? (
          <p className="text-xs leading-6 text-muted-foreground">
            برای ساخت سفارش، اول هویت مشتری را مشخص کنید.
          </p>
        ) : openDrafts.length === 0 ? (
          <p className="text-xs text-muted-foreground">پیش‌نویس بازی ندارد.</p>
        ) : (
          <ul className="space-y-2">
            {openDrafts.map((proposal) => (
              <li key={proposal.id} className="rounded-lg border border-border/70 p-2">
                <p className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-foreground">
                    مبلغ برآوردی: {money.formatText(proposal.preview_total)}
                  </span>
                  <StatusBadge tone={toneFor(proposedOrderStatusTone(proposal.status))}>
                    {proposedOrderStatusLabel(proposal.status)}
                  </StatusBadge>
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {toPersianDigits(String(Array.isArray(proposal.lines) ? proposal.lines.length : 0))} قلم ·{" "}
                  {proposal.fulfillment === "delivery" ? "ارسال" : "تحویل حضوری"}
                </p>
                {Number(proposal.preview_discount) > 0 ? (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    تخفیف خودکار: {money.formatText(proposal.preview_discount)}
                  </p>
                ) : null}
                <Button
                  type="button"
                  size="sm"
                  className="mt-2"
                  disabled={!canConfirm || busy}
                  onClick={() => onConfirm(proposal)}
                >
                  بررسی و ثبت نهایی
                </Button>
                {!canConfirm ? (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    «ثبت سفارش» به مجوز فروش نیاز دارد.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}

        {conversation.proposedOrders.some((proposal) => proposal.status === "confirmed") ? (
          <div className="mt-3 space-y-1.5 border-t border-border/70 pt-3">
            <p className="text-[11px] font-semibold text-muted-foreground">ثبت‌شده‌ها</p>
            {conversation.proposedOrders
              .filter((proposal) => proposal.status === "confirmed")
              .map((proposal) => (
                <div key={proposal.id} className="flex items-center justify-between gap-2 text-[11px]">
                  {proposal.canonical_order_id ? (
                    <Link
                      className="font-medium underline underline-offset-4"
                      href={`/accounting/orders?order=${proposal.canonical_order_id}`}
                    >
                      سفارش #{toPersianDigits(proposal.canonical_order_number ?? "—")}
                    </Link>
                  ) : (
                    <span className="text-muted-foreground">سفارش ثبت‌شده</span>
                  )}
                  <StatusBadge tone={toneFor(canonicalOrderStatusTone(proposal.canonical_order_status ?? ""))}>
                    {canonicalOrderStatusLabel(proposal.canonical_order_status ?? "")}
                  </StatusBadge>
                </div>
              ))}
          </div>
        ) : null}
      </SectionCard>
    </div>
  );
}

function DraftDialog({
  open,
  onOpenChange,
  conversation,
  locationId,
  onCreated,
  onError,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversation: ConversationDetail;
  locationId: string | null;
  onCreated: () => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const money = useMoney();
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<CatalogueItem[]>([]);
  const [lines, setLines] = useState<{ menuItemId: string; name: string; price: number; quantity: number }[]>([]);
  const [fulfillment, setFulfillment] = useState<"pickup" | "delivery">("pickup");
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const clientKey = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (!open || !locationId) return;
    void (async () => {
      const result = await api<{ items?: CatalogueItem[]; error?: string }>(
        `/api/crm/inbox/menu-items?locationId=${encodeURIComponent(locationId)}${
          search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ""
        }`,
      );
      if (result.ok) setItems(result.data.items ?? []);
      else setError(errorLabel(result.data?.error));
    })();
  }, [open, locationId, search]);

  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);

  const addItem = (item: CatalogueItem) => {
    setLines((current) => {
      const existing = current.find((line) => line.menuItemId === item.id);
      if (existing) {
        return current.map((line) =>
          line.menuItemId === item.id ? { ...line, quantity: Math.min(99, line.quantity + 1) } : line,
        );
      }
      return [...current, { menuItemId: item.id, name: item.name, price: item.price, quantity: 1 }];
    });
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    onError(null);
    const result = await api<{ error?: string }>(`/api/crm/inbox/${conversation.id}/proposed-orders`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientKey: clientKey.current,
        lines: lines.map((line) => ({ menuItemId: line.menuItemId, quantity: line.quantity })),
        fulfillment,
        deliveryAddress: fulfillment === "delivery" ? address : null,
        note: note.trim() || null,
        locationId,
      }),
    });
    setBusy(false);
    if (!result.ok) {
      setError(errorLabel(result.data?.error));
      return;
    }
    clientKey.current = crypto.randomUUID();
    setLines([]);
    setNote("");
    setAddress("");
    await onCreated();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>پیش‌نویس سفارش برای {conversation.party_name ?? "مشتری"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {error ? <ErrorBox>{error}</ErrorBox> : null}
          <InfoBox>
            این پیش‌نویس قیمت‌ها را از فهرست رسمی می‌خواند و هیچ انبار، پرداخت یا سند حسابداری ایجاد
            نمی‌کند. ثبت نهایی در مرحلهٔ بعد و با تأیید شما انجام می‌شود.
          </InfoBox>

          <Field label="جست‌وجوی کالا" hint="فقط کالاهای فعال همین شعبه.">
            <SearchField
              value={search}
              onChange={setSearch}
              label="جست‌وجوی کالا"
              placeholder="نام کالا"
            />
          </Field>

          <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border/70 p-2">
            {items.length === 0 ? (
              <li className="p-2 text-xs text-muted-foreground">کالایی پیدا نشد.</li>
            ) : (
              items.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate">{item.name}</span>
                  <span className="flex items-center gap-2">
                    <span className="text-muted-foreground">{money.format(item.price)}</span>
                    <Button type="button" size="xs" variant="outline" onClick={() => addItem(item)}>
                      افزودن
                    </Button>
                  </span>
                </li>
              ))
            )}
          </ul>

          {lines.length > 0 ? (
            <ul className="space-y-1.5">
              {lines.map((line) => (
                <li key={line.menuItemId} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate font-medium">{line.name}</span>
                  <span className="flex items-center gap-2">
                    <PersianNumberInput
                      min={1}
                      max={99}
                      grouping={false}
                      aria-label={`تعداد ${line.name}`}
                      className={`${inputClass} w-16`}
                      value={line.quantity}
                      onChange={(event) =>
                        setLines((current) =>
                          current.map((entry) =>
                            entry.menuItemId === line.menuItemId
                              ? {
                                  ...entry,
                                  quantity: Math.max(
                                    1,
                                    Math.min(99, Number(event.target.value) || 1),
                                  ),
                                }
                              : entry,
                          ),
                        )
                      }
                    />
                    <span className="w-24 text-end text-muted-foreground">
                      {money.format(line.price * line.quantity)}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setLines((current) => current.filter((entry) => entry.menuItemId !== line.menuItemId))
                      }
                    >
                      حذف
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">سبد خالی است.</p>
          )}

          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-2 text-xs">
              <input
                type="radio"
                name="fulfillment"
                checked={fulfillment === "pickup"}
                onChange={() => setFulfillment("pickup")}
              />
              تحویل حضوری
            </label>
            <label className="flex items-center gap-2 text-xs">
              <input
                type="radio"
                name="fulfillment"
                checked={fulfillment === "delivery"}
                onChange={() => setFulfillment("delivery")}
              />
              ارسال
            </label>
          </div>

          {fulfillment === "delivery" ? (
            <Field label="نشانی تحویل">
              <input
                className={inputClass}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="نشانی کامل"
              />
            </Field>
          ) : null}

          <Field label="یادداشت سفارش">
            <textarea
              className={`${inputClass} min-h-20`}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              maxLength={500}
              placeholder="مثلاً: بدون سس، تحویل تا ساعت ۲۰"
            />
          </Field>

          <p className="flex items-center justify-between text-sm font-semibold">
            <span>جمع اقلام پیش از تخفیف و مالیات</span>
            <span>{money.format(subtotal)}</span>
          </p>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            انصراف
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={busy || lines.length === 0}>
            ساخت پیش‌نویس
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDialog({
  proposal,
  canConfirm,
  onClose,
  onConfirmed,
  onError,
}: {
  proposal: ProposedOrder;
  canConfirm: boolean;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
  onError: (message: string | null) => void;
}) {
  const money = useMoney();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    onError(null);
    const result = await api<{ error?: string; orderNumber?: number }>(
      `/api/crm/inbox/proposed-orders/${proposal.id}/confirm`,
      { method: "POST" },
    );
    setBusy(false);
    if (!result.ok) {
      setError(errorLabel(result.data?.error));
      return;
    }
    await onConfirmed();
  };

  return (
    <Dialog open onOpenChange={(next) => (!next ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>بازبینی و ثبت نهایی سفارش</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          {error ? <ErrorBox>{error}</ErrorBox> : null}
          <InfoBox>
            با تأیید، سفارش واقعی ساخته می‌شود و اثرهای انبار و حسابداری طبق چرخهٔ رسمی سفارش آغاز
            می‌شود. قیمت دوباره از فهرست خوانده می‌شود؛ اگر تغییر کرده باشد، تأیید متوقف می‌شود.
            تخفیف و مالیات هم در زمان ثبت دوباره محاسبه می‌شوند.
          </InfoBox>
          <ul className="divide-y divide-border/70 rounded-lg border border-border/70">
            {Array.isArray(proposal.lines)
              ? proposal.lines.map((line) => (
                  <li key={line.menuItemId} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span className="min-w-0 truncate">
                      {line.name} × {toPersianDigits(String(line.quantity))}
                    </span>
                    <span className="text-muted-foreground">{money.format(line.lineTotal)}</span>
                  </li>
                ))
              : null}
          </ul>
          <dl className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <dt>جمع اقلام</dt>
              <dd>{money.formatText(proposal.preview_subtotal)}</dd>
            </div>
            {Number(proposal.preview_discount) > 0 ? (
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <dt>تخفیف خودکار</dt>
                <dd>{money.formatText(proposal.preview_discount)}</dd>
              </div>
            ) : null}
            {Number(proposal.preview_tax) > 0 ? (
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <dt>مالیات</dt>
                <dd>{money.formatText(proposal.preview_tax)}</dd>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-2 text-sm font-semibold">
              <dt>مبلغ قابل پرداخت برآوردی</dt>
              <dd>{money.formatText(proposal.preview_total)}</dd>
            </div>
          </dl>
          {proposal.note ? (
            <p className="text-xs leading-6 text-muted-foreground">یادداشت: {proposal.note}</p>
          ) : null}
          {proposal.fulfillment === "delivery" ? (
            <p className="text-xs leading-6 text-muted-foreground">
              ارسال به: {proposal.delivery_address ?? "—"}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            انصراف
          </Button>
          <Button type="button" onClick={() => void confirm()} disabled={!canConfirm || busy}>
            <CheckIcon aria-hidden="true" />
            تأیید و ثبت سفارش
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
