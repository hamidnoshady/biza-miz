# Dashboard V9 — audit and API contract

Status: staging implementation (2026-12-04). This file is the reviewable audit
behind `src/app/dashboard/dashboard-home.tsx` and
`src/app/api/dashboard/home/route.ts`. It records what exists, what the V9
reference asks for, and the remaining gaps rather than claiming parity that is
not there.

## 1. Render path

```
/dashboard (server component)
  └─ buildDashboardHome()                  src/lib/dashboard-home-service.ts
       ├─ accounting  → getLedgerOverview + v_sales_by_day + inventory
       ├─ crm         → crmOverview()
       ├─ growth      → growthOverviewForSession() + redactGrowthOverview()
       ├─ website     → cmsWebsiteOverview() + integration_connections
       └─ workspace   → workspaceAccessFor() + getWorkspaceDashboard()
  └─ <DashboardHome initial={home} />       client canvas
       ├─ /api/dashboard/home?period=…      refresh after period change
       └─ <DashboardAiDock />               one PersistentTenantAiChat instance
```

The service owns its tenant scope (`withTenant`) because a Server Component
render has no HTTP `withTenantScope` wrapper. The API route also wraps the
handler, so the scope is nested but harmless. The regression test
`src/lib/dashboard-home-shared.test.ts` plus `dashboard-home.test.ts` pins the
period window and the explicit scope.

## 2. Component audit

| Component | V9 reference | Existing implementation | Backend / API source | Change made / remaining |
|---|---|---|---|---|
| Application sidebar | 222px dark-green rail, brand, section labels, lime active row, account card | Shared shadcn `Sidebar` (256px, light) with workspace/app launchers, branch, credit, notifications, account, shift/lock | `DashboardSidebar`; navigation registry and permissions | **V9 skin added only on `/dashboard`**: dark tokens, brand, section labels, lime active row, tools (history/customize/settings), account card, 222/190/64px breakpoints. Other routes keep the old shell. |
| Top navigation | 62px white bar: breadcrumbs, search, date, theme, history, avatar | Desktop had no top bar; mobile-only header | session role/name, `ThemeToggle`, `PlatformUserMenu`, existing branch/date | **New `V9DashboardTopBar`** on `/dashboard`: breadcrumbs, search (opens the dock), date, theme, history (opens dock history), avatar. Branch/notifications remain in the rail header. |
| Dashboard heading | Eyebrow, 24px title, description, two actions | Implemented | static copy + server data | Matches; actions are refresh and the real customization drawer. |
| AI summary hero | Green gradient, kicker, headline, dynamic line, three actions, signal side card | Implemented | `data.hero` from sales + top alert | Matches. Hero facts are real; no demo numbers. |
| Metric cards | 4 cards, icon, value, hint, “بپرس” | Implemented | scope metrics from the services above | Matches. Money uses the business display unit; counts are Persian digits. |
| Charts | Line for sales, horizontal bars for distributions | Implemented | `v_sales_by_day`; CRM lifecycle; campaign states; CMS content; workspace counts | Sales line and bars are real. Period affects the line; snapshot scopes say so in the section note. |
| Actionable priorities | Ranked rows with links | Implemented | accounting/crm/growth/website/workspace alerts | Links point at the owning app. Attention KPI counts items, not alert categories. |
| Application cards | 5 app tiles | Implemented | permission + app availability | Cards are permission-filtered; unavailable scope is not shown as operational. |
| AI assistant | V9 floating dock, expanded composer, transcript, full view, history, mode | Shared `PersistentTenantAiChat` + custom V9 dock | `/api/ai/chat`, `/api/ai/conversations` | One chat state. Shell search/history and Ctrl/Cmd+K open the same dock. Legacy `?aiPanel`, `?ctx`, `?conversation` still open the full chat workspace. |
| Preferences | Customize drawer | Implemented (localStorage) | no user-preferences API | Works per browser. **Gap:** not persisted server-side per user/business. |

## 3. API contract

`GET /api/dashboard/home?period=today|week|month`

- Auth: `ai.use` (the same entitlement that opens `/dashboard`).
- Scope: every app block is additionally filtered by its own permission:
  - accounting: `ledger.view`; low stock additionally `inventory.view`
  - crm: `crm.view`
  - growth: `growth.view`; commission redacted without `commission.view`
  - website: `website.view`; CMS data only with `cms.view`
  - workspace: `workspace.view` + `workspaceAccessFor`
