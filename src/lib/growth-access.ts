/**
 * The Growth & Marketing app's capability contract (issue #764).
 *
 * Before this file the app had two permission vocabularies that drifted
 * independently: the page gates in `growth-routes.ts` named one set of keys,
 * the route handlers another, and the launcher a third. The result was both
 * kinds of failure at once — delegated roles that saw a page whose data
 * refused them, and a cashier who could not see the Growth dashboard or the
 * commission screen but could fetch both straight from their APIs.
 *
 * So there is one definition, here, and everything reads it:
 *
 *   1. route gate         — `canViewGrowthSection` (growth-routes.ts)
 *   2. sidebar            — `growthNavItemsForPermissions` (growth-nav.ts)
 *   3. buttons            — `growthAbilities` below
 *   4. API read guard     — `GROWTH_API_PERMISSIONS` (asserted against every
 *   5. API mutation guard   route handler's source by growth-access.test.ts)
 *   6. launcher           — `GROWTH_APP_PERMISSIONS` (apps.ts, capabilities.ts,
 *                           the workspace nav)
 *
 * The AI catalogue's growth tools (`ai-capabilities.ts`) map to the same keys;
 * the test checks them too.
 *
 * Framework-free and type-only on its imports of other modules, so the client
 * sidebar, the server pages and `apps.ts` can all import it without a cycle.
 */
import { PERMISSIONS, type Permission } from "./permissions";
import type { GrowthOverview } from "./growth-overview";

/** The app's sections, in menu order. One route per key under `/growth`. */
export const GROWTH_SECTION_KEYS = [
  "overview",
  // Audience & customer insights over the shared `parties` record. Identity
  // and profile edits belong to the CRM; this screen links there.
  "customers",
  "marketers",
  "marketing-targets",
  "marketing-assignments",
  "my-marketing-assignments",
  "marketing-touchpoints",
  "campaigns",
  // Consent-aware SMS/email templates and outbox campaigns.
  "messaging",
  "gift-cards",
  "loyalty",
  "commission",
  // Channel management (issue #894): publishing to Torob from the websites the
  // platform already runs. A section, not a second app — the issue is explicit
  // that it never becomes its own wizard or product editor.
  "torob",
  // Growth's *own* settings — never the platform's `/settings`.
  "settings",
] as const;

export type GrowthSectionKey = (typeof GROWTH_SECTION_KEYS)[number];

/**
 * The single permission that opens each section. One key per section, never a
 * list: an "any of" gate is how a page ended up opening for a permission its
 * data endpoint did not accept.
 */
export const GROWTH_SECTION_PERMISSION: Readonly<Record<GrowthSectionKey, Permission>> = {
  overview: PERMISSIONS.growthView,
  customers: PERMISSIONS.growthView,
  marketers: PERMISSIONS.marketersView,
  "marketing-targets": PERMISSIONS.marketingTargetsView,
  "marketing-assignments": PERMISSIONS.marketingAssignmentsView,
  "my-marketing-assignments": PERMISSIONS.marketingAssignmentsSelf,
  "marketing-touchpoints": PERMISSIONS.marketingAttributionView,
  campaigns: PERMISSIONS.campaignsView,
  messaging: PERMISSIONS.campaignsView,
  "gift-cards": PERMISSIONS.giftCardsView,
  loyalty: PERMISSIONS.loyaltyView,
  commission: PERMISSIONS.commissionView,
  // `torob.view` and not `torob.manage`: opening the screen is seeing which
  // websites exist and what state each channel is in. Connecting, switching and
  // pasting the merchant's token are buttons, gated below.
  torob: PERMISSIONS.torobView,
  settings: PERMISSIONS.marketingConfigure,
};

/**
 * Who may open the app at all: the union of the section keys, derived — not
 * restated — so the launcher can never admit a member to an app with no
 * section for them, or hide it from one who has a section.
 */
export const GROWTH_APP_PERMISSIONS: readonly Permission[] = [
  ...new Set(Object.values(GROWTH_SECTION_PERMISSION)),
];

export type HttpMethod = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/**
 * Every Growth-owned API, by method. A value that is a list means the handler
 * references multiple keys: some pick one from the request (store credit),
 * while others require all of them (target creation requires directory access).
 * This inventory does not encode AND/OR; the guard and its tests decide that.
 */
