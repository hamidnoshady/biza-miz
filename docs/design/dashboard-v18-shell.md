# V18/V19 dashboard shell — global shell, dashboard and accounting cockpit

This is the V18/V19 shell slice. It is **flag-gated** (`UI_V18=1`). When the
flag is on it is the one authenticated shell for `/dashboard`, every app route
under `src/app/(app)` and the shared workspace/settings areas. Production
continues to run the V16 fallback until the flag is promoted.

Reference: `docs/design/bizamiz-dashboard-v18.html`.
Accounting cockpit reference: `docs/design/bizamiz-accounting-v19.html`
(**not present in this checkout**; the cockpit was built from the written V19
brief and the shared V18 token set).
Stylesheet: `src/app/dashboard/v18/tokens.css` (scoped to `.v18-root` /
`.v18-popover`; no global token changes, no page-level CSS modules, no
`!important`).

## What is V18/V19 in this phase

| Surface | Real source |
|---|---|
| Sidebar brand, profile, shift dot | session + `/api/shifts/active` |
| Branch / credit context card | `/api/locations/active`, `/api/auth/switch-location`, `/api/billing/wallet?ledger=0` |
| In-app collapsible menus | the owning app's own section table (`accountingWorkspaceGroups`, CRM/Growth/Website nav tables) |
| Topbar breadcrumbs | the server-built navigation (`navItems`) |
| Command palette (Ctrl/Cmd+K) | pages from `navItems`; `/api/parties?role=Customer&q=`; `/api/workspace/search?q=`; `/api/ai/conversations?mode=dashboard&q=` |
| Notifications | `/api/notifications/inbox` (`GET`, `PATCH`; filters are client-side) |
| Dashboard KPIs / chart / attention | `GET /api/dashboard/home?period=today|week|month` (server-rendered first payload) |
| AI dock, transcript, history, modes | `POST /api/ai/chat` (SSE), `/api/ai/conversations`, `/api/ai/modes` via `usePersistentTenantAiChat` |
| App tiles | `home.apps` from the dashboard payload |
| Accounting cockpit | `/api/ledger/overview`, `/api/ledger/shift-sales`, `/api/ledger/fiscal-years`, `/api/ledger/fiscal-readiness`, `/api/ledger/entries`, `/api/ledger/entries/:id` |

No mock KPI, sample series, fabricated branch or scripted AI reply ships in the
V18/V19 components. A failed read renders its own error/retry state; a
permission refusal renders the API's honest unavailable state.

## Known gaps (deliberately not faked)

- The dashboard reference palette lists products and invoices. There is **no
  unified entity-search endpoint** for them, and the existing list routes do not
  expose a permission-scoped `q` contract for both. Those groups are omitted
  rather than filled with placeholder rows. The exact contract needed is:

  ```
  GET /api/search?q=<string>&limit=<1..20>
  → 200 {
      groups: [{
        kind: "product" | "order" | ...,
        items: [{ id, title, subtitle, href, badge? }]
      }]
    }
  ```

- `POST /api/ledger/fiscal-years` accepts only `{ year }`; the twelve periods and
  the start/end dates are derived by the server. The V19 modal therefore chooses
  the Jalali year through the shared picker and shows the exact range the server
  will create. Free-form `startsOn`/`endsOn` would need a schema/service change
  and are not sent.

## Rollout

1. Set `UI_V18=1` on **staging only**; every route renders this shell.
2. Verify light/dark, RTL, 1440/1280×800/768/375, empty/error states, command
   palette, notifications, the AI dock and the accounting cockpit.
3. Promote only after the app-by-app menus and the V19 sections have been
   checked; then the V16 fallback and its CSS modules can be deleted.