- Response: `{ home: DashboardHomeData }` (`src/lib/dashboard-home-shared.ts`).
- Money: integer Rial strings; the client formats with `useMoney` (business
  display unit). No currency is hard-coded in the response.
- Dates: the business date (`businessToday`) is «today». `week` is the seven
  inclusive days ending today. `month` starts on the first day of the current
  **Shamsi** month. The sales bucket is `v_sales_by_day`, which uses
  `app_business_date` (branch timezone + business-day start).
- `generatedAt` is an ISO instant; the UI shows the Tehran/Jalali date and a
  local time.

### Source windows (important)

| Metric | Source | Window / scope |
|---|---|---|
| Sales, orders, chart | `v_sales_by_day` | selected period, all branches (business-wide; branch partition is a gap) |
| Receivables, cash, cheques | `getLedgerOverview` | ledger scope (business-wide, fiscal-year-aware) |
| Low stock | active branch inventory | current snapshot |
| Customers, leads, cases, overdue tasks | `crmOverview` | rolling 30-day / current snapshot as that service defines |
| Campaigns, points, commission | `growthOverviewForSession` | 30-day / current snapshot; repurchase per active branch |
| Pages, posts, products, pending orders | `cmsWebsiteOverview` | first 20/50 documents the CMS returns; not a site-wide total |
| Projects, tasks, approvals | `getWorkspaceDashboard` | member visibility, current snapshot |

The UI disables the period switch on snapshot-only scopes and prints a note;
it never claims a snapshot changed because the date range changed.

## 4. AI integration

- The dock reads `usePersistentTenantAiChat()` — the same `useAiChat` instance
  mounted by the root `PersistentTenantAiProvider` and used by the side
  assistant on every other page. There is no second stream or local simulator.
- Sending from the dock calls `chat.sendMessage` (POST `/api/ai/chat`, SSE).
  The selected dashboard scope is passed as `appFocus`; `routePath` stays
  `/dashboard`. The server validates permissions and owns tool execution.
- Top-bar search, `Ctrl/Cmd+K`, and the rail's «گفتگوهای من» dispatch
  `biza:dashboard:focus` / `biza:dashboard:history`; the dock focuses its
  composer or opens the history popover. The rail's «شخصی‌سازی» dispatches
  `biza:dashboard:customize`; the page opens the same drawer as the header
  button. Constants live in `src/lib/dashboard-events.ts`.
- History is read from `/api/ai/conversations`; loading a conversation reuses
  `chat.loadConversation`. Proposals still go through `applyProposal`, the
  audited confirmation path; the dock never mutates business data directly.
- Staging has no AI provider configured, so a real send returns the product's
  503 «سرویس هوش مصنوعی هنوز آماده نشده است» — verified, not hidden. Production
  uses the existing LiteLLM gateway.

## 5. Known gaps / follow-ups

1. **Period coverage is partial.** CRM, Growth, Website and Workspace are
   snapshots from their own services. A true period-aware CRM/Growth/Workspace
   read model is a backend follow-up, not a browser calculation.
2. **Branch partition is partial.** Sales and low stock follow the active
   branch; the ledger is business-wide by design; CRM is business-wide; Growth's
   repurchase is per branch while its campaigns are business-wide. Each card's
   hint names its scope («شعبهٔ فعال» / «کل کسب‌وکار»). A single branch selector
   that re-reads every service with an explicit branch id is the follow-up.
3. **Preferences are per browser.** `localStorage` stores section visibility;
   there is no saved dashboard preference API.
4. **Website totals are first-page counts**, not `totalDocs`; the UI labels
   them as the last 20/50 read, not as totals.
5. **Visual parity is not pixel-identical.** The shared shell has real
   operational controls (credit, branch, notifications, setup reminders,
   shift/lock) that the static reference does not show. The V9 skin keeps them
   available and moves the visual language (dark rail, lime active row,
   top bar) closer to the reference without removing a workflow.
6. **Setup notices** can dominate the first screen for a business with an
   unfunded wallet or an unfinished import. They are real warnings, not demo
   chrome; a compact variant is a follow-up visual task.

## 6. Verification

- Design lint + primitive lint + loading coverage: pass.
- Dashboard shared/service contract tests: pass.
- Staging: `https://staging.bizamiz.ir/dashboard` with the seeded café owner;
  real figures, scope tabs, period switch, customization drawer, no console
  errors. AI dock sends to the existing `/api/ai/chat`; staging has no AI
  provider configured, so it shows the product's controlled 503 message.
