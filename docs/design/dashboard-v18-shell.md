# V18 dashboard shell — phase 1 (shell + dashboard)

This is the first V18 slice. It is **flag-gated** (`UI_V18=1`) and scoped to
`/dashboard`; the four app routes and shared settings/workspace pages keep the
V16 chrome until their own menus are ported. Production defaults to V16.

Reference: `docs/design/bizamiz-dashboard-v18.html`.
Stylesheet: `src/app/dashboard/v18/v18.css` (scoped to `.v18-root` /
`.v18-popover`; no global token changes).

## What is V18 in this phase

| Surface | Real source |
|---|---|
| Sidebar brand, profile, shift dot | session + `/api/shifts/active` |
| Branch / credit context card | `/api/locations/active`, `/api/auth/switch-location`, `/api/billing/wallet?ledger=0` |
| Topbar breadcrumbs | the server-built navigation (`navItems`) |
| Command palette (Ctrl/Cmd+K) | pages from `navItems`; `/api/parties?role=Customer&q=`; `/api/workspace/search?q=`; `/api/ai/conversations?mode=dashboard&q=` |
| Notifications | `/api/notifications/inbox` (`GET`, `PATCH`; filters are client-side) |
| Dashboard KPIs / chart / attention | `GET /api/dashboard/home?period=today|week|month` (server-rendered first payload) |
| AI dock, transcript, history, modes | `POST /api/ai/chat` (SSE), `/api/ai/conversations`, `/api/ai/modes` via `usePersistentTenantAiChat` |
| App tiles | `home.apps` from the dashboard payload |

No mock KPI, sample series, fabricated branch or scripted AI reply ships in the
V18 components. A failed read renders its own error/retry state; a permission
refusal renders the API's honest unavailable state.

## Known gap (deliberately not faked)

The reference palette also lists products and invoices. There is **no unified
entity-search endpoint** for them, and the existing list routes do not expose a
permission-scoped `q` contract for both. Those groups are omitted rather than
filled with placeholder rows. The exact contract needed is:

```
GET /api/search?q=<string>&limit=<1..20>
→ 200 {
    groups: [{
      kind: "product" | "order" | ...,
      items: [{ id, title, subtitle, href, badge? }]
    }]
  }
```

It must reuse the same permission-scoped list services as the app screens.

## Rollout

1. Set `UI_V18=1` on **staging only**; `/dashboard` renders this slice.
2. Verify light/dark, RTL, 1440/1024/768/390, empty/error states, command
   palette, notifications and the AI dock.
3. Port each app's menu/body in follow-up PRs, then delete the V16 shell and
   the reference file.
