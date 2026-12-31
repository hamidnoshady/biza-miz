/**
 * Every reference to a party's identity, and what a merge must do with it.
 *
 * ## Why this file exists
 *
 * A merge used to be a hand-written list of `UPDATE` statements inside
 * `mergeCustomers()`. Every time the platform grew a new customer-linked table
 * — a WooCommerce customer mapping, a gold account, a layaway plan, a message
 * recipient — that list silently fell one table behind, and nothing failed.
 * The symptom was ugly and quiet: a Woo store kept its mapping pointed at the
 * *archived* record, so the next webhook resolved an online order onto a
 * customer who no longer exists, and the sale disappeared from the surviving
 * file.
 *
 * A hardcoded list cannot be audited. A **declared** one can: this registry is
 * compared against PostgreSQL's own foreign-key metadata by
 * `integration/party-merge-coverage.integration.test.ts`, so a new table with a
 * column pointing at `parties` fails the suite until somebody states what a
 * merge should do with it. Adding the table is how you find out you owe the
 * decision.
 *
 * ## The three dispositions
 *
 * - **`move`** — operational data that belongs to the person. After a merge it
 *   must resolve to the winner, because a live system reading it would
 *   otherwise reach an archived record. Orders, receipts, loyalty, deals,
 *   cases, external store mappings.
 * - **`historical`** — a row whose *whole meaning* is "this is what the losing
 *   record was". Moving it would destroy the audit trail the merge exists to
 *   leave behind. `crm_merges.loser_id` is the canonical example: repointing it
 *   at the winner would turn "A was merged into B" into "B was merged into B".
 * - **`blocked`** — a reference nobody has classified. Merge refuses rather
 *   than guessing. This is the fail-closed default and the reason the registry
 *   is worth having: an unknown reference stops a destructive, irreversible
 *   operation instead of being quietly left behind.
 *
 * ## Tenancy
 *
 * Some tables carry `business_id`; some are branch-scoped and reach the tenant
 * through `locations`; some reach it through a parent row (a workspace task
 * through its project). All three shapes are declared here (`scope`) so the
 * generated UPDATE can never move a row across tenants even if an id leaked
 * into a request. A table that fits none of them is `blocked` by construction,
 * which is the correct answer.
 *
 * Framework-free and side-effect-free: no `pg` import, no SQL execution. It is
 * a policy document the service reads, which is what makes it unit-testable.
 */

/** What a merge does with one reference to the losing party. */
export type MergeDisposition = "move" | "historical" | "blocked";

/** How a table reaches its tenant, which decides the shape of the UPDATE. */
export type MergeScope =
  /** The table has its own `business_id`. */
  | "business"
  /** The table is branch-scoped: join `locations` on `location_id`. */
  | "location"
  /**
   * The table has neither column and reaches the tenant through a parent row
   * that does — declare the hop in `parent`.
   *
   * `ai_project_tasks` is why this exists. A task is tenanted by the project
   * that contains it and deliberately carries no `business_id` of its own (one
   * owner of the tenancy fact, checked by the same RLS policy that guards the
   * project). Before this shape existed, the merge generated an UPDATE naming
   * a `business_id` column the table has not got: PostgreSQL answered 42703,
   * which aborted the surrounding transaction and took the whole merge with
   * it. Modelling the hop is the fix; widening the table would have been a
   * duplicate tenancy column.
   */
  | "parent";

/** The hop a `parent`-scoped table takes to reach `business_id`. */
export interface MergeParentScope {
  /** The parent table, which must itself carry `business_id`. */
  table: string;
  /** The child column holding the parent's id. */
  childColumn: string;
  /** The parent's key column. Practically always `id`. */
  parentColumn: string;
}

export interface PartyReference {
  /** The referencing table. */
  table: string;
  /** The column holding the party id. */
  column: string;
  scope: MergeScope;
  /** Required when `scope` is `"parent"`, meaningless otherwise. */
  parent?: MergeParentScope;
  disposition: MergeDisposition;
  /**
   * Why this disposition, in one line. Required — a classification without a
   * reason is the thing that rots.
   */
  reason: string;
  /**
   * Count this reference in the merge preview («چه چیزی به کجا می‌رود»)?
   * Operational data the owner should see before confirming; noisy internals
   * and audit rows are moved (or kept) without being itemised.
   */
  preview?: boolean;
  /** A short Persian label for the preview, when `preview` is set. */
  previewLabel?: string;
  /**
   * True when the column holds a party id but carries **no database foreign
   * key** to `parties`.
   *
   * `integration_mappings.local_id` is the reason this flag exists, and it is
   * the reason the original bug was invisible: the column is a bare `uuid`
   * that happens to hold a party id for `entity_type = 'customer'` rows, so
   * neither PostgreSQL's FK metadata nor any coverage test built on it could
   * see the reference at all. Declaring it here puts it back under the same
   * discipline as every real FK — it is moved by the same pass, and the
   * coverage test asserts the declaration still matches reality.
   */
  noForeignKey?: boolean;
  /**
   * An extra predicate ANDed into the UPDATE/COUNT/DELETE. Only ever a
   * constant written in this file — never anything derived from a request.
   *
   * Write `{t}` where the table alias belongs; the service substitutes the
   * alias it is using in that statement. Spelling a bare column name instead
   * would break the moment a statement needs two aliases of the same table.
   */
  filterSql?: string;
  /**
   * Columns that, together with the party column, make a row unique.
   *
   * When present, the merge deletes the loser's rows that would collide with a
   * row the winner already has *before* re-pointing the rest. Without this a
   * merge of two parties who are both "billing contact of Acme" would abort on
   * a unique violation — and a merge that fails halfway is the worst outcome
   * available, because the operation is irreversible.
   *
   * Dropping the loser's duplicate is the right resolution here: the winner
   * already asserts the same fact, so nothing is lost but a second copy of it.
   */
  uniqueWithSql?: readonly string[];
  /**
   * True when a row may reference the party at *both* ends (a relationship).
   * Merging the two endpoints would produce a self-edge, which the table's own
   * CHECK forbids — so those rows are deleted instead of moved.
   */
  selfEdgeColumn?: string;
  /**
   * An audited-guard door, declared ON the reference that needs it.
   *
   * Some tables sit behind an immutability trigger that allows a party move
   * only when the audit row exists first and a transaction-local flag is on.
   * The SQL that writes that audit row belongs beside the reference's own
   * declaration — it is part of what moving THIS reference means — and the
   * merge service runs it, inside the merge transaction, immediately before
   * the move statement, then turns the flag on. Same bind order as the move:
   * business, loser, winner, then actor. The ledger attribution move
   * (journal_lines.party_id, issue #863) is the one entry that uses this.
   */
  preMoveSql?: string;
}

