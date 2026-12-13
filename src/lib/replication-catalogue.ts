/**
 * The single ownership contract for Desktop/Hybrid replication.
 *
 * This deliberately describes product ownership rather than pretending every
 * table is a bidirectional replica.  Runtime event names are derived from the
 * authoritative sync registry below; no second handwritten list of event
 * strings is allowed in pairing copy or diagnostics.
 */
import { SYNC_EVENT_REGISTRY, type SyncEventDefinition } from "./sync-event-registry";

export type ReplicationAuthority =
  | "cloud_authoritative"
  | "site_authoritative"
  | "bidirectional"
  | "site_local"
  | "cloud_only";
export type BootstrapPolicy = "snapshot" | "identity_only" | "none";
export type LocationScope = "business" | "site" | "cross_location" | "machine";
export type RetryPolicy = "idempotent_replay" | "manual_reconciliation" | "not_applicable";
export type DependencyPolicy = "strict" | "defer" | "none";

export interface ReplicationDomainDefinition {
  key: string;
  label: string;
  authority: ReplicationAuthority;
  bootstrap: BootstrapPolicy;
  /** Registry effect classes whose event names belong to this domain. */
  eventEffectClasses: readonly SyncEventDefinition["effectClass"][];
  conflictPolicy: string;
  locationScope: LocationScope;
  retryPolicy: RetryPolicy;
  dependencyPolicy: DependencyPolicy;
  mediaTransfer: "none" | "metadata" | "on_demand" | "full";
  deploymentProfiles: readonly ("cloud" | "hybrid" | "site")[];
  notes: string;
}

export interface ReplicationDomain extends Omit<ReplicationDomainDefinition, "eventEffectClasses"> {
  eventTypes: string[];
}

/**
 * Every mutable desktop-relevant domain is declared here.  A domain with no
 * events is intentionally explicit: it is either a bootstrap-only contract or
 * cloud/site-local data, never an accidental sync omission.
 */