export const GROWTH_API_PERMISSIONS: Readonly<Record<string, Partial<Record<HttpMethod, Permission | readonly Permission[]>>>> = {
  "/api/growth/marketing-touchpoints/by-lead": { GET: [PERMISSIONS.marketingAttributionView, PERMISSIONS.crmView, PERMISSIONS.crmManage] },
  "/api/growth/marketing-touchpoints": { GET: PERMISSIONS.marketingAttributionView, POST: [PERMISSIONS.marketingAttributionManage, PERMISSIONS.crmView, PERMISSIONS.crmManage, PERMISSIONS.marketingAssignmentsView] },
  "/api/growth/marketing-touchpoints/options": { GET: [PERMISSIONS.marketingAttributionManage, PERMISSIONS.crmView, PERMISSIONS.crmManage, PERMISSIONS.marketingAssignmentsView] },
  "/api/growth/marketing-targets/locations": { GET: PERMISSIONS.marketingTargetsManage },
  "/api/growth/marketing-targets/[id]": { PATCH: PERMISSIONS.marketingTargetsManage },
  "/api/growth/marketing-targets": { GET: PERMISSIONS.marketingTargetsView, POST: [PERMISSIONS.marketingTargetsView, PERMISSIONS.marketingTargetsManage, PERMISSIONS.partiesView] },
  "/api/growth/my-marketing-touchpoints": { GET: [PERMISSIONS.marketingAssignmentsSelf, PERMISSIONS.crmView, PERMISSIONS.crmManage], POST: [PERMISSIONS.marketingAssignmentsSelf, PERMISSIONS.crmView, PERMISSIONS.crmManage] },
  "/api/growth/my-marketing-assignments": { GET: PERMISSIONS.marketingAssignmentsSelf },
  "/api/growth/my-marketing-assignments/[id]": { PATCH: PERMISSIONS.marketingAssignmentsSelf },
  "/api/growth/marketing-assignments": { GET: PERMISSIONS.marketingAssignmentsView, POST: PERMISSIONS.marketingAssignmentsManage },
  "/api/growth/marketing-assignments/options": { GET: PERMISSIONS.marketingAssignmentsManage },
  "/api/growth/marketing-assignments/[id]": { PATCH: PERMISSIONS.marketingAssignmentsManage },
  "/api/growth/marketers/[id]": { PATCH: PERMISSIONS.marketersManage },
  "/api/growth/marketers": { GET: PERMISSIONS.marketersView, POST: PERMISSIONS.marketersManage },
  "/api/growth/marketers/supervisors": { GET: PERMISSIONS.marketersManage },
  "/api/growth/marketers/candidates": { GET: PERMISSIONS.marketersManage },
  "/api/growth/overview": { GET: PERMISSIONS.growthView },
  "/api/growth/customers": { GET: PERMISSIONS.growthView },
  "/api/growth/accounting": { GET: PERMISSIONS.growthView },
  "/api/growth/settings": { GET: PERMISSIONS.marketingConfigure, PATCH: PERMISSIONS.marketingConfigure },
  // A read sent as POST, but it can return the matched members themselves —
  // composing a send, not browsing one.
  "/api/growth/campaign-audience": { POST: PERMISSIONS.campaignsManage },
  // The campaign builder (issue #901): drafts of a typed trigger → reward rule.
  // Reads are the list's own key; composing, saving and the dry run (which
  // returns revenue-derived figures) are `campaigns.manage`.
  "/api/growth/campaign-builder": { GET: PERMISSIONS.campaignsView, POST: PERMISSIONS.campaignsManage },
  "/api/growth/campaign-builder/[id]": {
    GET: PERMISSIONS.campaignsView,
    PATCH: PERMISSIONS.campaignsManage,
    DELETE: PERMISSIONS.campaignsManage,
  },
  "/api/growth/campaign-builder/[id]/simulate": { POST: PERMISSIONS.campaignsManage },
  // Issue #901 lifecycle: submitting and pausing are composition actions;
  // approving and activating promise money, so they need the approval key.
  "/api/growth/campaign-builder/[id]/lifecycle": {
    POST: [PERMISSIONS.campaignsManage, PERMISSIONS.campaignsApprove],
  },
  // Running the reward pass is a read-only-in-intent POST; it writes grants, so
  // it is `campaigns.manage` like the dry run beside it.
  "/api/growth/campaign-builder/[id]/run": { POST: PERMISSIONS.campaignsManage },
  "/api/growth/campaign-rewards": { GET: PERMISSIONS.campaignsView },
  "/api/growth/campaign-rewards/wallet": { GET: PERMISSIONS.campaignsView },
  // Paying a customer their campaign reward out of the till is the same trust
  // as spending their loyalty points, so it reuses that key rather than
  // inventing another spend capability.
  "/api/growth/campaign-rewards/redeem": { POST: PERMISSIONS.loyaltyRedeem },
  "/api/promotions": { GET: PERMISSIONS.campaignsView, POST: PERMISSIONS.campaignsManage, PATCH: PERMISSIONS.campaignsManage },
  "/api/promotions/reports": { GET: PERMISSIONS.campaignsView },
  "/api/promotions/targets": { GET: PERMISSIONS.campaignsView },
  "/api/promotions/gift-cards": { GET: PERMISSIONS.giftCardsView, POST: PERMISSIONS.giftCardsIssue },
  "/api/promotions/gift-cards/redeem": { POST: PERMISSIONS.giftCardsRedeem },
  "/api/promotions/gift-cards/expire": { GET: PERMISSIONS.giftCardsView, POST: PERMISSIONS.giftCardsIssue },
  "/api/loyalty/programs": { GET: PERMISSIONS.loyaltyView, POST: PERMISSIONS.loyaltyManage },
  "/api/loyalty/customers/[id]": { GET: PERMISSIONS.loyaltyView },
  "/api/loyalty/customers/[id]/redeem": { POST: PERMISSIONS.loyaltyRedeem },
  "/api/loyalty/customers/[id]/store-credit": { POST: [PERMISSIONS.storeCreditIssue, PERMISSIONS.storeCreditPayout] },
  "/api/loyalty/repurchase": { GET: PERMISSIONS.loyaltyView },
  "/api/loyalty/reports": { GET: PERMISSIONS.loyaltyView },
  "/api/commission/rules": { GET: PERMISSIONS.commissionView, POST: PERMISSIONS.commissionManage, PATCH: PERMISSIONS.commissionManage },
  "/api/commission/report": { GET: PERMISSIONS.commissionView },
  // Settlement runs (issue #869): each action is its own permission, so a
  // person can build a run without being able to approve or pay it.
  "/api/commission/runs": { GET: PERMISSIONS.commissionView, POST: PERMISSIONS.commissionCalculate },
  "/api/commission/runs/[id]": { GET: PERMISSIONS.commissionView },
  "/api/commission/runs/[id]/lines": { GET: PERMISSIONS.commissionView },
  "/api/commission/runs/[id]/calculate": { POST: PERMISSIONS.commissionCalculate },
  "/api/commission/runs/[id]/review": { POST: PERMISSIONS.commissionApprove },
  "/api/commission/runs/[id]/approve": { POST: PERMISSIONS.commissionApprove },
  "/api/commission/runs/[id]/reject": { POST: PERMISSIONS.commissionApprove },
  "/api/commission/runs/[id]/void": { POST: [PERMISSIONS.commissionCalculate, PERMISSIONS.commissionApprove] },
  "/api/commission/runs/[id]/release": { POST: PERMISSIONS.commissionPayout },
  "/api/commission/runs/[id]/close": { POST: PERMISSIONS.commissionPayout },
  "/api/commission/runs/[id]/payouts": { POST: PERMISSIONS.commissionPayout },
  "/api/commission/payouts/[id]/reverse": { POST: PERMISSIONS.commissionReverse },
  "/api/commission/payment-accounts": { GET: PERMISSIONS.commissionPayout },
  "/api/commission/statement": { GET: PERMISSIONS.commissionView },
  "/api/commission/liability": { GET: PERMISSIONS.commissionView },
  // The Torob channel (issue #894). One endpoint, five actions, two keys: the
  // store's own token is a credential even though it arrives on the same route as
  // a channel switch, so the handler picks `torob.configure` for it and
  // `torob.manage` for the rest.
  "/api/growth/torob/shops": {
    GET: PERMISSIONS.torobView,
    POST: [PERMISSIONS.torobManage, PERMISSIONS.torobConfigure],
  },
  // Building the shop's feed writes a run row, so it is a POST and it reads as
  // `torob.view` — looking at what your catalogue would publish is reading, not
  // managing the channel.
  "/api/growth/torob/shops/[id]/feed": { POST: PERMISSIONS.torobView },
  // The per-shop screen (issue #894 Wave 4): reading what a shop publishes is
  // `torob.view`; the publication rule and the per-product decisions are the
  // channel's configuration, so they are `torob.configure` — the same key the
  // merchant's own token uses, because both are settings rather than relationships.
  "/api/growth/torob/shops/[id]/publication": {
    GET: PERMISSIONS.torobView,
    POST: PERMISSIONS.torobConfigure,
  },
  // Reading a shop back from Torob (issue #894 Wave 4b). Both verbs are
  // `torob.view`: the refresh consumes the Shop API's per-shop rate limit and
  // stores what Torob said, but it changes nothing on Torob's side — no product is
  // activated, no setting is written, no credential is spent.
  "/api/growth/torob/shops/[id]/status": {
    GET: PERMISSIONS.torobView,
    POST: PERMISSIONS.torobView,
  },
  // The webhook queue (issue #894 Wave 5b): reading what is waiting is
  // `torob.view`; sending it — or retrying what stopped — spends the shop's own
  // rate budget and tells Torob something, so it is `torob.configure`.
  "/api/growth/torob/shops/[id]/webhook": {
    GET: PERMISSIONS.torobView,
    POST: PERMISSIONS.torobConfigure,
  },
  // Merchant analytics (#1754) is read-only. Report replies are not a view capability.
  "/api/growth/torob/shops/[id]/clicks": { GET: PERMISSIONS.torobView },
  "/api/growth/torob/shops/[id]/price-reports": { GET: PERMISSIONS.torobView },
  // Torob-side page control and «تعمیر» (issue #894 Wave 5c). Both change the
  // channel: one changes what shoppers see on Torob, the other spends the shop's
  // rate budget to announce and read — so both are `torob.configure`.
  "/api/growth/torob/shops/[id]/pages": { POST: PERMISSIONS.torobConfigure },
  "/api/growth/torob/shops/[id]/repair": { POST: PERMISSIONS.torobConfigure },
  // The Shop Generator approval callback (issue #894). It is the merchant's own
  // browser arriving from Torob with a one-time code, so it manages the
  // relationship like the action that started it — and it *spends* the code, which
  // is why `torob.view` would be the wrong key even though it is a GET.
  "/api/growth/torob/authorize/callback": { GET: PERMISSIONS.torobManage },
  "/api/messaging": { GET: PERMISSIONS.campaignsView, POST: PERMISSIONS.campaignsManage },
  "/api/messaging/preview": { POST: PERMISSIONS.campaignsManage },
};

