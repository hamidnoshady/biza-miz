import type { RouteClass } from "./types";

/**
 * Every top-level `/api/<segment>` classified once. A new segment fails CI
 * until it is added here with a declaration.
 */
export const ROUTE_SEGMENT_BILLING: Record<string, RouteClass> = {
  health: keys("platform.health"),
  auth: keys("platform.auth"),
  // ESH-202 (#1387) — the short post-signup onboarding is the same
  // authentication/identity plane as signup/login: it creates the first
  // business but charges nothing and selects no app, so it belongs with
  // `platform.auth` rather than a customer capability.
  onboarding: keys("platform.auth"),
  sessions: keys("platform.auth"),
  host: keys("platform.host"),
  "well-known": keys("platform.discovery"),
  pairing: keys("platform.sync"),
  "local-activation": keys("platform.sync"),
  peer: keys("platform.sync"),
  "server-sync": keys("platform.sync"),
  iam: keys("platform.sync"),
  rollup: keys("platform.sync"),
  sync: keys("platform.sync"),
  internal: keys("platform.internal"),
  // Issue #1003 — browser-posted CSP violation reports: logged, never billed.
  "csp-report": keys("platform.internal"),
  platform: keys("platform.console"),
  "cloud-exceptions": keys("platform.exceptions"),
  "desktop-releases": keys("platform.internal"),
  "desktop-update": keys("operations.shared"),
  // Issue #1115 §A.3 — browser enrollment of an unpaired Hybrid install: the
  // same sync/pairing plane as `pairing` and `local-activation`, not a
  // billable business operation.
  "desktop-enroll": keys("platform.sync"),
  billing: keys("platform.billing_self_service"),

  orders: keys("accounting.orders"),
  sales: keys("accounting.orders"),
  "payment-methods": keys("accounting.orders"),
  inventory: keys("accounting.inventory"),
  stock: keys("accounting.inventory"),
  barcodes: keys("accounting.inventory"),
  wholesale: keys("accounting.inventory"),
  products: keys("accounting.products"),
  menu: keys("accounting.products"),
  kitchen: keys("accounting.operations"),
  floor: keys("accounting.operations"),
  tables: keys("accounting.operations"),
  "table-sessions": keys("accounting.operations"),
  waiter: keys("accounting.operations"),
  reservations: keys("accounting.operations"),
  deliveries: keys("accounting.operations"),
  couriers: keys("accounting.operations"),
  shifts: keys("accounting.operations"),
  "business-day": keys("accounting.operations"),
  printing: keys("accounting.operations"),
  ledger: keys("accounting.ledger"),
  accounting: keys("accounting.ledger"),
  currencies: keys("accounting.ledger"),
  parties: keys("accounting.parties"),
  staff: keys("accounting.parties"),
  team: keys("accounting.parties"),
  reports: keys("accounting.reports"),
  settings: keys("accounting.settings"),
  "business-info": keys("accounting.settings"),
  locations: keys("accounting.settings"),
  branches: keys("accounting.settings"),
  industry: keys("accounting.settings"),
  setup: keys("accounting.settings"),
  crm: keys("crm.workspace"),
  // Public booking is the customer entrance to the tenant's CRM appointments.
  book: keys("crm.workspace"),
  // Issue #1590 playbooks: ready-to-run templates; no billing capability of its
  // own (CRM-native tasks + existing canonical Growth services; never charges).
  playbooks: keys("crm.workspace"),
  loyalty: keys("growth.loyalty"),
  promotions: keys("growth.loyalty"),
  commission: keys("growth.loyalty"),
  growth: keys("growth.loyalty"),
  dashboard: keys("operations.shared"),
  workspace: keys("operations.shared"),
  // Issue #799 Wave 2 — the AEC project profile and participant routes. They
  // are My Workspace's project-metadata endpoints, so they classify exactly as
  // `workspace` does rather than as a capability of their own.
  aec: keys("operations.shared"),
  // Issue #1128 §D — an agency project's billing registers: the schedule and
  // its milestones, and the change requests that revise the engagement's value.
  // They are My Workspace project endpoints with money in them, not a capability
  // a tenant is billed for separately — the money they move is already accounted
  // for by `orders`/`sales` (the invoice a milestone issues) and by `ledger`
  // (the entry that invoice posts). Classifying them as their own declaration
  // would bill twice for one document.
  agency: keys("operations.shared"),
  // GH #1567 6A — the alteration desk and encrypted measurements. Operational
  // registers like agency's: the money a job earns is the linked ordinary
  // order (`orders`/`sales`) and its ledger entry, so it is not billed twice.
  tailoring: keys("operations.shared"),
  // GH #1567 6B — fashion production orders and their BOMs move stock and post
  // to WIP / inventory, the same inventory declaration as `inventory`/`stock`.
  "production-orders": keys("accounting.inventory"),
  "production-boms": keys("accounting.inventory"),
  "size-packs": keys("accounting.inventory"),
  "consignment-contracts": keys("accounting.inventory"),
  knowledge: keys("operations.shared"),
  support: keys("operations.shared"),
  "support-access": keys("operations.shared"),
  notifications: keys("operations.shared"),
  devices: keys("operations.shared"),
  // Issue #884 — the Android installation registry (native_app_devices), a
  // sibling of `devices` (pos_devices) and classified the same way: an
  // operations/security surface, not a capability a tenant is billed for.
  "native-devices": keys("operations.shared"),
  "bug-report": keys("operations.shared"),
  "audit-log": keys("operations.shared"),
  security: keys("operations.shared"),
  data: keys("operations.shared"),
  connection: keys("operations.shared"),
  connections: keys("operations.shared"),
  "tools-fittings": keys("retail.trades"),
  haberdashery: keys("retail.trades"),
  // Issue #1567 — a fashion shop's counter and variant board are the same
  // retail capability the other trades bill under: `/api/fashion` is the
  // shared trade-goods routes under a new segment, not a charged feature.
  fashion: keys("retail.trades"),
  merchandising: keys("retail.trades"),
  jewelry: keys("retail.trades"),
  watch: keys("retail.trades"),
  // Issue #839 — a dealership's counter and board are the same retail
  // capability the other trades bill under: the routes exist for an automotive
  // tenant, and nothing in them is a separately-charged platform feature.
  automotive: keys("retail.trades"),
  accessories: keys("retail.trades"),
  cosmetics: keys("retail.trades"),
  integrations: keys("integrations.api"),
  // Issue #976 Phase 1 — identity exchange and webhook ingress are integration
  // infrastructure, not metered AI/message delivery (those require later slices).
  telegram: keys("operations.shared"),
  v1: keys("integrations.api"),
  mcp: keys("integrations.api"),

  // Issue #1041 — the tenant service activation surface (enable/disable/
  // re-enable, quotes, wizard state). Its charge is the service layer's own
  // wallet debit, declared below so the segment is never unclassified.
  services: keys("services.activation"),
  // Issue #902 §9 item 5 — read-only managed-service readiness for the business
  // (messaging, AI, payments, media). It reports state; every charge behind those
  // services is declared on the segment that performs it, so this one is
  // classified as internal rather than pretending to bill anything.
  "managed-services": keys("platform.internal"),

  ai: keys("ai.chat", "automation.run"),
  messaging: keys("growth.messaging.sms", "growth.messaging.email"),
  media: keys("media.storage", "media.image_enhance"),
  website: keys("website.cms", "website.domain"),
  cms: keys("website.cms", "website.domain"),
  backup: keys("backup"),
  // Issue #984 — the Windows support companion's API: platform-operated
  // support infrastructure, never billed to the customer.
  "support-companion": keys("platform.support"),
  // Issue #908 — the public contract-signing session. It is the `workspace`
  // module's own capability reached without a session (the recipient is an
  // external signatory holding a token), so it bills exactly as `workspace`
  // does; sending an invitation SMS is charged by the messaging wallet, never
  // twice here.
  sign: keys("operations.shared"),
  // ESH-147 — the printed table QR's public resolve endpoint. A customer's
  // scan reads the tenant's own table/branch names and nothing billable; the
  // staff QR routes live under `tables` above. Classified as a shared
  // operations surface so the segment is never unclassified, never metered.
  public: keys("operations.shared"),
};

function keys(...capabilityKeys: string[]): RouteClass {
  return { keys: capabilityKeys };
}

export function capabilityKeysForSegment(segment: string): string[] {
  return ROUTE_SEGMENT_BILLING[segment]?.keys ?? [];
}