/**
 * The classification, one entry per (table, column) that references a party.
 *
 * Ordered roughly by how much an owner cares: sales and money first, then the
 * CRM's own objects, then integrations, then the audit rows.
 */
export const PARTY_REFERENCES: readonly PartyReference[] = [
  // GH #1567 6A — tailoring.
  {
    table: "tailoring_jobs",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason: "An alteration/made-to-measure job belongs to the person; after a merge it must open from the surviving customer. Money stays on the linked order, which moves by its own rule.",
    preview: true,
    previewLabel: "سفارش خیاطی",
  },
  {
    table: "tailoring_measurement_profiles",
    column: "party_id",
    scope: "business",
    disposition: "blocked",
    reason: "Encrypted body measurements are versioned per person. Re-pointing them would interleave two people's version histories (and collide on version numbers); erase or keep the records separate instead of merging.",
    // GH #1567 C2: only live (unerased) measurements block — an erased row holds no
    // body data, so a person whose measurements were erased can still be merged.
    filterSql: "{t}.erased_at IS NULL",
    previewLabel: "اندازه‌های بدن (خیاطی)",
  },
  {
    table: "tailoring_measurement_access_log",
    column: "party_id",
    scope: "business",
    disposition: "historical",
    reason: "The append-only access log records whose measurements were opened, by whom and why; a merge must not rewrite that audit fact (the trigger refuses updates anyway).",
  },
  {
    table: "marketing_targets",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason: "An operational Growth target must resolve to the surviving canonical party after a CRM merge.",
    preview: true,
    previewLabel: "مقصد بازاریابی",
  },
  {
    table: "historical_sales_invoices",
    column: "party_id",
    scope: "business",
    disposition: "historical",
    reason: "The archived source evidence preserves its originally reviewed party; customer history follows the CRM merge chain without rewriting this immutable attribution.",
  },
  // -- Accounting-owned operational data ------------------------------------
  {
    table: "orders",
    column: "customer_id",
    scope: "location",
    disposition: "move",
    reason:
      "Attribution of a sale to a person. The journal lines are untouched — only who the CRM says bought it moves — so the trial balance is identical before and after.",
    preview: true,
    previewLabel: "سفارش",
  },
  {
    table: "ar_receipts",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "A receipt against the surviving party's receivable must reach the surviving party.",
    preview: true,
    previewLabel: "رسید دریافت",
  },
  {
    // Multicurrency (issue #863). The party attribution ON A LINE — the
    // foreign open item itself. Amounts (debit/credit/foreign) are untouched:
    // only who the ledger says the balance belongs to moves, exactly like the
    // orders entry above. Parent-scoped: journal_lines is tenanted by its
    // entry, and the generated UPDATE must hop through journal_entries.
    table: "journal_lines",
    column: "party_id",
    scope: "parent",
    parent: { table: "journal_entries", childColumn: "entry_id", parentColumn: "id" },
    disposition: "move",
    reason:
      "A foreign receivable/payable leg IS the person's open balance — the settlement FIFO and the foreign party report resolve it live. Leaving it on the archived record hides real money from the survivor's file; moving it touches only the attribution, never the posted amounts.",
    // The door through the journal's immutability guard: the attribution move
    // lands in `ledger_party_attribution_moves` FIRST (same transaction), then
    // `journal_immutable_columns_guard` accepts the party update under the
    // transaction-local flag. Every other session still hits the guard.
    preMoveSql: `INSERT INTO ledger_party_attribution_moves
                   (business_id, line_id, entry_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, jl.id, jl.entry_id, jl.party_id, $3, $4
                   FROM journal_lines jl
                   JOIN journal_entries je ON je.id = jl.entry_id
                  WHERE je.business_id = $1 AND jl.party_id = $2`,
  },
  {
    // Recurring vouchers (issue #1323). A draft line's party is the same
    // attribution the approved entry will carry, so it follows the person
    // exactly like `journal_lines.party_id` above. Parent-scoped: a draft line
    // is tenanted by its draft.
    table: "journal_entry_draft_lines",
    column: "party_id",
    scope: "parent",
    parent: { table: "journal_entry_drafts", childColumn: "draft_id", parentColumn: "id" },
    disposition: "move",
    reason:
      "The attribution a draft will post on approval; leaving it on the archived record would undo the merge the moment somebody approves the draft.",
  },
  {
    // Recurring vouchers (issue #1323). A template line is a future-facing
    // instruction, not a record of the past, so it moves with the person.
    table: "recurring_journal_template_lines",
    column: "party_id",
    scope: "parent",
    parent: {
      table: "recurring_journal_templates",
      childColumn: "template_id",
      parentColumn: "id",
    },
    disposition: "move",
    reason:
      "A template line names the counterparty of a future occurrence; the next generated draft must resolve to the surviving party, never to an archived record.",
  },
  {
    table: "period_adjustment_schedules",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "A period-end schedule is a future posting instruction; its counterparty follows the surviving party, not the archived record.",
  },
  {
    // Multicurrency (issue #863). The lot trail's denormalized copy of the
    // same attribution; it must keep agreeing with the settlement document
    // and the lot line it points at, so it follows the same merge.
    table: "fx_settlement_applications",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The application repeats its settlement's party for the audit trail; after a merge it must still name the surviving party or the trail contradicts the settlement document and the lot line it belongs to.",
  },
  {
    // Multicurrency (issue #863). The attribution trail's own columns are
    // HISTORY, not live attribution: a row records who the party WAS (old)
    // and who it became (new) at a moment in time. Rewriting it to follow a
    // later merge would falsify the audit record — the exact thing the
    // append-only guard forbids. Both columns stay on the archived record.
    table: "ledger_party_attribution_moves",
    column: "old_party_id",
    scope: "business",
    disposition: "historical",
    reason:
      "The move's audit row records what happened, including the party that was archived; rewriting history is what the append-only guard exists to prevent.",
  },
  {
    table: "ledger_party_attribution_moves",
    column: "new_party_id",
    scope: "business",
    disposition: "historical",
    reason:
      "The destination of a recorded move is a fact about that move; a later merge of the winner must not rewrite it.",
  },
  {
    // Shareholder identity is part of an immutable ownership/capital subledger.
    // Merging it without a separately approved ownership-transfer/correction
    // would collapse two legal owners into one and rewrite the meaning of every
    // later allocation, so a Party merge is refused while this relationship exists.
    table: "shareholder_accounts",
    column: "party_id",
    scope: "business",
    disposition: "blocked",
    reason:
      "A shareholder is a legal ownership relationship. Merge is blocked rather than rewriting that identity; use an explicit dated ownership transfer and new ledger facts.",
  },
  {
    // Distribution allocations are frozen legal snapshots. The party id names
    // the recipient at the time, and the append-only trigger prevents a later
    // Party merge from rewriting who was allocated profit.
    table: "shareholder_distribution_lines",
    column: "party_id",
    scope: "business",
    disposition: "historical",
    reason: "A distribution line records the legal recipient in an immutable ownership snapshot; a later merge must not change that recipient.",
  },
  {
    table: "shareholder_distribution_payments",
    column: "party_id",
    scope: "business",
    disposition: "historical",
    reason: "A payment record and its mirror journal preserve who received or returned the money at that date.",
  },
  {
    table: "fixed_assets",
    column: "custodian_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "An asset's custodian is operational: the register reads it live (history, responsibility), so it must resolve to the surviving party instead of an archived one. No journal line references the custodian — the trial balance is untouched.",
  },
  {
    table: "fixed_assets",
    column: "vendor_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The vendor an asset was bought from is a live register attribute (list, filters, export), not an audit row about the party itself; re-pointing keeps the provenance readable after two supplier files become one. The purchase journal entry is not touched.",
  },
  {
    // Issue #1326 — the intangible register repeats the tangible one's custodian
    // column, so it takes the same disposition for the same reason.
    table: "intangible_assets",
    column: "custodian_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "An intangible asset's custodian is operational: the register reads it live (history, responsibility), so it must resolve to the surviving party instead of an archived one. No journal line references the custodian — the trial balance is untouched.",
  },
  {
    table: "cheques",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "An outstanding cheque is live operational money; leaving it on the archived record hides it from the surviving customer's file.",
    preview: true,
    previewLabel: "چک",
  },
  {
    table: "installments",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason: "An instalment plan is a live obligation of the person, not of the record that lost a merge.",
    preview: true,
    previewLabel: "قرارداد اقساط",
  },
  {
    table: "expenses",
    column: "party_id",
    scope: "business",
    // An expense survives its party being deleted outright — `ON DELETE SET
    // NULL` plus the free-text `vendor` snapshot keep the posted fact intact
    // (issue #832 §12). A merge is a different act: it does not destroy the
    // record, it declares that two rows were always the same person. Leaving
    // the link on the loser would strand it on an archived row, and the ledger
    // question the column exists to answer — «به این شخص/شرکت چقدر پرداختیم» —
    // would silently lose every expense the loser had.
    disposition: "move",
    reason:
      "The supplier link on a paid expense is a live ledger reference, not an audit annotation; the audit trail is the journal entry and the `vendor` snapshot, which a merge does not touch.",
    preview: true,
    previewLabel: "هزینه",
  },

  // -- Growth-owned programs ------------------------------------------------
  {
    table: "customer_points",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "The loyalty ledger is the person's balance. Split across two records it is spendable twice and reportable as neither.",
    preview: true,
    previewLabel: "تراکنش امتیاز",
  },
  // Issue #901's cashback reward ledger: the campaign reward a customer can
  // spend at the till and the payouts already made against it. Both belong to
  // the person exactly like the loyalty ledger above.
  {
    table: "growth_reward_entitlements",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "The campaign reward is the customer's own money at the till. Split across two records it is spendable twice and reportable as neither.",
    preview: true,
    previewLabel: "پاداش کمپین",
  },
  {
    table: "growth_reward_redemptions",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "A payout records money the customer took out of that reward balance; it must follow them, or their wallet history ends at the merge.",
    preview: true,
    previewLabel: "پرداخت پاداش",
  },
  {
    table: "message_recipients",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "Campaign send history belongs on the surviving file so the CRM timeline can show what was actually sent to this person. Growth still owns the rows; only the person they point at moves.",
    preview: true,
    previewLabel: "پیام ارسالی",
  },

  // -- Industry operational objects -----------------------------------------
  {
    table: "reservations",
    column: "customer_id",
    scope: "location",
    disposition: "move",
    reason: "A future booking must be reachable from the surviving file, or nobody finds it.",
    preview: true,
    previewLabel: "رزرو",
  },
  {
    table: "repair_tickets",
    column: "customer_id",
    scope: "location",
    disposition: "move",
    reason: "An open repair is live work owed to the person.",
    preview: true,
    previewLabel: "تعمیر",
  },
  {
    table: "custom_order_tickets",
    column: "customer_id",
    scope: "location",
    disposition: "move",
    reason: "A custom-order ticket is live work owed to the person (jewellery).",
    preview: true,
    previewLabel: "سفارش ساخت",
  },
  {
    table: "serial_returns",
    column: "customer_id",
    scope: "location",
    disposition: "move",
    reason:
      "A serialized return claim (issue #795) is live work owed to the person — a pending refund or exchange must be reachable from the surviving file.",
    preview: true,
    previewLabel: "مرجوعی سریالی",
  },
  {
    table: "serial_preowned_intakes",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "A pre-owned intake (issue #795 item 18) is the provenance document of where a unit came from — it must keep pointing at the surviving file.",
    preview: true,
    previewLabel: "دریافت دست‌دوم",
  },
  {
    table: "serial_reservations",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "A reservation (issue #795 item 20) is a unit promised to the person — the hold must survive the merge so their invoice can still convert it.",
    preview: true,
    previewLabel: "رزرو ساعت",
  },
  {
    table: "layaway_plans",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "A layaway plan is a live obligation with money already paid against it.",
    preview: true,
    previewLabel: "طرح رزرو کالا",
  },
  {
    table: "gold_account_movements",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "A gold account is a real balance the person holds; two halves of it is a wrong balance twice.",
    preview: true,
    previewLabel: "گردش حساب طلا",
  },
  {
    table: "table_session_customers",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "A seated guest attached to a table session must resolve to a live record while the session is open.",
  },

  // -- Platform-company CRM projections -------------------------------------
  {
    table: "platform_company_customers",
    column: "party_id",
    scope: "business",
    disposition: "blocked",
    reason: "Two separately mapped legal/billing customer accounts must be reconciled explicitly before their CRM parties can be merged.",
  },
  {
    table: "platform_company_web_leads",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason: "The attributed website inquiry belongs on the surviving CRM party; its original source and consent snapshot remain unchanged.",
    preview: true,
    previewLabel: "درخواست وب‌سایت",
  },

  // -- CRM's own objects ----------------------------------------------------
  {
    table: "customer_notes",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "Notes about the person follow the person.",
    preview: true,
    previewLabel: "یادداشت",
  },
  {
    table: "crm_appointments",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "Booking history follows the surviving customer file.",
    preview: true,
    previewLabel: "نوبت خدمات",
  },
  {
    table: "crm_activities",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "An open follow-up must appear on the surviving file or it is never done.",
    preview: true,
    previewLabel: "فعالیت",
  },
  {
    table: "crm_deals",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "A live deal against an archived customer is invisible to the pipeline.",
    preview: true,
    previewLabel: "معامله",
  },
  {
    table: "crm_cases",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "An open service case must stay reachable from the surviving file.",
    preview: true,
    previewLabel: "تیکت خدمات",
  },
  {
    table: "crm_cases",
    column: "contact_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The person to talk to about the case. Left on the archived record the case has a contact nobody can open.",
  },
  {
    table: "crm_consent_events",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "The consent history of the person. Merge intersects the *current* answer conservatively; the event trail is carried across so the surviving file can still prove who said what and when.",
    preview: true,
    previewLabel: "رویداد رضایت",
  },
  {
    table: "crm_leads",
    column: "converted_party_id",
    scope: "business",
    disposition: "move",
    reason: "A converted lead points at the customer it became; that customer is now the winner.",
  },
  {
    table: "crm_party_relationships",
    column: "from_party_id",
    scope: "business",
    disposition: "move",
    reason: "A relationship edge from the losing record now starts at the winner.",
    // «A is billing contact of Acme» held by both records collapses to one.
    uniqueWithSql: ["to_party_id", "kind"],
    // A→B merged with B would become B→B, which the table's CHECK forbids.
    selfEdgeColumn: "to_party_id",
  },
  {
    table: "crm_party_relationships",
    column: "to_party_id",
    scope: "business",
    disposition: "move",
    reason: "A relationship edge to the losing record now ends at the winner.",
    uniqueWithSql: ["from_party_id", "kind"],
    selfEdgeColumn: "from_party_id",
  },
  {
    table: "crm_custom_field_values",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason: "Custom field values recorded about the person follow the person.",
    // One value per (field, party). The winner's own answer wins: it is the
    // record the business chose to keep.
    uniqueWithSql: ["field_id"],
  },
  // Issue #1087 — the conversation inbox. Both columns are live work owed to the
  // person, never a record of what the archived row was: an unanswered inquiry
  // thread, and the basket drafted from it. A merge runs from the duplicates
  // screen while the customer is still waiting, so leaving either on the loser
  // drops that work out of the surviving file — and a draft confirmed afterwards
  // would post a sale against a customer the business just merged away.
  {
    table: "crm_conversations",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "A matched inquiry thread is live work owed to the person and the inbox filters by party, so a conversation left on the archived record vanishes from the surviving customer's file while they are still waiting for an answer.",
    preview: true,
    previewLabel: "گفتگوها",
  },
  {
    table: "crm_proposed_orders",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "A draft basket is pending work, not history: confirming it prices and places the canonical order for whoever this column names, so an archived pointer would sell to a customer the business just merged away.",
    preview: true,
    previewLabel: "سفارش‌های پیشنهادی",
  },

  // -- Website / external identity -----------------------------------------
  {
    table: "crm_external_profiles",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "THE bug this registry was written for. An external store profile left pointing at the archived loser means the next Woo webhook resolves its order onto a customer who no longer exists.",
    preview: true,
    previewLabel: "پروندهٔ فروشگاه آنلاین",
  },
  {
    table: "integration_mappings",
    column: "local_id",
    scope: "business",
    disposition: "move",
    reason:
      "The WooCommerce and Holoo customer mappings. A bare uuid with no FK, so no schema-driven check could see it — and that is exactly how a merge left a live store mapping resolving to an archived customer. Restricted to customer-kind rows: a product or order mapping's local_id is not a party.",
    noForeignKey: true,
    filterSql: "{t}.entity_type IN ('customer', 'holoo_customer')",
    preview: true,
    previewLabel: "نگاشت مشتری در اتصال‌ها",
  },

  // -- Shared directory -----------------------------------------------------
  {
    table: "suppliers",
    column: "party_id",
    scope: "location",
    disposition: "move",
    reason:
      "A branch supplier alias reads its name and phone from the party. Left on the loser it shows an archived record's details on a live purchase order.",
  },

  // -- Assistant drafts -----------------------------------------------------
  {
    table: "ai_proactive_drafts",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason: "An unsent draft addressed to the person should address the surviving record.",
  },

  // -- My Workspace (Phase G) -----------------------------------------------
  // All four are `move`, for one reason: every one of these columns names the
  // real-world counterparty of a live commitment. A project is being delivered
  // FOR that customer, a contract is signed WITH that company, and neither
  // fact stops being true because two duplicate records were merged. Left on
  // the loser, the project header and the contract file would show an archived
  // customer's name and phone while the work is still running — the same bug
  // `suppliers.party_id` above exists to prevent.
  {
    table: "ai_projects",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The project's client. The project is still being delivered for this person; pointing it at an archived record hides the live work from the surviving customer file.",
    preview: true,
    previewLabel: "پروژه‌ها",
  },
  {
    table: "workspace_contracts",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The contract's counterparty. A signed agreement outlives a duplicate-record cleanup, and its expiry reminders must reach the surviving file.",
    preview: true,
    previewLabel: "قراردادهای اجرایی",
  },
  {
    table: "ai_project_tasks",
    column: "party_id",
    scope: "parent",
    parent: { table: "ai_projects", childColumn: "project_id", parentColumn: "id" },
    disposition: "move",
    reason:
      "The customer a task is being done for. Same rule as the project that contains it — an open task belongs to the surviving record.",
  },
  {
    table: "workspace_documents",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "A document filed against the customer. Leaving it on the loser removes it from the surviving file's document list, which is how a signed contract scan goes missing.",
  },
  {
    // Issue #908 — the person a signature line was assigned to. `move`, and the
    // evidence is unaffected: a signature records the full name, the slot, the
    // version hash and the moment it was drawn, never a party id, so re-pointing
    // the live signer row cannot rewrite what was signed or by whom. What does
    // break when it stays on the loser: an open round whose signer points at an
    // archived record disappears from the surviving counterparty's file while
    // their signing link is still live.
    table: "contract_signers",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The counterparty a signature line belongs to. The round is live until it completes or is cancelled, and the evidence rows carry the signer's name and hash rather than this id, so the merge moves the live assignment without touching what was signed.",
  },

  // -- Media client review (issue #1128 §E) ---------------------------------
  // `move`, for the same reason as the project a round hangs off: the round is
  // the client-approval step of work being delivered FOR that customer, and it
  // is live rather than archival. An open round has a short-lived link in the
  // client's hands, and the agency filters rounds by client — so leaving the
  // column on the loser hides those rounds from the surviving file's review list,
  // and a filter by the winner silently omits them. That is the quiet symptom
  // this registry exists to prevent.
  //
  // Moving it costs no history, which is worth stating because that is the usual
  // argument for `historical`: §E snapshots the actor independently of the
  // foreign key. `media_review_events.actor_label` is NOT NULL and the round
  // keeps the client's own name, so who approved what survives a merge as text
  // wherever the pointer lands. The FK is a filter dimension, not the record of
  // the decision.
  {
    table: "media_review_rounds",
    column: "client_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client a review round was sent to. The round belongs to a project still being delivered for that customer and an open round has a live link in their hands; left on the loser it vanishes from the surviving file's review list and from a filter by the winner.",
    preview: true,
    previewLabel: "دورهای بررسی",
  },

  // -- Agency client briefs (issue #1128 §A) --------------------------------
  // Migration 0274's two party columns, both `move`, and classified together
  // because 0274's own trigger requires the approver to be *related to the
  // brief's client*. A merge that moved `party_id` to the winner while leaving
  // the approver on the loser would produce rows that trigger then refuses to
  // write. It does not happen, because `crm_party_relationships` moves its edges
  // in both directions above — the approver's edge follows the client, and the
  // pair stays consistent.
  {
    table: "agency_client_briefs",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client whose requirement this brief records, and the column is NOT NULL so it cannot be left behind. A proposal prices the brief, a project may be delivering against it and a change request departs from it, so the surviving customer's file has to carry it; stranded on an archived duplicate, the record of what was agreed disappears from exactly the place it would be needed.",
    preview: true,
    previewLabel: "بریف‌های کارفرما",
    // The door through 0279's attribution guard: the move is audited into
    // `crm_party_attribution_moves` FIRST (same transaction), then the guard accepts
    // the re-point under the transaction-local flag. Every other path still hits it.
    // Without this the merge itself was refused — see 0279's header.
    preMoveSql: `INSERT INTO crm_party_attribution_moves
                   (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, 'agency_client_briefs', b.id, b.party_id, $3, $4
                   FROM agency_client_briefs b
                  WHERE b.business_id = $1 AND b.party_id = $2`,
  },
  {
    table: "agency_client_briefs",
    column: "approver_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client-side contact recorded as approving the brief. Moved with the brief so §A's separation rule still holds after a merge — the approver has to remain a contact of whichever client record survives — and so the pointer resolves instead of naming an archived duplicate. Not itemised in the preview: it is a dimension of the same rows `party_id` already counts, and counting them twice would overstate what the merge touches.",
    // The door through 0279's attribution guard: the move is audited into
    // `crm_party_attribution_moves` FIRST (same transaction), then the guard accepts
    // the re-point under the transaction-local flag. Every other path still hits it.
    // Without this the merge itself was refused — see 0279's header.
    preMoveSql: `INSERT INTO crm_party_attribution_moves
                   (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, 'agency_client_briefs', b.id, b.approver_party_id, $3, $4
                   FROM agency_client_briefs b
                  WHERE b.business_id = $1 AND b.approver_party_id = $2`,
  },

  // Migration 0276's two party columns, both `move`, for the reason 0274's are:
  // the proposal's own trigger requires the client contact to be *related to the
  // proposal's client*, so a merge that moved one and not the other would leave
  // rows the trigger then refuses to write. Both follow together, and the
  // relationship edges they depend on move above.
  {
    table: "agency_proposals",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client this offer was priced for, and the column is NOT NULL so it cannot be left behind. An accepted proposal is the record of what was agreed and at what figure, and a contract and later invoices are keyed off it, so the surviving customer's file has to carry it; stranded on an archived duplicate, the price the client accepted disappears from exactly the place a dispute about that price would look.",
    preview: true,
    previewLabel: "پیشنهادهای قیمت کارفرما",
    // The door through 0279's attribution guard: the move is audited into
    // `crm_party_attribution_moves` FIRST (same transaction), then the guard accepts
    // the re-point under the transaction-local flag. Every other path still hits it.
    // Without this the merge itself was refused — see 0279's header.
    preMoveSql: `INSERT INTO crm_party_attribution_moves
                   (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, 'agency_proposals', pr.id, pr.party_id, $3, $4
                   FROM agency_proposals pr
                  WHERE pr.business_id = $1 AND pr.party_id = $2`,
  },
  {
    table: "agency_proposals",
    column: "client_contact_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client-side stakeholder §A asks to be recorded — the person who may accept this offer. Moved with the proposal so the separation rule still holds after a merge, since the contact has to remain a contact of whichever client record survives, and so the pointer resolves instead of naming an archived duplicate. Not itemised in the preview: it is a dimension of the same rows `party_id` already counts, and counting them twice would overstate what the merge touches.",
    // The door through 0279's attribution guard: the move is audited into
    // `crm_party_attribution_moves` FIRST (same transaction), then the guard accepts
    // the re-point under the transaction-local flag. Every other path still hits it.
    // Without this the merge itself was refused — see 0279's header.
    preMoveSql: `INSERT INTO crm_party_attribution_moves
                   (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, 'agency_proposals', pr.id, pr.client_contact_party_id, $3, $4
                   FROM agency_proposals pr
                  WHERE pr.business_id = $1 AND pr.client_contact_party_id = $2`,
  },

  // Migration 0278's client column. `move`, and behind the same door: a completed
  // campaign's figures are what the client was reported, so the record cannot be
  // deleted or edited — but it must still follow its client onto the surviving file,
  // because §C's per-client reporting reads it from there and a campaign stranded on
  // an archived duplicate is spend nobody can attribute.
  {
    table: "agency_client_campaigns",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client — or the brand of a client — this campaign ran for, and the column is NOT NULL so it cannot be left behind. The campaign's spend and results are the evidence behind §C's client reporting and the count on the client's organisation card, so the surviving customer's file has to carry it; stranded on an archived duplicate, the record of what a campaign cost and returned disappears from exactly the place a client's report is assembled.",
    preview: true,
    previewLabel: "کمپین‌های کارفرما",
    // The door through 0279's attribution guard: the move is audited into
    // `crm_party_attribution_moves` FIRST (same transaction), then the guard accepts
    // the re-point under the transaction-local flag. Every other path still hits it.
    // Without this the merge itself was refused — see 0279's header.
    preMoveSql: `INSERT INTO crm_party_attribution_moves
                   (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, 'agency_client_campaigns', c.id, c.party_id, $3, $4
                   FROM agency_client_campaigns c
                  WHERE c.business_id = $1 AND c.party_id = $2`,
  },

  // Migration 0280's client column, `move` and behind 0279's door for the reason
  // 0278's is: a *posted* cost is frozen, so the guard would refuse the re-point and
  // one posted cost on a duplicate client record would block the merge. 0279's audit
  // table has no fixed vocabulary CHECK, so widening it to a fourth agency register is
  // a line here and not a migration.
  {
    table: "agency_reimbursable_costs",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The client this money was spent for, and the column is NOT NULL so it cannot be left behind. It is a claim on that client — 1270's balance is what they owe back — so the surviving customer's file has to carry it; stranded on an archived duplicate, an agency would be owed money by a client record nobody looks at and §D's per-client outstanding figure would understate what is recoverable. Moving the client does not move the money: the posted entry keeps its accounts and amounts, and only whose claim it is changes.",
    preview: true,
    previewLabel: "هزینه‌های بازدریافتی کارفرما",
    // The door through 0280's attribution guard: the move is audited into
    // `crm_party_attribution_moves` FIRST (same transaction), then the guard accepts
    // the re-point under the transaction-local flag. Every other path still hits it.
    preMoveSql: `INSERT INTO crm_party_attribution_moves
                   (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
                 SELECT $1, 'agency_reimbursable_costs', c.id, c.party_id, $3, $4
                   FROM agency_reimbursable_costs c
                  WHERE c.business_id = $1 AND c.party_id = $2`,
  },

  {
    table: "agency_reimbursable_costs",
    column: "vendor_party_id",
    scope: "business",
    disposition: "move",
    reason: "Canonical vendor attribution follows the surviving supplier; historical vendor_name and posted money remain unchanged.",
    preview: true,
    previewLabel: "فروشندهٔ هزینه‌های کارفرما",
    preMoveSql: `INSERT INTO crm_party_attribution_moves
      (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
      SELECT $1, 'agency_reimbursable_costs', c.id, c.vendor_party_id, $3, $4
      FROM agency_reimbursable_costs c WHERE c.business_id=$1 AND c.vendor_party_id=$2`,
  },

  {
    table: "agency_vendor_settlements",
    column: "vendor_party_id",
    scope: "business",
    disposition: "move",
    reason: "Canonical vendor attribution follows the surviving supplier; historical vendor_name and posted money remain unchanged.",
    preview: true,
    previewLabel: "فروشندهٔ پرداخت‌های آژانس",
    preMoveSql: `INSERT INTO crm_party_attribution_moves
      (business_id, table_name, row_id, old_party_id, new_party_id, actor_id)
      SELECT $1, 'agency_vendor_settlements', c.id, c.vendor_party_id, $3, $4
      FROM agency_vendor_settlements c WHERE c.business_id=$1 AND c.vendor_party_id=$2`,
  },

  {
    table: "agency_vendor_purchases", column: "party_id", scope: "business", disposition: "move",
    reason: "Purchase attribution follows the canonical party through an audited merge; approved amounts remain frozen.",
    preview: true, previewLabel: "خریدهای فروشندهٔ آژانس",
    preMoveSql: `INSERT INTO crm_party_attribution_moves (business_id,table_name,row_id,old_party_id,new_party_id,actor_id)
      SELECT $1,'agency_vendor_purchases',id,party_id,$3,$4 FROM agency_vendor_purchases WHERE business_id=$1 AND party_id=$2`,
  },
  {
    table: "agency_vendor_purchases", column: "vendor_party_id", scope: "business", disposition: "move",
    reason: "Purchase attribution follows the canonical party through an audited merge; approved amounts remain frozen.",
    preview: true, previewLabel: "خریدهای فروشندهٔ آژانس",
    preMoveSql: `INSERT INTO crm_party_attribution_moves (business_id,table_name,row_id,old_party_id,new_party_id,actor_id)
      SELECT $1,'agency_vendor_purchases',id,vendor_party_id,$3,$4 FROM agency_vendor_purchases WHERE business_id=$1 AND vendor_party_id=$2`,
  },
  // -- AEC (issue #799 Wave 2) ----------------------------------------------
  // Migration 0194's three party columns. All four are `move`: they name a live
  // counterparty on a project that is still running, and the migration's own
  // trigger refuses an archived or merged-away party — so leaving one pointing
  // at the loser would not merely hide it, it would make the row unwritable on
  // the next edit.
  {
    table: "aec_project_profiles",
    column: "employer_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The project's employer — the party the work is being delivered for. A duplicate-record merge must not leave the profile naming an archived company.",
    preview: true,
    previewLabel: "کارفرمای پروژه",
  },
  {
    table: "aec_project_profiles",
    column: "lead_consultant_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The lead consultant on the project. Same rule as the employer: the merged-away record must not remain the consultant of record.",
  },
  {
    table: "aec_project_profiles",
    column: "main_contractor_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The main contractor on the project, and a party the profile's trigger requires to be live and unmerged.",
  },
  {
    table: "aec_project_participants",
    column: "party_id",
    scope: "business",
    disposition: "move",
    reason:
      "An external participant's role on a project. It belongs to the surviving counterparty, and its trigger refuses a merged-away party just as the profile's does.",
    preview: true,
    previewLabel: "طرف‌های پروژه",
  },

  // -- AEC (issue #799 Wave 4) ----------------------------------------------
  {
    table: "aec_boq_items",
    column: "party_id",
    scope: "business",
    disposition: "move",
    // Only a *draft* revision may be written at all: migration 0196's line
    // guard refuses an UPDATE to any line of a submitted, approved or
    // superseded revision, so moving a frozen row would abort the whole merge.
    // Skipping them is also the right answer rather than a workaround — an
    // approved estimate is a historical document, and the supplier it named is
    // part of what was approved. Draft lines do move, because a draft stays
    // editable and its trigger refuses a merged-away party: leaving one behind
    // would make the next edit of that line fail.
    filterSql:
      "EXISTS (SELECT 1 FROM aec_estimate_versions v WHERE v.id = {t}.version_id AND v.status = 'draft')",
    reason:
      "The supplier or contractor a draft measured line is priced against. A draft line moves with the surviving record; a frozen revision keeps the name it was approved with.",
    preview: true,
    previewLabel: "ردیف‌های متره (پیش‌نویس)",
  },
  {
    table: "aec_transmittals",
    column: "sender_party_id",
    scope: "business",
    disposition: "move",
    // Same reasoning as the BOQ line: migration 0197's transmittal guard refuses
    // any content change to an issued transmittal, so a frozen one keeps the
    // sender it was issued under. Drafts move, because a draft stays editable
    // and its trigger refuses a merged-away party.
    filterSql:
      "EXISTS (SELECT 1 FROM aec_transmittals tm WHERE tm.id = {t}.id AND tm.status = 'draft')",
    reason:
      "The party a draft transmittal says it came from. A draft moves with the surviving record; an issued transmittal keeps the sender named in the record it issued.",
    preview: true,
    previewLabel: "برگه‌های ارسال (پیش‌نویس)",
  },
  {
    table: "aec_transmittal_recipients",
    column: "party_id",
    scope: "business",
    disposition: "move",
    // Only a *draft* transmittal's recipients may be rewritten: 0197 freezes the
    // recipient rows of an issued one, so moving a frozen row would abort the
    // merge — and keeping it is right, because that row is also the receipt.
    filterSql:
      "EXISTS (SELECT 1 FROM aec_transmittals tm WHERE tm.id = {t}.transmittal_id AND tm.status = 'draft')",
    reason:
      "Who a draft transmittal is addressed to. Drafts follow the surviving party; an issued transmittal keeps the recipient it was sent to, because that row is the receipt.",
    preview: true,
    previewLabel: "گیرندگان برگهٔ ارسال (پیش‌نویس)",
  },

  // -- AEC (issue #799 Wave 6) ----------------------------------------------
  {
    table: "aec_rfis",
    column: "responsible_party_id",
    scope: "business",
    disposition: "move",
    // Migration 0198's RFI guard freezes number, subject, question and the
    // original ask once the RFI leaves draft, and freezes the response once one
    // exists. The party that owes the answer is *not* among the frozen fields,
    // so the column always moves with the surviving record — a draft in
    // progress and an answered RFI alike. Leaving a closed RFI pointing at a
    // merged-away party would fail the trigger the next time the row is touched
    // (and the RFI's history would name a party that no longer exists).
    reason:
      "The party that owes (or owed) the answer to a project question. Always moves with the surviving record; who was asked is not part of a frozen RFI.",
    preview: true,
    previewLabel: "استعلام‌ها (RFI)",
  },
  // -- AEC (issue #799 Wave 7) ----------------------------------------------
  {
    table: "aec_site_log_lines",
    column: "party_id",
    scope: "business",
    disposition: "move",
    // 0199's line guard refuses any change to the lines of a *submitted* day, so
    // the filter moves a draft day's lines and leaves a signed day's exactly as
    // they were signed — the same shape as a draft transmittal's recipients.
    filterSql:
      "EXISTS (SELECT 1 FROM aec_site_logs sl WHERE sl.id = {t}.log_id AND sl.status = 'draft')",
    reason:
      "The contractor, plant owner or supplier a draft day's line names. A draft moves with the surviving party; a submitted day keeps the crew and supplier it was signed with.",
    preview: true,
    previewLabel: "عوامل و تجهیزات گزارش روزانه (پیش‌نویس)",
  },
  {
    table: "aec_site_issues",
    column: "responsible_party_id",
    scope: "business",
    disposition: "move",
    // Same reasoning as the RFI and submittal registers one wave earlier: a
    // closed or cancelled issue is frozen by 0199's guard and refuses the UPDATE,
    // and leaving the reference behind would abort the next write against it.
    filterSql:
      "EXISTS (SELECT 1 FROM aec_site_issues si WHERE si.id = {t}.id AND si.status NOT IN ('closed', 'cancelled'))",
    reason:
      "The contractor or supplier who owes a fix. A live issue follows the surviving party; a closed one keeps the party it was closed against.",
    preview: true,
    previewLabel: "موارد باز کارگاه",
  },
  {
    table: "aec_submittals",
    column: "responsible_party_id",
    scope: "business",
    disposition: "move",
    // Same shape: 0198's submittal guard freezes the identity of a register
    // entry once a revision has been submitted, but the responsible party is not
    // part of that identity — the submitter keeps moving so a live log never
    // names a party the merge removed.
    reason:
      "The party answerable for a submittal. Always moves with the surviving record; it is not part of what a submitted revision froze.",
    preview: true,
    previewLabel: "سابمیتال‌ها",
  },
  // -- AEC (issue #799 Wave 8) ----------------------------------------------
  {
    table: "aec_variations",
    column: "responsible_party_id",
    scope: "business",
    disposition: "move",
    // Migration 0200's variation guard freezes every field of a change order
    // once it has been submitted (only a rejected one may be reopened, and only
    // to be re-priced), so a merge can re-point the party on a draft or priced
    // change and must leave the rest exactly where they were named — the party a
    // submitted order was raised against must not change underneath the client
    // who received it.
    filterSql: "{t}.status IN ('draft', 'priced')",
    reason:
      "The party answerable for a change order. A draft or priced order follows the surviving record; a submitted one keeps the party it was raised against, because the client has seen that document.",
    preview: true,
    previewLabel: "تغییرات در حال تنظیم",
  },

  // -- AEC (issue #799 Wave 9) ----------------------------------------------
  // §18's three supplier columns. Suppliers stay `parties` — that is the whole
  // reason these are references to classify rather than a second supplier model.
  // Migration 0201's `aec_assert_party_live()` refuses an archived or
  // merged-away party, so a row left pointing at the loser becomes unwritable on
  // its next edit; each entry moves what may be moved and leaves the frozen rest.
  {
    table: "aec_rfq_suppliers",
    column: "party_id",
    scope: "business",
    disposition: "move",
    // An issued RFQ is frozen (0201's rfq guard), and its invitation rows are
    // part of what was sent — so only a draft tender's list moves. The unique
    // key is (rfq_id, party_id): when both records were invited to the same
    // tender, the loser's duplicate row is dropped rather than aborting the
    // merge.
    filterSql:
      "EXISTS (SELECT 1 FROM aec_rfqs q WHERE q.id = {t}.rfq_id AND q.status = 'draft')",
    uniqueWithSql: ["rfq_id"],
    reason:
      "A supplier invited to a draft RFQ. Drafts follow the surviving record; an issued tender keeps the invitation list it was sent with.",
    preview: true,
    previewLabel: "تأمین‌کنندگان دعوت‌شده به استعلام (پیش‌نویس)",
  },
  {
    table: "aec_supplier_quotations",
    column: "party_id",
    scope: "business",
    disposition: "move",
    // `selected` and `declined` quotations are history and 0201 refuses to
    // update them at all; received and shortlisted ones are still live rows and
    // move. Same unique key as the invitation list, so the same collision rule.
    filterSql: "{t}.status NOT IN ('selected', 'declined')",
    uniqueWithSql: ["rfq_id"],
    reason:
      "The supplier an offer came from. A live offer follows the surviving record; a decided one is the history the award was made against.",
    preview: true,
    previewLabel: "پیشنهادهای تأمین‌کنندگان",
  },
  {
    table: "aec_commitments",
    column: "supplier_party_id",
    scope: "business",
    disposition: "move",
    // A submitted award is frozen (0201's commitment guard), so a draft moves
    // and the rest keep the supplier they oblige. No unique conflict: a project
    // may have many awards to one supplier.
    filterSql: "{t}.status = 'draft'",
    reason:
      "The supplier a purchase order or subcontract obliges. A draft moves with the surviving record; a submitted award keeps the supplier the client and the books were told about.",
    preview: true,
    previewLabel: "سفارش‌های خرید و پیمان‌های جزئی (پیش‌نویس)",
  },

  // -- Automotive (issue #839 Wave 6) ---------------------------------------
  // A car's row is live stock: it is edited (state, price, costs) long after
  // the purchase, so a reference on it that resolved to an archived party would
  // be exactly the stale-pointer bug this registry exists to prevent. All four
  // move — the merge asserts these two records were one person, so the
  // deduplicated record is the correct counterparty for every one of them.
  {
    table: "automotive_vehicle_attributes",
    column: "acquisition_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The party the car was bought from (a customer's trade-in, a private seller, a supplier). Money is still owed or settled through that relationship — a trade-in payable names them — so an acquisition left on the archived record would hide the obligation from the surviving file.",
    preview: true,
    previewLabel: "خرید خودرو",
  },
  {
    table: "automotive_vehicle_attributes",
    column: "provenance_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "Who the car came from, as documented on the unit. It sits on the same live row as the acquisition and is resolved by name on the vehicle screen (`LEFT JOIN parties`), so leaving it archived would print a name nobody can open — the merge says the two records were one person all along.",
    preview: true,
    previewLabel: "سابقهٔ خودرو",
  },
  {
    table: "automotive_vehicle_attributes",
    column: "sold_customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "The buyer of a sold car. The sale's own order moves too (`orders.customer_id`), and the two must not disagree about who bought the vehicle: a warranty, a follow-up or a reversal after the merge has to reach the surviving record.",
    preview: true,
    previewLabel: "فروش خودرو",
  },
  {
    table: "automotive_vehicle_sales",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "The sale occurrence retains the buyer alongside the canonical retail order. A customer merge must move both references together so the surviving CRM record can find every sale without changing its price, tax or ledger history.",
    preview: true,
    previewLabel: "خریدار فروش خودرو",
  },
  {
    table: "automotive_vehicle_trade_ins",
    column: "customer_id",
    scope: "business",
    disposition: "move",
    reason:
      "The customer on both sides of a trade-in (issue #963): they bought vehicle A and handed in vehicle B, and any remainder of the allowance is still owed to them on 2465. The sale's order and both vehicles' party references move with the merge, and the link that explains the deal must name the same surviving person or the obligation detaches from the file that can settle it.",
    preview: true,
    previewLabel: "معاوضه خودرو",
  },
  {
    table: "automotive_vehicle_costs",
    column: "vendor_party_id",
    scope: "business",
    disposition: "move",
    reason:
      "The vendor paid for reconditioning, freight or a repair. The row is a live expense (void-not-edit) whose amount is part of the car's landed cost, and the vendor is a payable like any other — repointing it keeps one vendor record instead of two.",
    preview: true,
    previewLabel: "هزینهٔ خودرو",
  },

  // -- Historical / audit: deliberately NOT moved ---------------------------
  {
    table: "crm_merges",
    column: "loser_id",
    scope: "business",
    disposition: "historical",
    reason:
      "The record of the merge itself. Repointing it at the winner turns «A was merged into B» into «B was merged into B» and destroys the only explanation of the file's history.",
  },
  {
    table: "crm_merges",
    column: "winner_id",
    scope: "business",
    disposition: "move",
    reason:
      "A chained merge (A→B, then B→C) must re-point B's earlier wins at C, or the audit trail dead-ends at an archived record.",
  },
  {
    table: "parties",
    column: "merged_into_id",
    scope: "business",
    disposition: "historical",
    reason:
      "The merge pointer itself, written by the merge. It is set to the winner as part of the operation, not migrated by the generic pass.",
  },
];