/**
 * The reads each section fires on load. Each must be guarded by exactly the
 * section's own permission — the parity the issue asks for: whoever can open
 * the page can load it, and nobody else can load it.
 */
export const GROWTH_SECTION_READS: Readonly<Record<GrowthSectionKey, readonly `${HttpMethod} ${string}`[]>> = {
  overview: ["GET /api/growth/overview"],
  customers: ["GET /api/growth/customers"],
  marketers: ["GET /api/growth/marketers"],
  "marketing-targets": ["GET /api/growth/marketing-targets"],
  "marketing-assignments": ["GET /api/growth/marketing-assignments"],
  "my-marketing-assignments": ["GET /api/growth/my-marketing-assignments"],
  "marketing-touchpoints": ["GET /api/growth/marketing-touchpoints"],
  campaigns: [
    "GET /api/promotions",
    "GET /api/promotions/reports",
    "GET /api/promotions/targets",
    "GET /api/growth/campaign-builder",
    "GET /api/growth/campaign-rewards",
  ],
  messaging: ["GET /api/messaging"],
  "gift-cards": ["GET /api/promotions/gift-cards"],
  loyalty: ["GET /api/loyalty/programs", "GET /api/loyalty/repurchase", "GET /api/loyalty/customers/[id]"],
  commission: ["GET /api/commission/rules", "GET /api/commission/report"],
  torob: ["GET /api/growth/torob/shops"],
  settings: ["GET /api/growth/settings"],
};

