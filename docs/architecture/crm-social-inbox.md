# CRM conversation inbox and order intake (GitHub #1087 / Linear ESH-105)

The inbox is a CRM section at `/crm/inbox`. It is a **reading** of events from
supported channels, joined to the platform's existing records — never a second
customer, order or accounting store.

## Ownership

| Thing | Owner | Where |
|---|---|---|
| Customer identity, relationship history, consent | CRM | `parties`, `crm_external_profiles`, `crm_service` |
| Provider connection, source order identity | Website Management | `integration_connections`, `integration_webhook_events`, `cms_store_order_inbox` |
| Native sale, stock, posted financial effects | POS / Accounting | `orders`, `order_items`, ledger services |
| Outbound campaigns | Growth & Marketing | campaign services (#901) |
| Conversation, its events, a *proposed* order | CRM (this feature) | `crm_conversations`, `crm_conversation_events`, `crm_proposed_orders` |

A conversation's `party_id` points at the canonical `parties` row. Its
`canonical_order_id` (on a confirmed proposal) points at the canonical `orders`
row. There is no competing identity or order table.

## Channel capabilities

`src/lib/channels/channel-capabilities.ts` is the single contract. The UI, the
API and the tests read it; nobody restates "this channel can reply" in a screen.

| Channel | Inbound messages | Send | Order events | State today |
|---|---|---|---|---|
| `woocommerce` | no | no | **yes** | ready — signed webhooks, idempotent ingest, `crm_external_profiles` identity |
| `cms_store` | no | no | yes | requires the store connection to be configured |
| `telegram` | no | no | no | requires configuration — the shipped bot is staff identity (#976 phase 1), not customer chat |
| `instagram` | no | no | no | unavailable — no approved provider API; nothing scrapes a private inbox |
| `whatsapp` | no | no | no | unavailable — no approved business account/API |
| `manual` | staff-logged | no | no | ready — a phone/walk-in/copied DM inquiry, with an explicit limitation line |

`channelCanSend()` is the only question that decides whether a reply composer
exists. Today no channel answers yes, so the screen shows the channel's own
limitation sentence instead of a control that could only fail.

## Ingestion and idempotency

`src/lib/conversations/conversation-service.ts`

- **One conversation per provider thread**: `UNIQUE (business_id, channel,
  provider_conversation_id)`.
- **One event per provider event**: `UNIQUE (business_id, idempotency_key)` and
  a partial unique index on `(business_id, conversation_id, provider_event_id)`.
  The insert is `ON CONFLICT ... DO NOTHING RETURNING id`; only the request that
  inserted updates counters. A retried webhook cannot add a second message or a
  second unread count.
- **Out-of-order safe**: `last_event_at` is `GREATEST(...)`, only an event at
  least as new replaces the preview, and the timeline is ordered by
  `occurred_at` rather than insertion order.
- **Provider state ≠ internal state**: the event's `delivery_state` is the
  provider's own delivery word (`not_applicable` for notes and system events),
  while the conversation's `sync_state` is the connector's health. They are
  never blended into an order status.

WooCommerce orders are mirrored after the sale has committed in
`applyIngestEvent`. A mirror failure is logged (`woo_order_conversation_mirror_failed`)
and does not turn a successful financial import into a failed delivery; the
mirror key includes the order's status and modification time, so the next event
for that order repairs it.

## Identity

- Automatic linking only uses the existing verified path
  (`crm_external_profiles` → `parties`); an ambiguous profile is parked as
  `needs_review` and the order is imported unattributed.
- In the inbox, `identity_state` is `matched`, `unmatched`, `ambiguous` or
  `needs_review`. A conversation shows possible candidates from the CRM's own
  customer search and requires a person to confirm one. No name/phone similarity
  merge happens here.
- Linking a customer is a `crm.manage` write and an `identity` event in the
  timeline; the previous state is recorded in the event metadata.

## Proposed orders

`src/lib/conversations/proposed-order-service.ts`

1. Draft only (`crm.manage`): resolve the basket through `resolveCartItems`
   (catalogue prices, availability, modifiers). Run the canonical automatic
   promotion and tax calculation read-only, then store the expected total.
2. No stock, payment, invoice, journal or promotion usage effect happens here.
3. Confirmation (`orders.create`) re-prices, compares against the snapshot, and
   answers `price_changed` if the catalogue moved. Otherwise it calls the
   canonical `createOrder`, which calculates discounts and tax again from
   then-current rules. A draft is an estimate, not a reservation of a promotion.
4. `createOrder` is given the draft's own id as `clientRequestId`, so a
   double-click, a retried request or two staff confirming at once all resolve to
   the one order.

The result links to the canonical order at `/accounting/orders?order=<id>`; its
status words come from `orders.status` (`open | held | completed | voided`) and
are never invented.

## Permissions

Declared once in `src/lib/crm-permissions.ts`:

- read: `crm.view` + `crm.manage` + one of `crm.export` / `crm.configure`
  (management tier — the thread includes purchase history and draft sales);
- every inbox API method enforces the same management-tier read gate, before accessing inbox data;
- write and menu lookup additionally require `crm.manage` (assign, note, link customer, draft);
- confirmation additionally requires `orders.create`, as a declared route refinement.

`crm-permissions.test.ts` reads every route under `src/app/api/crm/` and fails
when a route and the table disagree; the new routes are classified there.

## Unsupported, deliberately

- No reply on any current channel; no universal "omnichannel" claim.
- No Instagram/WhatsApp scraping, private endpoints or browser automation.
- No customer auto-merge from a conversation.
- No financial effect from a message or an unconfirmed draft.

## Verification

- `npx tsc --noEmit`
- `npx vitest run src/lib/channels src/lib/conversations`
- `npx vitest run src/lib/crm-permissions.test.ts "src/app/(app)/crm/crm-nav.test.ts" src/lib/crm-commands.test.ts`
- `npm run test:design`
- `npm run test:db` (needs `DATABASE_URL` to a disposable Postgres) for the
  migration's RLS and the unique keys.