const BY_TABLE_COLUMN = new Map(
  PARTY_REFERENCES.map((reference) => [`${reference.table}.${reference.column}`, reference]),
);

/** Look up the classification for one (table, column) pair, if it has one. */
export function partyReferenceFor(table: string, column: string): PartyReference | undefined {
  return BY_TABLE_COLUMN.get(`${table}.${column}`);
}

/** The references a merge actively re-points at the winner. */
export function movedPartyReferences(): PartyReference[] {
  return PARTY_REFERENCES.filter((reference) => reference.disposition === "move");
}

/** The references deliberately left pointing at the archived record. */
/**
 * GH #1567 C2 — references that make a merge refuse while the losing record
 * still has rows in them. Before this, `blocked` only meant "not moved": the
 * rows stayed on the archived loser and silently dropped out of the surviving
 * customer's file (a tailoring customer's measurements simply vanished).
 */
export function blockedPartyReferences(): PartyReference[] {
  return PARTY_REFERENCES.filter((reference) => reference.disposition === "blocked");
}

export function historicalPartyReferences(): PartyReference[] {
  return PARTY_REFERENCES.filter((reference) => reference.disposition === "historical");
}

/** The references itemised in the merge preview, in registry order. */
export function previewPartyReferences(): PartyReference[] {
  return PARTY_REFERENCES.filter((reference) => reference.preview);
}