/** The permission a route+method requires, as declared above. */
export function growthApiPermission(path: string, method: HttpMethod): readonly Permission[] {
  const value = GROWTH_API_PERMISSIONS[path]?.[method];
  if (!value) return [];
  return typeof value === "string" ? [value] : value;
}

/** Whether a member may open a section. */
export function canViewGrowthSection(permissions: ReadonlySet<string>, key: GrowthSectionKey): boolean {
  return permissions.has(GROWTH_SECTION_PERMISSION[key]);
}

/** Whether a member may open the app at all — any section. */
export function canOpenGrowth(permissions: ReadonlySet<string>): boolean {
  return GROWTH_APP_PERMISSIONS.some((permission) => permissions.has(permission));
}

/**
 * The buttons inside the sections. Each is the exact key its endpoint checks,
 * so a button is never shown for a request that would come back 403.
 */
export interface GrowthAbilities {
  manageCampaigns: boolean;
  /** Issue #901: approve and activate a cashback campaign — a liability decision. */
  approveCampaigns: boolean;
  /** Pay a customer's campaign reward out at the till (the loyalty.redeem trust). */
  redeemCampaignRewards: boolean;
  manageLoyaltyPrograms: boolean;
  redeemPoints: boolean;
  issueStoreCredit: boolean;
  payOutStoreCredit: boolean;
  issueGiftCards: boolean;
  redeemGiftCards: boolean;
  manageCommission: boolean;
  /** Commission figures on the dashboard (totals, top sellers). */
  viewCommission: boolean;
  /** The Torob channel: connect, switch publication, disconnect. */
  manageTorob: boolean;
  /** Store the merchant's own Torob token — a credential, so its own key. */
  configureTorob: boolean;
}