export const REPLICATION_DOMAIN_DEFINITIONS: readonly ReplicationDomainDefinition[] = [
  { key: "business_settings", label: "Business profile and operational settings", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "business", retryPolicy: "manual_reconciliation", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Pairing seeds the explicit bootstrap settings. Tax, pricing, order controls (the branch override resolves over the business fallback), print behavior and UI interaction are thereafter kept current on every site-profile tick; the rest of the business settings remain bootstrap-only." },
  { key: "users_permissions", label: "Users, staff and permissions", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "business", retryPolicy: "manual_reconciliation", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Active credential hashes and branch assignments seed the site; ongoing team edits are cloud-managed." },
  { key: "locations", label: "Business location identities", authority: "cloud_authoritative", bootstrap: "identity_only", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "cross_location", retryPolicy: "manual_reconciliation", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "All branch identities travel so cross-location references can be resolved; only the paired branch has operational data." },
  { key: "catalogue", label: "F&B menus, modifiers, recipes and prices", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "site", retryPolicy: "manual_reconciliation", dependencyPolicy: "strict", mediaTransfer: "on_demand", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "F&B menu, recipe and price master data are seeded. Ongoing F&B menu mutation is not covered by this master-feed contract; retail product catalogue tables are separately covered by data-ownership.ts and MASTER_SYNC_TABLES." },
  { key: "inventory_catalogue", label: "Inventory items", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "site", retryPolicy: "manual_reconciliation", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Item metadata seeds a site; balances and lots do not." },
  { key: "stock_and_lots", label: "Stock balances and lots", authority: "site_authoritative", bootstrap: "none", eventEffectClasses: ["inventory", "transfer"], conflictPolicy: "idempotent domain effect", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "Operational mutations synchronize as explicit domain events, never as direct balance replication." },
  { key: "orders", label: "Orders", authority: "bidirectional", bootstrap: "none", eventEffectClasses: ["order"], conflictPolicy: "idempotency key and order-state conflict", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "New operational events sync; historical orders are not a bootstrap copy." },
  { key: "payments", label: "Payments and tenders", authority: "bidirectional", bootstrap: "none", eventEffectClasses: ["payment"], conflictPolicy: "idempotency key and settlement validation", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "Payment effects wait for their order dependency." },
  { key: "shifts", label: "Employee shifts and cash-ups", authority: "site_authoritative", bootstrap: "none", eventEffectClasses: ["shift"], conflictPolicy: "row upserted by shift id; a second open shift for one person dead-letters", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "Phase 45: shifts opened and cashed up at the till reach the cloud; the till session and device stay local." },
  { key: "refunds", label: "Returns and refunds", authority: "bidirectional", bootstrap: "none", eventEffectClasses: ["refund"], conflictPolicy: "idempotency key and completed-order validation", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "Historical refund data is not seeded." },
  { key: "commission_settlement", label: "Commission payouts and reversals", authority: "cloud_only", bootstrap: "none", eventEffectClasses: ["commission_settlement"], conflictPolicy: "immutable; each payout and reversal is one event keyed by its own id", locationScope: "business", retryPolicy: "idempotent_replay", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud"], notes: "Commission runs are cloud-only: a run covers every branch and no site holds one. Each payout and each reversal of one is a business-scope sync event written in the transaction that moves the money. Business-wide consumers receive it; a desktop acknowledges a pulled copy and never applies it, because the money has already moved, and a replayed copy is refused (#869)." },
  { key: "shareholder_accounting", label: "Shareholder ownership, capital and profit distributions", authority: "cloud_only", bootstrap: "none", eventEffectClasses: ["shareholder_accounting"], conflictPolicy: "immutable; ownership/capital facts append, and every money correction is a new mirror journal", locationScope: "business", retryPolicy: "idempotent_replay", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid"], notes: "Shareholder identity, ownership history and distributions are cloud-authoritative Accounting data. Capital postings, distribution postings, payments and reversals emit business-scope events in the same transaction as the GL effect. A paired desktop acknowledges pulled copies without replay; retry on the cloud is idempotent (#864)." },
  { key: "journals", label: "Journal effects and fiscal controls", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: ["journal_reversal"], conflictPolicy: "ledger approval is authoritative", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "The cloud is the single source of truth for the ledger (matches data-ownership.ts and the sync registry): the chart seeds locally, and accounting documents, fiscal periods, drafts, approvals and reports are all cloud-authoritative. A site's one ledger effect — reversing a manual entry — travels site-to-cloud as a request the cloud applies, tagged with the original entry's own branch, never the caller's." },
  { key: "accounting_dimensions", label: "Accounting dimensions (cost/profit centres, departments, detail) and posting mappings", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud authoritative scope — one canonical owner, ids preserved", locationScope: "business", retryPolicy: "idempotent_replay", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Issue #868: dimension values, their settings and the item/category/supplier/channel posting mappings are cloud-authored master data (migration 0222 tables) and replicate to a site over the master feed with their UUIDs unchanged (migration 0223), settings before values before mappings. A site never becomes a second writable authority for a value a posting names; an archived value keeps its history and never blocks a mirror of a fact. Payroll allocation snapshots and employees' default dimensions stay cloud-side (payroll and users domains)." },
  { key: "customers_crm", label: "Customers and CRM", authority: "cloud_only", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "not applicable", locationScope: "business", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud"], notes: "Customer/CRM history is not presented as synchronized desktop data." },
  { key: "loyalty_credit", label: "Loyalty and store credit", authority: "cloud_only", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "not applicable", locationScope: "business", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud"], notes: "Cloud-only until an explicit value-safe protocol is introduced." },
  { key: "suppliers_purchases", label: "Suppliers and purchases", authority: "bidirectional", bootstrap: "none", eventEffectClasses: ["inventory"], conflictPolicy: "idempotent domain effect", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "Purchase-related events are supported; supplier master data must exist before replay." },
  { key: "stock_counts_waste_production", label: "Stock counts, waste and production", authority: "site_authoritative", bootstrap: "none", eventEffectClasses: ["inventory"], conflictPolicy: "idempotent domain effect", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["hybrid", "site"], notes: "These operational effects are replayed through inventory domain handlers." },
  { key: "transfers", label: "Cross-branch transfers", authority: "cloud_authoritative", bootstrap: "identity_only", eventEffectClasses: ["transfer"], conflictPolicy: "cloud orchestrates cross-location lifecycle", locationScope: "cross_location", retryPolicy: "manual_reconciliation", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Branch location identities are seeded. Cross-location transfer orchestration is cloud-authoritative; sites must not treat a single branch snapshot as a complete transfer ledger." },
  { key: "payment_methods", label: "Payment methods", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "business", retryPolicy: "manual_reconciliation", dependencyPolicy: "strict", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Named methods seed locally; live configuration changes are cloud-managed." },
  { key: "tables_reservations", label: "Tables and reservations", authority: "bidirectional", bootstrap: "snapshot", eventEffectClasses: ["floor"], conflictPolicy: "site and cloud converge via master feed (sections & tables) and HLC state events (sessions & reservations)", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Floor sections, table geometry/status, active table sessions, and reservations synchronize across cloud and paired site." },
  { key: "media", label: "Media metadata and files", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud object store is authoritative", locationScope: "business", retryPolicy: "manual_reconciliation", dependencyPolicy: "none", mediaTransfer: "on_demand", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Referenced metadata seeds; menu bytes are fetched on demand; media history is cloud-only." },
  { key: "features_plans", label: "Feature and plan configuration", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: [], conflictPolicy: "cloud replaces on repair", locationScope: "business", retryPolicy: "manual_reconciliation", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "Feature entitlement snapshot prevents a site from inventing cloud plan state." },
  { key: "integrations", label: "Website, Woo, WordPress, Holoo, API and MCP state", authority: "cloud_only", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "not applicable", locationScope: "business", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud"], notes: "Connection secrets and integration work queues do not travel to desktops." },
  { key: "machine_state", label: "Desktop machine state", authority: "site_local", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "not applicable", locationScope: "machine", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["site"], notes: "Certificates, printers, LAN gateway, local backups and offline browser queues stay on the machine." },
  // Issue #799 §26. The AEC registers' classification lives in
  // `aec-sync-classification.ts` (with §26's two buckets and the guard that keeps
  // every table in one of them); these two domains are its projection into this
  // catalogue, so the pairing screen's coverage copy tells an AEC tenant the
  // truth: none of it replicates today, because a pair is a *till* and an AEC
  // business has no till modules — the desktop shows the cloud pane.
  { key: "aec_field_capture", label: "AEC field capture (site logs, inspections, snags, RFI drafts)", authority: "cloud_only", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "not applicable until a field-capture protocol exists", locationScope: "business", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "metadata", deploymentProfiles: ["cloud"], notes: "§26's offline candidates. Nothing travels yet: each entry in aec-sync-classification.ts states the event, the server-side numbering and the freeze boundary a field-capture protocol must add first." },
  { key: "aec_commercial_registers", label: "AEC commercial registers (BOQ, variations, certificates, procurement, transmittals)", authority: "cloud_only", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "explicit event with a decision — never last-write-wins", locationScope: "business", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "none", deploymentProfiles: ["cloud"], notes: "§26 forbids putting these into generic master-data merge: they are status machines whose terminal states move money and feed Accounting, and their guards refuse exactly the states a field-by-field merge could produce." },
  // Issue #839 §22 — the automotive trade’s vehicle stock. The same reasoning as
  // §26’s registers one row up, and the same answer: the desktop is a till, an
  // automotive business does have `pos` (so a paired laptop can sell retail goods),
  // and everything that names a physical car — VIN identity, landed cost, price
  // and sale history, holds, transfers and Media Library links — stays with the
  // cloud, the only side that can hold 0212’s per-business uniqueness on a serial.
  // `automotive-sync-classification.ts` audits all eight tenant tables added by
  // 0212/0213/0215/0216 and states what each would need before it could travel.
  { key: "automotive_vehicle_stock", label: "Automotive vehicle records (VIN/chassis identity, landed cost, price and sale history, holds, transfers and media links)", authority: "cloud_only", bootstrap: "none", eventEffectClasses: [], conflictPolicy: "single authority over the unit — a VIN is never merged", locationScope: "business", retryPolicy: "not_applicable", dependencyPolicy: "none", mediaTransfer: "metadata", deploymentProfiles: ["cloud"], notes: "A car is the archetype of a serial: item_serials deliberately does not sync, and a second writer holding the same VINs could sell one car twice. Only the make/model catalogue (items) rides the retail_catalogue feed." },
  // Issue #839 §19 (Wave 6) — the one part of the trade that *does* reach a
  // paired desktop, and the shape that makes it safe. It is deliberately a
  // second domain rather than an edit of the cloud-only one above: the
  // *records* stay cloud-only, while this domain is the read-only projection a
  // branch may hold plus the two requests it may queue.
  //
  //   * The projection travels as a whole snapshot
  //     (`GET /api/server-sync/automotive-stock`, the site-profile pattern), not
  //     as per-field state: the site holds the cloud's row or nothing, so there
  //     is no merge to get wrong and a missed tick self-heals on the next one.
  //   * The two events travel site → cloud and carry a *request*, never a
  //     decision: `requestId` is both the row key and the idempotency key, and
  //     the cloud re-validates the car's live state inside its own transaction
  //     (row lock plus the one-active-hold-per-serial index) before it calls the
  //     canonical reservation service.
  //   * Nothing here posts money. A deposit becomes a liability only when the
  //     cloud confirms; a sale is not offline-finalizable at all
  //     (`offlineSaleFinalization: false` in `automotive-offline.ts`), which is
  //     why no sale event appears in this domain.
  { key: "automotive_vehicle_board", label: "Automotive branch board mirror and queued vehicle hold requests", authority: "cloud_authoritative", bootstrap: "snapshot", eventEffectClasses: ["automotive_vehicle"], conflictPolicy: "cloud decides: a queued hold is confirmed or refused with a named conflict code — never last-write-wins", locationScope: "site", retryPolicy: "idempotent_replay", dependencyPolicy: "defer", mediaTransfer: "none", deploymentProfiles: ["cloud", "hybrid", "site"], notes: "The branch's vehicle board is mirrored read-only and refreshed from the cloud every tick; the mirror carries no acquisition cost, capitalized cost or minimum price, so it cannot leak a margin. A paired desktop may queue exactly two operations — hold a car, release a hold it placed — each with an idempotency key, the version the operator saw and a named conflict when the cloud refuses. A pending request is never shown as a hold, and a deposit it records is not a liability until the cloud confirms." },
] as const;

export function replicationCatalogue(): ReplicationDomain[] {
  return REPLICATION_DOMAIN_DEFINITIONS.map(({ eventEffectClasses, ...domain }) => ({
    ...domain,
    eventTypes: [...new Set(
      SYNC_EVENT_REGISTRY
        .filter((event) => eventEffectClasses.includes(event.effectClass))
        .map((event) => event.type),
    )],
  }));
}

/** Pairing's user-facing coverage copy is a projection of the same catalogue. */
export function pairingDataClassification(): {
  bootstrapMasterData: string[];
  ongoingDomainEvents: string[];
  siteLocalOperationalData: string[];
  centralOnlyData: string[];
  notYetReplicated: string[];
} {
  const catalogue = replicationCatalogue();
  const bootstrap = catalogue.filter((domain) => domain.bootstrap !== "none").map((domain) => domain.label);
  const siteLocal = catalogue.filter((domain) => domain.authority === "site_local").map((domain) => domain.label);
  const cloudOnly = catalogue.filter((domain) => domain.authority === "cloud_only").map((domain) => domain.label);
  const notLive = catalogue
    .filter((domain) => domain.bootstrap !== "none" && domain.eventTypes.length === 0 && domain.authority !== "site_local")
    .map((domain) => domain.label);
  return {
    bootstrapMasterData: bootstrap,
    ongoingDomainEvents: [...new Set(catalogue.flatMap((domain) => domain.eventTypes))].sort(),
    siteLocalOperationalData: siteLocal,
    centralOnlyData: cloudOnly,
    notYetReplicated: [
      ...notLive,
      "journal entries, fiscal periods, bank reconciliation, payroll, tax filings, and accounting documents",
    ],
  };
}

/** A CI-friendly invariant: every registered ongoing event has explicit ownership. */
export function replicationCatalogueProblems(): string[] {
  const catalogued = new Set(replicationCatalogue().flatMap((domain) => domain.eventTypes));
  return SYNC_EVENT_REGISTRY
    .filter((event) => !catalogued.has(event.type))
    .map((event) => `${event.type}@${event.schemaVersion}`);
}