/**
 * Classify a live foreign key discovered in the database.
 *
 * Anything the registry does not name is `blocked` — the fail-closed default
 * that makes "somebody added a customer table and forgot about merge" a test
 * failure rather than a support ticket six months later.
 */
export function classifyPartyReference(table: string, column: string): MergeDisposition {
  return partyReferenceFor(table, column)?.disposition ?? "blocked";
}

/**
 * The key used to report an unclassified reference. Kept as a function so the
 * merge service, the coverage test and any future tooling all spell it the
 * same way.
 */
export function partyReferenceKey(table: string, column: string): string {
  return `${table}.${column}`;
}

/**
 * Persian labels for the merge preview, keyed by table.
 *
 * Exported from the registry rather than restated in the dialog, because the
 * duplicates screen used to keep its own `MOVE_LABELS` map — and that map knew
 * about nine tables while the merge touched more than twenty. An owner
 * confirming an irreversible operation was shown a *subset* of what was about
 * to happen, with no indication anything was missing. One source, so the
 * preview cannot drift from the behaviour again.
 */
export function partyReferenceLabels(): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const reference of previewPartyReferences()) {
    // First label wins when a table is previewed through two columns; both
    // columns describe the same kind of row to the reader.
    labels[reference.table] ??= reference.previewLabel ?? reference.table;
  }
  return labels;
}