export function growthAbilities(permissions: ReadonlySet<string>): GrowthAbilities {
  return {
    manageCampaigns: permissions.has(PERMISSIONS.campaignsManage),
    approveCampaigns: permissions.has(PERMISSIONS.campaignsApprove),
    redeemCampaignRewards: permissions.has(PERMISSIONS.loyaltyRedeem),
    manageLoyaltyPrograms: permissions.has(PERMISSIONS.loyaltyManage),
    redeemPoints: permissions.has(PERMISSIONS.loyaltyRedeem),
    issueStoreCredit: permissions.has(PERMISSIONS.storeCreditIssue),
    payOutStoreCredit: permissions.has(PERMISSIONS.storeCreditPayout),
    issueGiftCards: permissions.has(PERMISSIONS.giftCardsIssue),
    redeemGiftCards: permissions.has(PERMISSIONS.giftCardsRedeem),
    manageCommission: permissions.has(PERMISSIONS.commissionManage),
    viewCommission: permissions.has(PERMISSIONS.commissionView),
    manageTorob: permissions.has(PERMISSIONS.torobManage),
    configureTorob: permissions.has(PERMISSIONS.torobConfigure),
  };
}

/**
 * Compensation is its own boundary inside the dashboard too. `growth.view`
 * opens the overview; the commission card, the commission rows of the
 * activity feed and the payroll-side bridge accounts (۲۳۰۰ salaries payable,
 * ۵۲۱۰ commission expense) are only sent to a member who also holds
 * `commission.view`. Removed on the server, not hidden in the page.
 */
export const COMPENSATION_BRIDGE_CODES: readonly string[] = ["2300", "5210"];

export function redactGrowthOverview(
  overview: GrowthOverview,
  permissions: ReadonlySet<string>,
): GrowthOverview {
  if (permissions.has(PERMISSIONS.commissionView)) return overview;
  return {
    ...overview,
    commission: null,
    bridge: overview.bridge.filter((row) => !COMPENSATION_BRIDGE_CODES.includes(row.code)),
    activity: overview.activity.filter((row) => row.kind !== "commission"),
  };
}
