# V10 global application shell

Status: verified on staging at `sha-7283fe7` (61/61 browser checks, see
`docs/design/dashboard-v10/`). This is the architecture map for the V10 shell
work (`feat/global-shell-v10`, PR #1646, issue #1645).

## 1. One shell, one mount

```
src/app/layout.tsx
  └─ PersistentTenantAiProvider
       └─ authenticated layouts: src/app/dashboard/layout.tsx + src/app/(app)/layout.tsx
            └─ WorkspaceShell                      src/app/dashboard/workspace-shell.tsx
                 ├─ DashboardSidebar              src/app/dashboard/dashboard-sidebar.tsx
                 │    ├─ SidebarProvider + SidebarShellBridge (toggle/state events)
                 │    ├─ SidebarBrand (brand, branch)
                 │    ├─ WorkspaceRail (global nav + embedded app sections)
                 │    │    ├─ Dashboard / My Workspace
                 │    │    ├─ Accounting / CRM / Growth / Website launchers
                 │    │    ├─ current app's section NavGroup (AccountingAppNav, AppShellNav, WorkspaceAppNav)
                 │    │    ├─ Tools: conversations
                 │    │    └─ Settings: one entry
                 │    └─ footer: the one ProfileUserMenu
                 ├─ TenantAssistantFrame
                 │    ├─ legacy ?aiPanel= full AiChatHub (management only)
                 │    └─ GlobalAiDock (one instance, every page)
                 └─ DashboardMain
                      ├─ GlobalTopBar (toggle, breadcrumbs, AI search, wallet, theme, notifications, avatar)
                      ├─ notices
                      └─ one primary scroller: LTR box, RTL page content
```

There is no second desktop sidebar, no per-app header and no per-page chat
engine. `AccountingAppNav`, `CrmAppNav`/`AppSectionNav`, `GrowthAppNav`,
`WebsiteAppNav` and `WorkspaceAppNav` are rendered **inside** the one global
rail's `data-app-sections` block. Their light-rail colours are overridden by
the V10 rail module so they remain legible on the dark surface.

## 2. Shell controls and their real service

| Control | Implementation | Service / contract |
|---|---|---|
| Sidebar toggle | `GlobalTopBar` dispatches `biza:sidebar:toggle`; `SidebarShellBridge` calls `useSidebar().toggleSidebar` | existing `SidebarProvider`/`Sidebar` primitive; `Ctrl/Cmd+B` unchanged |
| Sidebar state label | `biza:sidebar:state` with `{expanded, mobile}` | browser-only UI state |
| Breadcrumbs | `usePathname` + flat `navItems` from `WorkspaceShell` | route table; no new API |
| Branch | existing `BranchSwitcher` in the rail | `/api/locations/active`, `/api/auth/switch-location` |
| Wallet | `CreditBadge caption` in the top bar | `/api/billing/wallet`, link `/settings/billing` |
| Notifications | rebuilt `NotificationBell` panel | `GET /api/notifications/inbox?limit=200`, `PATCH /api/notifications/inbox` |
| Theme | existing `ThemeToggle` | `next-themes` localStorage |
| Profile / shift | `PlatformUserMenu` + existing `ShiftButton` | `/api/shifts/active`, `/api/shifts/*`; `/settings/profile`; logout routes |
| Lock / biometric | moved from the rail footer into the profile menu for PIN roles | existing components |
| AI | `GlobalAiDock` uses `PersistentTenantAiChat` | `/api/ai/chat` (SSE), `/api/ai/conversations`; page context via `routePath` + `appFocus` |
| App availability | launcher state badges | existing `effectiveAppAvailability` / permission registry |

## 3. Notifications contract

- `InboxEntry`: `id`, `eventKey`, `severity` (`info|important|critical`),
  `title`, `body`, `url`, `createdAt`, `readAt`.
- The panel shows the unread count from the API, never a client-computed
  number. `خواندن همه` sends `PATCH {}`; opening a row sends `PATCH {id}`.
- Tabs are `همه`/`خوانده‌نشده`; severity selects the icon tone; the group label
  comes from `NOTIFICATION_EVENTS[eventKey].group` and
  `NOTIFICATION_GROUP_LABELS`.
- Loading uses skeletons; empty, offline, 401/403 and generic errors are
  distinct. Radix owns outside-click, Escape and focus return.
- Footer goes to `/settings/notifications`, the existing notification settings.

## 4. AI contract

- One `usePersistentTenantAiChat()` state is created by the root provider. The
  dock is mounted once by `TenantAssistantFrame`; the legacy `?aiPanel=` route
  still opens the full management workspace and is the only exception.
- Dashboard cards and scope tabs dispatch `biza:ai:ask` and `biza:ai:scope`.
  Top-bar search and `Ctrl/Cmd+K` dispatch `biza:ai:focus`; the rail's
  conversations link dispatches `biza:ai:history`. No page mounts chat.
- The selected app scope is passed as `appFocus`; `routePath` remains the
  provider's pathname. The server re-authorizes every tool call and keeps
  propose→approve, audit and consent flows.
- No prototype response simulator is imported or shipped.

## 5. Scrolling

`DashboardMain` renders one primary scroller for non-home pages with
`[direction:ltr]` and an inner `dir="rtl"` wrapper. The dashboard home's
`.home` is LTR and `.canvas` is RTL. The sidebar's `SidebarContent` is the only
other scroller. This places the page scrollbar at the main column's right edge
(beside the rail) instead of the far left of the viewport.

## 6. Responsive and collapsed rail

- 264px at >=1251, 246px at 1001–1250, 224px at 768–1000, 78px collapsed,
  286px off-canvas drawer below 768.
- Collapsed: labels are `sr-only`, icons centre, the branch becomes the
  reference's 50x44 colour-dot tile, the footer is the avatar only, and every
  global/app row has a tooltip/title.
- The top bar toggle is always present; on mobile it opens the off-canvas rail
  (`aria-controls="dashboard-sidebar"`, state-aware label). Backdrop, Escape and
  the drawer close button work.
- App section menus inherit the dark rail treatment and keep their active row.

## 7. Verification / gaps

- `npm run test:design` and the source contracts cover the one-shell rule, the
  one settings entry, the dock event bridge, the collapsed branch tile and the
  no-second-chat rule.
- The staging run (`docs/design/dashboard-v10/verification-report.json`) checks
  one sidebar, one settings entry, one dock, collapsed width/labels/branch,
  notification header/filters/mark-all/footer, profile identity + shift, LTR
  outer scroller, every app route's active launcher and embedded sections, the
  POS screen, a workspace-eligible tenant, 1280/1024/768/390/360 rails, the
  286px drawer and dark mode. 61/61 passed; no 5xx responses during the run.
- Visual baselines were re-recorded on the pinned CI Chromium for the approved
  redesign (`docs/design/visual/`). The staging verification set (desktop,
  collapsed rail, notifications, profile, mobile drawer, dark) is under
  `docs/design/dashboard-v10/`.
- Remaining product follow-ups: server-side dashboard preferences; period-aware
  CRM/Growth/Workspace reads; CMS totals instead of first-page counts.
- Linear is not connected in this environment; GitHub issue #1645 and PR #1646
  are the tracking source of truth.
