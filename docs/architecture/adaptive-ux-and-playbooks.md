# Adaptive UX + Ready-to-run Playbooks + Superadmin Template Studio

Canonical trackers: **GitHub #1590 / Linear ESH-233** (consolidates retired #1012 / ESH-117).
Campaign execution belongs to **#901**; marketer/referral ops to **#900**; Tour Studio **#972** is
a *pattern reference*, not a template executor. This document is the Wave-0 audit, compatibility
map, schema/API design and acceptance traceability. It is updated as waves land; nothing here
claims completion that is not implemented and tested.

## 1. What already exists (verified against `main`, do not duplicate)

| Concern | Canonical module | Notes |
|---|---|---|
| Authorization | `src/lib/auth.ts` `requirePermission/requireAnyPermission/requirePermissions`, `src/lib/authorize.ts`, `src/lib/permissions.ts` `effectivePermissions`, `src/lib/membership-authority.ts` | permission re-read from DB every request; revoked prerequisites cascade |
| CRM section gates | `src/lib/crm-permissions.ts`, `src/app/(app)/crm/crm-routes.ts` | `crm.view/manage/configure/merge/export/consent_manage/...` |
| Growth section gates | `src/lib/growth-access.ts`, `src/app/(app)/growth/growth-routes.ts` | `campaigns.view/manage`, `messaging`, `growth.view`, ... |
| App enable/disable | `src/lib/app-availability-service.ts` `effectiveAppAvailability/isAppAvailable` (migration 0128, per **app**) | never per-section |
| Industry | `src/lib/industries.ts` `INDUSTRIES`, `src/lib/industry-profile.ts` `ModuleKey`, `src/lib/industry-guard.ts` `isModuleEnabled` | canonical registry; **no invented keys**; clothing/fashion is #1567 (not in registry yet) |
| CRM tasks/activities | `crm-service.ts` `createActivity` (kinds call/meeting/message/note/task/visit), `updateActivity` | canonical CRM-native task; `assignee_user_id` verified against membership |
| CRM queues | `crm-queues.ts`, `crm-queue-views.ts`, `crm-shared.ts` `CRM_QUEUE_PRESENTATION` | new_leads, stalled_deals, vip_follow_up, at_risk_customers, possible_duplicates, ... |
| CRM saved views | `crm-saved-views-service.ts` `saveView` | canonical saved-view persistence |
| CRM automations | `crm-automation-rules.ts`, `crm-automation-service.ts` | **existing CRM engine**: trigger→condition→(assign / create follow-up task / signal Growth); NOT to be duplicated |
| CRM segments | `crm-segments-service.ts`, `src/lib/segments.ts` `SegmentDefinition` | pure SQL compiler; versioned; consent-aware purposes |
| CRM data quality | `crm-service.ts` `findDuplicates/previewMerge/mergeCustomers`, `crm-data-quality.ts` | merge requires explicit human approval |
| CRM scoring | `crm-scoring.ts` RFM lifecycle, `crm-health.ts` | no invented scores |
| Growth campaign builder (#901) | `campaign-builder.ts`, `campaign-builder-service.ts`, migration `0262` | `growth_campaigns` + immutable locked versions; statuses draft/pending_approval/approved/live/paused/completed/archived; `parseCampaignDefinition`, `simulateCampaign`, `hashCampaignDefinition`. **First slice only**: trigger `pos_sale_settled`, reward `cashback`; reward posting/ledger explicitly NOT shipped in this slice |
| Growth message campaigns (Phase 37) | `message-campaigns-service.ts`, `message-template.ts`, `campaign-audience.ts`, `campaign-channels.ts`, `message-outbox` | **real send path**: consent-filtered `audienceForSegment`, per-recipient snapshot, outbox drain, cost `messageCostRial`, `estimateTriggeredMessageCost`, pause/resume, `campaign_already_launched`, `campaign_has_no_recipients`, `messaging_not_configured`, `AUDIENCE_LIMIT` |
| Message templates | `message-templates-service` (`saveMessageTemplate`), `message_templates` table; closed variable set `{name, shopName, points, credit, discount}` | unknown variables are send-blocking |
| Consent | `crm-service.ts setConsent`, `parties.sms_consent/marketing_consent`, `CHANNEL_PURPOSE`, `SegmentPurpose`, CRM consent section, `crm-consent` | consent checked at execution time |
| Tour Studio pattern | `src/lib/tour-studio.ts`, `tour-studio-service.ts`, `src/app/platform/knowledge/kb-tours-panel.tsx`, `/api/platform/knowledge/tours*` | draft/validation/review/publish, immutable versions, rollback, audit — reused as *pattern* |
| Superadmin | `src/app/platform/**`, `src/lib/platform-auth.ts requirePlatformAdmin`, platform RBAC (`isPlatformAdmin`, role `platform`) | new studio goes here; canonical convention `/platform/<area>` + `/api/platform/<area>`; migration numbering next free `0323` |
| Offline/hybrid | offline sync + lease tables; messaging requires online provider | CRM-native local tasks may work offline where sync allows; **no claiming an offline-queued campaign ran** |
| Money | integer **Rial** storage; `formatMoneyText/useMoney` display Toman/Rial per tenant; `messageCostRial`; exact integer arithmetic | no new wallet/ledger; no direct posting |
| Dates | Shamsi/Jalali display only, `src/lib/jalali.ts`, `JalaliDatePicker`; `app_business_date`, `businessToday`, `todayJalali` | never native `<input type=date>`, never raw ISO to a user |
| Design | `page-chrome.tsx`, `data-table.tsx`, `filters.tsx`, `ui.tsx`, `src/components/ui`, `docs/design-system.md`; `npm run test:design`; `npm run test:visual` | compose, never re-derive; RTL Persian; dark/light; **no new global design changes** |
| Business size | `users` membership (`is_active`, `membership_status`, migration 0170); no existing headcount field | size derived from **active member count** + explicit user override; **defaults only, never a permission gate** |

## 2. What is missing (Wave scope)

- No `playbook_catalog` (typed, versioned, declarative) and no `playbook_instances`.
- No centralized adaptive policy resolver separating entitlements / profile / recommendation /
  presentation / overrides.
- No persisted per-user preferences for Simple/Advanced, My Tools/All Tools, pinned favorites.
- No CRM `templates` section / `/crm/templates`, no `/growth/templates`.
- No Superadmin Template Studio.
- #901 reward **execution/ledger** is not shipped in this repo slice, so Growth playbooks bound to
  cashback/journeys are surfaced as *draft creation + truthful prerequisite*, never as a running
  outbound campaign. Message-campaign playbooks bind to the real Phase-37 send path.
- No inline-AI form assistant for playbooks (deferred; must reuse existing assistant, no parallel
  form system or privileged executor).
- No `clothing` industry key (#1567); adaptive matching degrades safely and records the dependency.

## 3. Architecture

### 3.1 Adaptive context resolver — `src/lib/adaptive-context.ts` (pure)

`resolveAdaptiveContext(input: AdaptiveInputs): AdaptiveContext` separating **five** axes that the
issue requires be kept distinct:

1. `authorization` — actual effective permissions (server-resolved `Set<Permission>`), enabled apps,
   module flags, plan/capability constraints, branch/site scope. **Never** derived from size/industry.
2. `profile` — industry, size, goals, readiness, locale (RTL/fa), business-day context.
3. `eligibility` — per-template `TemplateEligibility` (status + machine-readable reasons).
4. `recommendation` — deterministic ranking (`rankPlaybooks`), no AI call required.
5. `presentation` — density (`simple`/`advanced`), My Tools/All Tools, pinned/favorites, explicit
   user overrides. **Never** widens authorization.

Permissions are always **re-checked server-side** on read/write/launch; the resolver only *reads*
an already server-resolved permission set to compute what to show. A size profile can never grant
a permission; a restricted member never sees a launch control the server would refuse.

### 3.2 Playbook catalog — `src/lib/playbooks/*`

One declarative, versioned catalog. Seed definitions live in typed code initially (repo convention,
see #901); **Studio persistence** layers on top via `playbook_templates` (below) without forking.

`PlaybookTemplate` (see `types.ts`): stable `key`, semantic `version`, `schemaVersion`, `owningApp`
(`crm`|`growth`), Persian `fa` + optional `en`, `businessGoals`, `tags`, `supportedIndustries`
(`"all"` or registry keys), `sizeDefaults`, `requiredCapabilities`, `requiredData`, `requiredPermissions`,
`requiredApp`, `quickInputSchema` (typed; **no JSON/rule-graph input**; no arbitrary code/SQL),
`preflight`, `executionBinding` (two canonical executor types only), `measurement`, `publicationState`
(`draft`|`review`|`published`|`archived`), `availability`. **No arbitrary JavaScript, SQL, unsafe
expressions, elevated access, or unsandboxed execution.**

Two executor types only (no parallel universal automation runtime):
- **CRM executor** `crm.*`: authorized CRM task/queue/saved-view/assignment/activity; may hand a
  *draft* to Growth via existing contracts; **never sends marketing, never moves money**.
- **Growth executor** `growth.*`: existing #901 campaign primitives / Phase-37 message campaigns;
  never a second engine.

### 3.3 Preflight & safety — `src/lib/playbooks/preflight.ts`

Separated pure checks + DB reads. Always truthful `unknown` (rendered نامشخص), never `0`.
- total vs consent-qualified reachable audience; missing/suppressed contacts; exclusions;
- source-data freshness; required permissions; capability/app readiness; branch scope;
- estimated vs actual cost (integer Rial; `unknown` not zero); reward/discount liability;
- send frequency / limits / quiet windows; overlapping workflows; approval requirement;
- stop/pause/rollback; expected-outcome (KPI) definitions + baseline + measurement window + denominator.

### 3.4 Instances — migration `0323_playbooks.sql`, `playbook-instances.ts`

`playbook_instances`: tenant + branch/site scope, `template_key`, immutable `template_version`
+ `config_snapshot`, initiator + approver, executor app + `executor_ref`, `idempotency_key`
(unique per business; retry/replay-safe), actual lifecycle
(`draft|pending_approval|scheduled|running|paused|completed|failed|canceled`), timestamps,
`last_error`, `retry_count`, `audit` (human-readable). **A published template change never mutates a
launched instance.** Valid lifecycle transitions enforced. RLS policy in same migration.

### 3.5 User preferences — `playbook_preferences`

Per (business, member): density simple/advanced, myTools, pinned, favorites, dismissed. RLS.

### 3.6 Superadmin Template Studio

`/platform/template-studio` + `/api/platform/template-studio/*`, `requirePlatformAdmin`, separate
author/edit (`template_studio.edit`: engineer/owner) vs publish (`template_studio.publish`: owner
only + recent re-auth) permissions. No-code **approved blocks only**
(`trigger → condition → CRM task | Growth action → approval → result`), typed field
config/defaults/validation, targeting validated **server-side**, synthetic simulation
(solo/small/large × industry × capability × role; **no production writes/sends/charges**),
draft→validation→review→publish→staged rollout→immutable versions→diff→audit→rollback,
analytics from real events.

**Landed bounded persistence slice (migration `0352_playbook_template_studio.sql`):**
`playbook_templates` + append-only `playbook_template_revisions` (exempt platform catalogue tables
in `src/lib/tenant-tables.ts`) govern the existing canonical template keys. The API validates
whitelisted typed definitions server-side (`parseStudioTemplateInput`, no arbitrary SQL/JS and no
execution-binding changes), enforces required `expectedVersion` concurrency on updates/publish/rollback + semantic version bumps,
previews the synthetic simulation matrix without writes/sends, publishes only definitions that pass
`validateForPublish` + `simulationProblems`, audits every save/publish/rollback/archive into
`platform_audit_log` inside the same mutation transaction, and rolls back by appending a previously-published revision as a new version.
`/api/playbooks` merges the live published revision over the typed seed catalogue, so a Studio
publish/rollback changes tenant galleries while drafts/archived rows stay invisible and launched
instances keep their immutable `template_version` snapshots. The V18/V19/V20 Persian RTL page edits
copy/availability/steps/setup/safety metadata, shows version history, structural diff and replayable
step-up on stale auth. **Remaining follow-up:** full no-code approved-block builder/new keys outside
the seed catalogue, staged rollout cohorts, analytics from real events, and owner-approved visual
baselines/CI evidence.

## 4. Security & consent (mandatory)

Tenant/branch/site isolation + RLS; server-side permission re-check on page/API/worker/AI-MCP;
separate view-preview / configure / approve / launch / send / financial-result permissions; marketing
consent + suppression + opt-out re-checked at execution time; quiet windows + frequency caps;
budget caps + reward liability + provider charges + approval thresholds via #901/accounting
(**no new wallet/ledger/reward engine; no direct financial-table posting**); idempotent retry;
no duplicate sends/tasks/rewards; complete audit; offline restrictions respected.

## 5. Measurement truthfulness

KPIs tied to real source events; distinguish **pipeline-influenced vs attributed vs incremental
uplift vs confirmed accounting revenue**; settled/completed orders net of refunds/returns;
baseline + window + denominator + freshness + source refs + attribution confidence + estimated vs
actual cost; `unknown` not zero; no fabricated ROI/brand-lift/uplift/audience/conversion;
ROI/causal claims require defensible comparison/control.

## 6. Acceptance traceability matrix (live)

Status: `not-started` | `in-progress` | `verified` | `blocked`. Nothing is `verified` without a
passing test/build + runtime evidence on the branch. This is the source for the GitHub/Linear
checklists.

### Top-level completion gates (#1590 §17 + inherited #1012)

| ID | Requirement | Implementation | Test evidence | Status |
|---|---|---|---|---|
| G1 | Adaptive across solo/small/growing/org | `adaptive-context.ts`, `businessSizeProfile` | `adaptive-context.test.ts` | in-progress |
| G2 | Industry/goal accurate; permissions independent of size | `eligibility.ts` | `eligibility.test.ts` | in-progress |
| G3 | CRM+Growth task-first, no-data safe | existing queues retained; featured home sections built but held back for a valid baseline | design/loading lint | in-progress |
| G4 | My Tools/All Tools, favorites, Simple/Advanced | `presentation`, `playbook_preferences` | — | not-started |
| G5 | Both galleries | `/crm/templates`, `/growth/templates` (search, goal/readiness/channel filters, deep links, detail sheet, preflight+launch) | design/loading lint | in-progress (visual/a11y evidence pending) |
| G6 | #1012 discovery+preview+quick-launch | `preflight.ts`, quick wizard | — | in-progress |
| G7 | 15–20 functional playbooks | `catalog.ts` + executors + tests | `catalog.test.ts`, executor tests | in-progress |
| G8 | ≥1 CRM + ≥1 Growth end-to-end, trustworthy | CRM executor + Growth message-campaign adapter | integration test | in-progress |
| G9 | Missing capabilities disable safely | `eligibility` | `eligibility.test.ts` | in-progress |
| G10 | No duplicate engine | reuses canonical services | `crm-app-boundaries`, arch test | verified |
| G11 | Studio author/validate/publish/target/version/rollback | `studio.ts`, `studio-persistence.ts`, `studio-service.ts`, migration 0352, `/api/platform/template-studio/*`, V18 `/platform/template-studio` | `studio.test.ts`, `studio-persistence.test.ts`, `template-studio/route.test.ts`, `template-studio/page.test.tsx` | in-progress (no-code block builder/staged rollout/analytics pending) |
| G12 | Active instances immutable across publish | `template_version` snapshot | — | in-progress |
| G13 | Inline AI same forms, no escalation | — | — | not-started |
| G14 | Tenant/branch isolation; approval; consent | RLS + permission re-check | tenant-isolation test | in-progress |
| G15 | Financial reconcile | `measurement.ts` (settled-only, net of reversals, four revenue classes) | `measurement.test.ts` | in-progress (ledger row via #901) |
| G16 | Cloud/mobile/desktop/hybrid/offline | no offline campaign claim | — | not-started |
| G17 | RTL/Jalali/a11y/responsive visual | design system + `test:design`/`test:visual` | — | in-progress |
| G18 | Full CI/E2E green | — | — | not-started |
| G19 | Docs/operational guidance | this doc | — | in-progress |
| G20 | Reviewed+merged+runtime verified | — | — | not-started |
| G21 | Both trackers final evidence | GitHub #1590 + Linear ESH-233 | — | in-progress |

### Inherited #1012 P0/P1/P2 (condensed; full list preserved on #1590)

P0 featured 4–6 + View-all; full galleries; safe preview; working CRM playbooks + Growth via real
primitives; P1 preflight+2–4 inputs, approval/scheduling, instances, manage/pause, idempotency,
10+ eligible, source-backed metrics; P2 favorites/custom copies, industry recommendations,
Superadmin publish/version governance. See `docs` on #1590 for verbatim original.

## 7. Wave plan (this session)

- **Wave 0** ✅ this doc + audit.
- **Wave 1** adaptive context + preferences (scaffold) + tests.
- **Wave 2** canonical catalog + validation + eligibility + deterministic ranking + tests.
- **Wave 3** preflight + CRM executor + Growth adapter + instance persistence + idempotency + tests.
- **Wave 4** seed 15–20 + industry-aware recommendations + source-backed metrics mapping.
- **Wave 5** Superadmin Studio read/simulate + governance skeleton. (Full no-code builder: follow-up.)
- **Wave 6/7** inline AI + E2E + offline + security matrix + CI + docs. (Tracked; not claimed.)

### Studio + measurement contracts (landed, pure, tested)

- `src/lib/playbooks/studio.ts` — publish gate (`validateForPublish`: nothing
  invalid is offered as executable), semantic version bump, structural version
  diff, immutable published version, synthetic targeting matrix
  (solo/small/large × industry × restricted role × no-messaging × no-customers
  × disabled app) via `simulateTemplate` — writes nothing, sends nothing;
  rollback-to-earlier-published only.
- `src/lib/playbooks/measurement.ts` — `measureKpi` / `rateResult` /
  `settledRevenueResult` / `summarizeByRevenueClass`. Settled-only, net of
  reversals, inside the window; `0/0` is `null` (نامشخص); uplift/ROI is `null`
  unless a baseline **and** control exist; pipeline value is never revenue.
- Tests: `studio.test.ts`, `measurement.test.ts`.

### Known blockers to the UI/Studio screens (not code gaps)

1. **Desktop staged-runtime gate**: 322 MiB ceiling is already filled by `main`;
   this branch's one consolidated API route forced a minimal 322→323 MiB bump
   (flagged for owner sign-off, since #1567 said "no further increases"). New
   pages/routes for the galleries + Studio will need an explicit budget
   decision.
2. **Visual baselines**: the two home-page featured sections are approved in
   principle, but a local `--update` in this environment (a) rewrote 23
   unrelated screens and (b) rendered the Growth page's cloud-connect gate
   instead of the overview — i.e. it was not a valid recording. They are
   therefore **held back** (the component is built and lint-clean) until the
   baseline can be recorded in the CI-equivalent fixture. The galleries and
   Studio are new routes and are not in the baseline set.
3. **Linear ESH-233**: no CLI/token in this environment; GitHub #1590 is the
   only live tracker updated.
4. **#901 reward execution/ledger**, **#900 referrals**, `clothing` (#1567),
   renewal-date source, reliable cart events — surfaced as truthful
   `requires_setup`, not faked.
