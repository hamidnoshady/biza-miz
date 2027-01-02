# Design system — the app's visual canon

**This document is the normative description of what the product looks like.** It is backed
by the approved reference screenshots described under "Reference screenshots" below — those
images are the ground truth; when prose and screenshot disagree, match the screenshot. The
pre-2026-09 images are archived under
[`docs/design/reference/archive-2026-09/`](design/reference/archive-2026-09) and are
historical, not normative. The classes
quoted here are copied from the shared primitives, which are the other normative half:

- [`src/app/dashboard/page-chrome.tsx`](../src/app/dashboard/page-chrome.tsx) — `PageShell`,
  `PageHeader`, `SectionCard`/`cardClass`, `overlayPanelClass`/`popoverPanelClass`,
  `TabBar`/`TabPanel`, `EmptyState`, `StatusBadge`, and the skeleton family
  (`LoadingSkeleton`, `SectionCardSkeleton`, `KpiRowSkeleton`, `DashboardPageSkeleton`)
- [`src/app/dashboard/section-nav.tsx`](../src/app/dashboard/section-nav.tsx) — the in-page
  rail/strip menu
- [`src/app/dashboard/ui.tsx`](../src/app/dashboard/ui.tsx) — `inputClass`, `Field`,
  `ErrorBox`, `InfoBox`
- [`src/components/ui/*`](../src/components/ui) — shadcn layer (`Button`, `Input`, …)
- [`src/app/globals.css`](../src/app/globals.css) — the tokens

**Never restate these classes by hand when a primitive exists — compose the primitive.**
The recipes below exist so an agent can *recognise* the language and so a restyle is one
edit, not because copying them into a page is acceptable.

## Reference screenshots

**The approved visual reference is the 2026-09-18 screenshot set** (Orders, POS,
Inventory, Menu/file import, Accounting trial balance, Business settings). Those
six images define the target appearance of every tenant-facing screen.

> **Availability note.** The six images were supplied to the agent that wrote
> this revision **in conversation only** — they were never delivered as files to
> the working tree, so they could not be committed. The rules below were derived
> by reading them directly; they have **not** been pixel-compared against a
> stored copy, and no such copy is claimed to exist in this repo. If you have
> the originals, add them under `docs/design/reference/` with the filenames in
> the table below and delete this note.
>
> This note is enforced, not merely written down:
> `src/app/reference-screenshots.test.ts` fails if the files appear and the note
> stays (the canon would be claiming they are missing), and also if the note is
> removed while the files are still absent (the canon would be implying a
> pixel-comparison that never happened). When you add the images it will tell
> you to do the comparison, record it in `docs/design/test-results.md`, and then
> retire both the note and itself.

| Expected filename | App / screen | What it establishes |
| --- | --- | --- |
| `orders-queue.png` | Accounting → سفارش‌ها | Page header with icon chip and actions; full-width search; amber-selected chip row; order-queue card; **two** rich empty states (amber icon chip, bold title, muted explanatory line) |
| `pos-sell-screen.png` | Accounting → صندوق (فروش) | The approved **dense operational variation**: category chips, product cards with amber-selected border, cart panel, amber CTA. Not a template for ordinary pages |
| `inventory-warehouses.png` | Accounting → انبار | Section nav rail with grouped labels; amber eyebrow above the card title; add-form card; filter chips + search; data table; `فعال` / `۱۸ قلم` status badges |
| `settings-menu-import.png` | Settings → منو و ورود فایل | Section nav; stacked cards; form controls; file upload row; teal-tinted information callout |
| `accounting-trial-balance.png` | Accounting → تراز آزمایشی | Grouped rail nav; table density and header wash; numeric columns in Persian digits with «تومان»; green dotted «متوازن» pill; amber eyebrow |
| `settings-business.png` | Settings → کسب‌وکار و شعبه | Section nav with grouped labels; stacked form cards; the money-unit control where the selected option is amber-100 filled with its example beneath |

### Superseded references

The pre-2026-09 images previously listed here described the same language but an
older spelling of it (notably `bg-stone-50` table headers, since replaced by the
warm token wash). They have been **archived** to
[`docs/design/reference/archive-2026-09/`](design/reference/archive-2026-09)
rather than deleted, because several are still the only picture of a screen the
new set does not cover (the SearchableSelect popover, the dashboard overview's
charts). Treat them as *historical*: where an archived image and the rules below
disagree, the rules win.

## The language in one paragraph

A warm stone canvas slightly darker than the white cards that sit on it, separated by
one-pixel warm hairlines and a one-pixel warm shadow — nothing floats. Everything is
generously rounded (`rounded-2xl` cards, `rounded-xl` controls and pills, `rounded-full`
badges). Type is Vazirmatn, Persian-first RTL; headings are bold near-black on warm stone
mids; every displayable number is a Persian digit. **Amber is selection** (active nav, tabs,
chips, focus rings on navigation, emphasis, warnings); **teal is the brand** (filled buttons,
links, focus rings on form controls); green and red are reserved for success and danger.
Hovers are quiet washes, never overlays or zooms. Motion is short, eased and functional:
150–650 ms, ease-out, opacity/transform/color only, skeleton shimmer while loading, no bounce.

## Realms — where the language applies

1. **Dashboard** (`src/app/dashboard/**`) — this document, fully. Built from the primitives.
2. **Full-screen operational surfaces** (POS, orders queue, floor plan, KDS, reservations) —
   same palette, denser chrome, smaller headers, touch-height targets. See
   [pos-sell-screen.png](design/reference/archive-2026-09/pos-sell-screen.png). Not `PageHeader` pages —
   but still framed by `PageShell` or its equivalents in `ops-styles.ts`, which composes
   `cardClass`.
3. **Entry surfaces** (`src/app/login`, `src/app/welcome`, `src/app/setup`,
   `src/app/invite`, `src/app/mcp/consent`, `src/app/business-directory.tsx`, the root
   fallbacks) — the screens every business type walks before it ever reaches حسابداری.
   Same language: a centred `cardClass` panel on the warm canvas, amber selection,
   `FormLoadingSkeleton` while resolving, busy buttons that swap their label. They import
   the primitives from `@/app/dashboard/page-chrome` — there is exactly one design system,
   not one per realm.
4. **Platform console** (`src/app/platform/**`) — deliberately a separate identity with its
   own `ui.tsx` (a darker chrome, so an operator never mistakes it for a tenant screen).
   Excluded from the lint on purpose.
5. **The shadcn layer** (`src/components/ui/*`) — change tokens/variants there, never
   one-off classes at call sites. The rest of `src/components/**` (AI chat, auth, bug
   report, feature lock) is tenant-facing and speaks this language.

## Navigation architecture — the shell map

This section describes the navigation that already exists. It adds no destination,
changes no permission and moves no route. The measured inventory behind it is
[`design/route-audit.md`](design/route-audit.md) §3 (findings N1–N4); the manual
browser checks and their results are recorded in
[`design/navigation-verification.md`](design/navigation-verification.md).

Read the two registries as the answer to two different questions:

- `src/lib/app-shells.ts` (`APP_SHELLS`) answers **"whose menu owns this route?"**
- `src/lib/apps.ts` answers **"which product owns this module?"**

`src/lib/industry-profile.ts` answers a third: **"does this trade have it?"** Keep
them separate. A shell is not a permission gate, and an app registry entry is not
a menu.

### The four application shells

| App key | Prefix | Sidebar label | Menu component | Menu source |
| --- | --- | --- | --- | --- |
| `accounting` | `/accounting` | حسابداری | `AccountingAppNav` | `accounting-nav.ts` + adopted business `navItems` |
| `growth` | `/growth` | رشد و بازاریابی | `GrowthAppNav` | `growth-nav.ts` |
| `crm` | `/crm` | ارتباط با مشتری | `CrmAppNav` | `crm-nav.ts` |
| `website` | `/websites` | مدیریت وب‌سایت | `WebsiteAppNav` | `website-nav.ts` (CMS + WP groups) |

- **One owner per route.** `appShellForPathname` matches whole path segments and
  lets the longest prefix win, so `/growthlab` is not inside `/growth`, and a
  nested shell can answer for its own pages. `isInsideAnyAppShell` keeps every
  app-owned href out of the flat business nav: a page reachable from two menus
  is a page whose active state disagrees with itself.
- **The app home is its overview.** A bare prefix (`/accounting`, `/crm`,
  `/growth`, `/websites`) is a permission-aware redirect to `…/overview`, not a
  second front page. Never link the bare prefix as the app's home.
- **The sidebar slot has three filling orders** (`dashboard-sidebar.tsx`):
  My Workspace (`isWorkspacePathname`) → that workspace's contextual nav; an app
  route → the app's nav from `app-shell-nav.ts`; everything else → the workspace
  rail. A registered shell with no renderer falls back to the rail rather than a
  stale flat menu — a programming error, not a design.
- **Website Management is one shell with two managers.** The app menu draws the
  CMS group and the WordPress group as two labelled groups; it is one app door
  with two rooms, not two apps. The manager shells (`cms-manager-shell.tsx`,
  `wp-app-shell.tsx`) render their own `PageShell` + `PageHeader` one level
  below, which is why the app is not missing the shared frame.

### App switcher and sidebar boundaries

There is **no in-app app-switcher dropdown**. The app switcher is the workspace
rail — «دستیار هوشمند»، «میز کار من» and the four app launchers — and it is
drawn only on routes no app owns (`/dashboard`, `/settings`, `/media`,
`/knowledge`, `/support`, `/petty-cash`). My Workspace (`/workspace`) is the
one shared area with its own contextual menu (`WorkspaceAppNav`) instead of the
rail. Inside an app the app's own menu replaces the rail in the same slot;
«بازگشت به میز کار» (`/dashboard`) is the way out, so owning a sidebar never
traps the member in the app.

Consequences to preserve:

- Switching from one app to another is deliberately **two hops**: back to the
  workspace, then launch the other app. Do not add a second app switcher inside
  the app sidebar in this pass; it would duplicate the rail and put two "where
  am I" answers on one screen.
- The mobile header names the owning app as its fallback title
  (`fallbackLabel={appShell?.shell.label}`), so a deep app page is not titled
  «داشبورد».
- The mobile bottom bar is built from the **flattened business nav**
  (`flattenNav` + `resolveBottomNavHrefs`) and is hidden on `/dashboard` and
  `/workspace`; inside an app it therefore offers pinned business pages, not the
  app's sections. The app menu — in the drawer — is the complete section list.
- The workspace rail, the app menus and the bottom bar all close the phone
  drawer on navigation, and `CloseDrawerOnNavigate` also watches `pathname` so
  the browser's Back button closes a drawer no click handler saw.

### Active-route state (one rule, three layers)

`navHrefIsActive` in `src/lib/app-routes.ts` is the generic rule:

- `/dashboard` and `/workspace` are **exact** destinations — a prefix match would
  make Home active throughout another workspace;
- the My Workspace overview also matches the workspace home;
- a `?tab=` href matches its pathname **and that tab only**, ignoring unrelated
  query parameters (so a `?party=` deep link does not unlight «مشتریان»);
- every other bare href is active on its whole path prefix.

`bestNavMatch` in `src/lib/nav-tree.ts` applies "longest href wins" for the
mobile header and the bottom bar, so a sub-section is named by its own entry and
exactly one bottom-bar tab lights up.

Accounting layers its own route data on top, once, in
`workspaceEntryIsActive` (`accounting-workspace.ts`):

- the ledger row («فضای کار حسابداری») owns its landing page **and** the ledger
  tool routes it launches, but not sales, inventory, directory or reports;
- a directory row with a `?view=` is current only while that view is showing;
  the parent «اشخاص» is current only when no view is set;
- the products hub is **exact** — `/accounting/products` — because its child
  pages are destinations of their own; each child matches its own prefix.

CRM and Growth use `isCrmSectionPathname` / `isGrowthSectionPathname`, which are
pathname rules: an app section owns what nests under it (a person file such as
`/crm/persons/<id>` belongs to «مشتریان» / `directory`, not to a permanent
detail-page row).

### SectionNav is an in-page menu, not route navigation

`SectionNav` (`src/app/dashboard/section-nav.tsx`) is the primitive for **several
sub-screens behind one route** — تنظیمات، the inventory managers, گزارش‌ها,
اتصال‌ها, the industry managers. It is not a router and not a nav registry:

- `variant="strip"` is the shared `TabBar` pill strip from `md` up; `variant="rail"`
  is a sticky 280px menu card beside the panel from `lg` up, for menus too long
  to read as pills.
- Below its breakpoint it is a **drill-down, not a collapsible disclosure**: the
  menu *is* the page until a section is chosen; choosing one replaces the list
  with that section under a «بازگشت» control. This is the "expand/collapse"
  behaviour to test — there is no chevron, no `aria-expanded` and no nested
  panel to remember.
- In the list variants (mobile list, `rail`) the active item is a `<button>` with
  `aria-current="page"` and the amber selected skin. The desktop `strip` is a real
  `role="tablist"`: one roving Tab stop, `aria-selected`, and Left/Right/Home/End
  move the selection and focus. Do not expect one widget's semantics from the other.
- A SectionNav click changes client state, and changes the URL only where the
  screen itself wires the section to the address — settings pushes
  `/settings/<tab>`, while an industry manager keeps the section in state. Do not
  assume a SectionNav click creates a history entry.
- `open`/`onOpenChange` exist so a screen that deep-links straight into a
  section can start in the drilled-down state on a phone.
- SectionNav is **not** how an app's main menu is drawn. CRM, Growth, Accounting
  and Website Management put their sections in the sidebar; replacing that with a
  SectionNav is the "fix" this document forbids.

### CRM_SUB_SECTIONS — declared non-navs

`CRM_SUB_SECTIONS` (`crm-nav.ts`) is `duplicates`, `reconciliation`,
`automations`. Each is a real route with its own permission gate and its own
bookmark. They are **not** rail rows: «کیفیت داده» opens the data-quality
questions together, CRM settings links «اتوماسیون‌ها», and the command field
finds it by name. Absence from the rail is an information-architecture decision,
**not** a statement that the member lacks permission — which is why it is a
declared list rather than a silent omission. Do not "restore" them to the rail
screen by screen.

### Standalone settings, detail and action routes

- `/settings/profile`, `/settings/billing`, `/settings/subscription` and
  `/settings/connections` are real directories beside the tab body. They are
  reached from the platform user menu, not from the settings rail, and must not
  be duplicated as rail rows.
- Detail routes are destinations of a row, never menu items: `[id]` pages,
  `contracts/[id]/print`, `wp/[shopId]`, a CRM person file. Their owning section
  stays active while the detail is open.
- `/accounting/products/new` is the **create action** for the products hub, not a
  sub-section of it. The products workspace has five child routes —
  `new`, `prices`, `attributes`, `barcode-templates`, `reports` — and the menu
  lists all five as child destinations beside the hub. Route-file counts
  therefore understate the app (finding N1); key coverage on nav entries, never
  on `page.tsx` files.
- The Superadmin console (`src/app/platform/**`) is a separate identity with its
  own navigation and `ui.tsx`. It is not a fifth app shell, is excluded from the
  tenant design lints on purpose and has no visual baselines yet (finding N2).
  Give it its own documented pass; do not apply tenant chrome to it.

### `/dashboard` behaviour

`/dashboard` is the platform home and the AI assistant surface, not an app and
not a redirect. Its active state is exact. `/overview`, `/ai`,
`/dashboard/overview` and `/dashboard/ai` are retired addresses answered by
`legacyAssistantTarget` and `LEGACY_PREFIX_MAP`; an `aiPanel` query opens a
management section (`/dashboard?aiPanel=<key>`). The assistant is the launch
point for every workspace and app; do not add it to an app's menu as a section.

### Intentional non-navigation routes and exceptions

- **Growth's supporting routes (N3).** Fourteen route files answer ten rail
  destinations. `marketing-targets`, `marketing-assignments`,
  `marketing-touchpoints`, `torob/[shopId]` and `commission/runs` are reached
  from their parent section; they are not orphans and do not need rail rows.
- **Legacy redirects and API routes are not screens.** Former `/dashboard/*`
  addresses are rows in `LEGACY_PREFIX_MAP`, never a second `page.tsx`. A test
  string that proves a non-route stays a non-route is not a dead nav link.
- **Mobile launcher coverage (N4).** The bottom bar and the app launcher resolve
  destinations from the flattened nav **by href**. A section added to an app's
  menu but not to `tenant-navigation.ts` would work at its URL yet be invisible
  to those two surfaces. No such case exists in the measured tree; when adding a
  page, add it to the nav source, not only to the app menu.
- **Operational surfaces own their chrome.** POS, orders queue, floor, kitchen,
  waiter, delivery and reservations are the approved dense variation described
  under "When an operational variation is allowed". They are exempt from the
  primitive lint by path. They are not drift and must not be "fixed" into
  `PageHeader` pages.

## Foundations

### Canvas and surfaces

| What | Value |
| --- | --- |
| Page canvas | `--background: oklch(0.975 0.002 90)` — warm off-white, a touch darker than cards |
| Card surface | pure white, `bg-card` |
| Card skin (`cardClass`) | `rounded-2xl border border-stone-200/80 bg-card shadow-[0_1px_2px_rgb(41_37_36/0.035)]` |
| Page column | `PageShell` = `mx-auto w-full max-w-[var(--app-page-content-max)]` (shared 1280px frame) |
| Inner washes | `bg-stone-50` (table headers), `bg-stone-50/60` (card footers) |

The canvas/card contrast is the entire elevation system: a card is *lighter* than its
background plus a 1px hairline plus a 1px warm shadow. No `shadow-sm`/`md`/`lg`, no layered
shadows, no hover lift on cards.

### Weight (borders and shadows)

- **Hairlines are 1px and warm**: `border-stone-200/80` between surfaces, `border-stone-100`
  (`border-border` = `oklch(0.922 0.004 60)`) between rows. Dividers under card headers and
  footers are the same hairline — never a heavier rule.
- **The card shadow is exactly** `shadow-[0_1px_2px_rgb(41_37_36/0.035)]` — warm stone ink at
  3.5%. TabBar's active pill carries `shadow-[0_1px_2px_rgb(120_53_15/0.08)]` (warm amber ink).
- **No border heavier than 1px anywhere.** Emphasis comes from fill (amber-100), not stroke
  weight. Amber-200 borders (`border-amber-200`) frame an active control; that's the only
  "colored border" rule.
- Popovers/dropdowns are the one exception with a visible shadow: `shadow-md` on a
  `rounded-lg border border-border bg-popover` panel.

### Floating surfaces — the only sanctioned elevation above a card

Modals, statement panels, the assistant sheet and floating docks are the one place the
language allows more than a one-pixel shadow. Their skins are stated once in
`page-chrome.tsx` and composed, never restated:

| Surface | Primitive | Skin |
| --- | --- | --- |
| Modal / side statement panel | `overlayPanelClass` | `rounded-2xl border border-stone-200/80 bg-card shadow-[0_12px_32px_-6px_rgb(41_37_36/0.18)]` |
| Dropdown popover (date picker, inline menus) | `popoverPanelClass` | `rounded-lg border border-border bg-popover text-popover-foreground shadow-md` |
| Floating action dock (assistant, bug report) | — | `shadow-[0_12px_32px_-6px_rgb(41_37_36/0.25)]` + `ring-1 ring-foreground/10` |

Scrims stay quiet: `bg-black/40` for modal sheets, `bg-background/95 backdrop-blur-sm` for
in-product locks. Everything else sits on the canvas — `shadow-sm`/`lg`/`2xl` anywhere
outside these three rows (and the shadcn layer) is drift the lint will fail.

### Radius scale (`--radius: 0.625rem`)

| Token | Size | Used for |
| --- | --- | --- |
| `rounded-lg` | 10px | buttons, inputs, selects, textareas, popovers, table wrapper panels |
| `rounded-xl` | 14px | tab pills, nav items, chips, dashed empty states, inner panels, mobile bars |
| `rounded-2xl` | 18px | **cards, section cards, tab strip container, icon chips** |
| `rounded-full` | pill | status badges, live pills, dots, avatar circles |

Cards are always `rounded-2xl`; controls are always `rounded-lg`; interactive pills are
always `rounded-xl`. Don't mix (no `rounded-md` buttons, no `rounded-3xl` cards).

### Typography, digits and direction

- **Vazirmatn everywhere** (`--font-sans`; fallback Tahoma). RTL at the root; use logical
  utilities (`text-start`, `ps-`/`pe-`, `start-`/`end-`), never `left`/`right`. A forward
  chevron points **left** (`ChevronLeftIcon`).
- Page title: `text-2xl font-bold tracking-tight text-stone-950 sm:text-[1.7rem]`.
- Card/section title: `font-semibold text-stone-950` (base size).
- **Amber eyebrow** above a card title: `text-xs font-semibold text-amber-700` — the small
  category line («عملیات هزینه», «سوابق عملیاتی») that introduces a card.
- Body and actionable labels use `text-sm`. Use `supportingTextClass` (`text-sm leading-relaxed wrap-anywhere`)
  for substantive instructions, with `text-muted-foreground` on neutral surfaces. Shared
  descriptions, field hints and recovery guidance use `narrowSupportingTextClass` below
  `sm` and retain the established desktop type scale. Use `text-xs` for brief secondary
  metadata and category labels.
- Table money/number cells: `font-medium` or `font-semibold`, Persian digits, unit spelled
  out («تومان» / «ریال»); time columns get `tabular-nums`.
- **Persian digits are display-only** (`toPersianDigits` from `@/lib/digits`); money text via
  `formatMoneyText` (`@/lib/money`). Never hand-format currency; never print Latin digits in
  a label.
- Descriptions live *under* titles (`mt-1`/`mt-2`) and wrap as needed. Page descriptions are
  capped at `max-w-3xl`. Isolate mixed-direction values with `<bdi>`. Use `dir="ltr"` for
  numeric date and time sequences that must preserve their display order.

### Iconography

Lucide line icons only. Sidebar/rail icons `size-[18px]` (inactive `text-stone-400`, active
`text-amber-800`); in-form icons `size-4 text-muted-foreground`; empty-state icons sit in a
tinted chip (below). Icons are `aria-hidden` when the label is adjacent text.

## Colour roles

| Role | Classes / value | Where |
| --- | --- | --- |
| Neutrals | `stone-*` scale only; `text-stone-950` headings, `text-stone-600/700` body, `text-stone-400` disabled/labels, `bg-stone-50` wash, `border-stone-200/80` hairlines | everything structural |
| Selection / emphasis | `bg-amber-100 text-amber-950` (+ `font-semibold`); frames `border-amber-200`; focus `ring-amber-400/40`; deep amber accent text `text-amber-700/800` | active nav, tabs, chips, unit toggles, eyebrow, warning banners |
| Brand | `--primary: oklch(0.52 0.1 205)` teal; `bg-primary text-primary-foreground hover:bg-primary/80` | filled `<Button>`, links, assistant FAB |
| Focus (forms) | `--ring: oklch(0.62 0.09 205)` teal — `focus-visible:border-ring ring-3 ring-ring/50` | inputs, selects, buttons |
| Success | `bg-emerald-100 text-emerald-900` badges; live dot `bg-emerald-500` + pulse | «متوازن», «پرسرویس آن شد», sync chip |
| Danger | `--destructive: oklch(0.577 0.245 27.325)`; soft fills only: `bg-destructive/10 text-destructive`, banners `border-destructive/30 bg-destructive/5` | destructive actions, errors |
| Charts | `--chart-1…8` fixed categorical palette; operational charts render **amber-family**: bars `fill-amber-200`, trend `stroke-amber-600`, gridlines `stroke-stone-100`, axis labels `text-stone-400` | never a rainbow; never re-order the palette |
| Categorical status coding | the rare board state that needs a hue beyond selection/success/danger («bill requested», info callouts) draws from the **same chart palette**: violet states → `chart-7`, informational blues → `chart-1`, as `bg-chart-N/5 border-chart-N/25 text-chart-N` chips | never a new accent scale (no violet/sky/indigo Tailwind families) |

Two accents per screen, maximum: amber *or* teal leading, with green/red only for state.
A third decorative accent is drift.

## Component recipes

Exact classes, copied from the primitives. Compose the component; these are the reference
for what it renders and for the few places a bespoke layout is warranted.

### Page frame

```tsx
<PageShell>                      // centered shared 1280px frame (`--app-page-content-max`)
  <PageHeader title description actions />
  // header: text-2xl font-bold tracking-tight text-stone-950, description
  // mt-2 max-w-3xl text-sm leading-6 text-muted-foreground,
  // whole thing mb-5 border-b border-stone-200/80 pb-5 sm:mb-6 sm:pb-6
  <SectionCard title description actions footer flush>…</SectionCard>
</PageShell>
```

Card header (from `SectionCard`): `px-4 py-4 sm:px-5`, title `font-semibold text-stone-950`,
description `mt-1 text-xs leading-5 text-muted-foreground` with the narrow supporting text override,
hairline underneath
(`border-b border-stone-200/80`); footer `bg-stone-50/60 text-xs text-stone-600`.
An optional amber eyebrow sits above the title:
`<p className="text-xs font-semibold text-amber-700">…</p>` then the `<h2>` with `mt-1`.

### Rail navigation (settings, accounting, connections)

A `cardClass` card, sticky at `lg` (`w-[280px]`), items min-height 48px:

```tsx
// item
"flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-right text-sm transition-colors
 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-amber-400/40"
// active:   "bg-amber-100 font-semibold text-amber-950"   icon: "text-amber-800"
// inactive: "text-stone-600 hover:bg-stone-50 hover:text-stone-950"  icon: "text-stone-400"
// active dot: <span className="size-1.5 rounded-full bg-amber-700" />
// group label: "px-3 pb-1 pt-2 text-[11px] font-semibold tracking-wide text-stone-400"
```

The phone gets a drill-down (menu page → section page with a «بازگشت» bar) — that's
`SectionNav`, not something to re-invent.

### Tab pills (`TabBar`)

Container: `cardClass` + `p-2`; pills `min-h-[52px] rounded-xl px-3 sm:px-4 text-sm font-medium`:

```tsx
// active:   "border-amber-200 bg-amber-100 text-amber-950 shadow-[0_1px_2px_rgb(120_53_15/0.08)]"
// inactive: "border-transparent bg-transparent text-stone-600 hover:border-stone-200 hover:bg-stone-50 hover:text-stone-950"
// focus:    "focus-visible:ring-3 focus-visible:ring-amber-400/40"
```

### Chips / filters / segmented toggles

Same amber contract as tabs, smaller. Default chip:

```tsx
// base:      "min-h-[44px] rounded-xl border border-stone-200 bg-white px-3 text-xs text-stone-700
//             transition-colors hover:border-amber-300 hover:bg-amber-50 hover:text-stone-950
//             focus-visible:border-amber-500 focus-visible:ring-amber-400/30"
// active:    "border-amber-200 bg-amber-100 text-amber-950 font-semibold"
```

POS category chips are the same recipe at `min-h-[52px]`. A segmented toggle (تومان/ریال،
ساعتی/تجمعی) is two chips where the inactive side is borderless (`text-stone-600
hover:bg-stone-50`) and the active is `bg-amber-100 text-amber-950` — a quiet fill, never
`bg-stone-900 text-white`, never teal.

### Buttons (`<Button>`)

`rounded-lg text-sm font-medium transition-all … active:translate-y-px
focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50` — **teal ring on
buttons, amber ring on navigation**. Variants:

| Variant | Skin |
| --- | --- |
| `default` (primary) | `bg-primary text-primary-foreground hover:bg-primary/80` — teal fill |
| `outline` | `border-border bg-background hover:bg-muted` |
| `ghost` | `hover:bg-muted` |
| `secondary` | `bg-secondary hover:bg-secondary+5% ink` |
| `destructive` | soft: `bg-destructive/10 text-destructive hover:bg-destructive/20` |
| destructive row action | `ghost` + `text-destructive hover:bg-destructive/10 hover:text-destructive` |

Sizes: `h-10` default, `h-9 sm`, `h-11 lg`, `h-7 xs`; icon-only `size-10/9/7`. Full-width
form submit is `PrimaryButton` (teal, `w-full px-5 font-semibold`); its pair `SecondaryButton`
is outline. Disabled = `opacity-50 pointer-events-none`, never a gray repaint.

**POS exception:** the empty-cart CTA is solid amber (`bg-amber-300 text-amber-950`,
`rounded-xl`, full width) because on the sell screen amber is the "do the main thing" color;
everywhere else the filled button is teal. Don't port the amber button to dashboard pages.

### Inputs, selects, textareas

`inputClass` (also the `<select>` and textarea skin):

```tsx
"h-10 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-1 text-sm
 transition-colors outline-none placeholder:text-muted-foreground
 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50
 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50"
```

- Label above via `<Field>`: `text-sm font-medium text-foreground`, `mb-1`; optional hint
  below `text-xs text-muted-foreground` with the narrow supporting text override; optional marker `(اختیاری)` as
  `<span className="font-normal text-muted-foreground">(اختیاری)</span>` inside the label.
- Numeric inputs are `dir="ltr" inputMode="numeric"` with a Persian-digit placeholder «۰».
- A `<select>` gets `inputClass` plus a chevron (`ChevronDownIcon size-4 text-muted-foreground`)
  at the inline-end; open state adds `data-[state=open]:border-ring`.
- Focus is **teal** (`--ring`), 3px ring at ~50%: the single most recognizable form state in
  the app. Never blue, never amber on form controls.

### SearchableSelect (entity picker)

Trigger = `inputClass` skin (`h-10 rounded-lg border-input … data-[state=open]:border-ring`),
placeholder «انتخاب کنید…», chevron inline-end. Panel:
`rounded-lg border border-border bg-popover text-popover-foreground shadow-md`, width of the
trigger, `sideOffset={4}`; search row `border-b border-border p-2` with
`SearchIcon` at `start-2.5` inside an `h-8` input; options `min-h-11 rounded-md px-2.5 py-1.5
text-sm text-start` with hover/keyboard-active `bg-accent`, and a `CheckIcon size-4` at the
inline-end of the selected option. Empty: `px-2.5 py-2 text-sm text-muted-foreground`.

### Tables

```tsx
<table className="w-full text-sm">
  <thead>
    <tr className="border-b border-border">
      <th className="py-3 pe-3 text-start …last:pe-0">…</th>   // header cells
```

- Header cells: `text-start text-xs sm:text-sm font-medium text-stone-500`, on a warm wash
  when the table is inside a `flush` card or a boxed panel: `bg-stone-50`.
- Body rows: `border-b border-border` (last row `border-b-0`), `py-3`, `text-stone-700`;
  money cells `font-medium`/`font-semibold` with Persian digits + unit.
- **Row hover** (clickable rows): `transition-colors hover:bg-stone-50/70` — a quiet warm
  wash, plus `focus-visible:ring-2 focus-visible:ring-amber-400/45` and a press
  `active:scale-[0.99]` when the row is a link. An *emphasised/selected* row takes
  `bg-amber-50/60` — amber is selection, also in tables.
- Tables live edge-to-edge in a `flush` `SectionCard`, or inside an inner
  `overflow-hidden rounded-xl border border-stone-200/80` panel. Never bare on the canvas.

#### Mobile card fallback

A table that scrolls horizontally on a phone is not a mobile-native list — it is a desktop
table a thumb can drag (issue #884 acceptance criterion #10). Every "major" list/table should
declare its columns once with `DataCardTable` (`@/app/dashboard/data-table`), not spell out a
`<table>` by hand: a column says how to render a cell, how it aligns, and whether it is
`desktopOnly` (kept out of the card — a figure that only makes sense beside others, like a
running balance), and that single declaration renders *both* the desktop `<table>` and the
phone's stacked `<ul>` of cards, so a column can never appear in one and not the other.

```tsx
<DataCardTable
  caption="فهرست سرنخ‌ها"
  rowKey={(lead) => lead.id}
  columns={[
    { key: "name", header: "نام", cell: (lead) => lead.name },
    { key: "status", header: "وضعیت", cell: (lead) => <StatusBadge>…</StatusBadge> },
    { key: "balance", header: "مانده", align: "end", numeric: true, cell: (lead) => … },
  ]}
  rows={leads}
/>
```

On a phone, the first column becomes the card's bold heading (or pass `cardTitle` when the
first column's cell is not self-explanatory on its own); every other column becomes a
`dt`/`dd` label/value pair under it, in the same order as the table's headers. `footer` renders
as a `<tfoot>` row on the desktop table and a summary card on the phone. The switch is CSS only
(`breakpoint` — `sm` by default, `lg` for a table with so many columns it still cramps on a
small tablet) — no `matchMedia`, no client-only state, so the same markup serves both a browser
tab and the Android TWA shell.

This was `ReportTable` (`src/app/dashboard/reports/report-table.tsx`), independently reinvented
by the reports screens before it converged on one definition; it is now the shared primitive
for every module, with `ReportTable` kept as a thin, compatible wrapper over it so reports did
not need to change. `src/app/(app)/crm/leads-section.tsx` and
`src/app/(app)/growth/commission-runs-section.tsx` adopt `DataCardTable` directly. In addition,
`DataTable` (`src/app/dashboard/data-table.tsx`) automatically extracts column labels from
`<DataTableHead>` `<Th>` elements and stamps `data-mobile-cards="true"` on the `<table>` and
`data-label` on each `<Td>` cell (when the table does not already have a dedicated `hidden
sm:block` / `md:block` / `lg:block` companion card view), allowing `src/app/globals.css`
(`@media (max-width: 639px)`) to stack every remaining `DataTable` row as a labelled mobile card
with the first cell as the card title and subsequent cells as `label — value` rows.

### Mobile shell & native TWA primitives (`src/components/mobile/`)

Phone viewports and the Android TWA runtime share a set of warm-stone/amber/teal mobile
primitives under `src/components/mobile/`:

- `AppSheet` (`app-sheet.tsx`): bottom-sheet drawer with safe-area padding, drag handle, and
  optional sticky action footer.
- `MobileAppHeader` (`app-header.tsx`): compact sticky mobile header with back navigation,
  title/subtitle, search trigger, barcode scanner trigger (`CameraBarcodeScanner`), and
  notification badge.
- `MobileAppBottomNav` (`app-bottom-nav.tsx`): 5-slot adaptive bottom navigation
  (`Home | Sales | + | CRM | More`) tailored to the business industry (`resolveAdaptiveBottomNavSlots`)
  and user permissions.
- `QuickCreateSheet` (`quick-create-sheet.tsx`): permission-filtered `+` quick-create sheet for
  new orders, customers, receipts, expenses, barcode scans, CRM activities, and workspace tasks.
- `PostCallActivitySheet` (`post-call-activity-sheet.tsx`): post-call CRM activity logger that
  opens automatically on the Android bridge's `crm.callEnded` event and posts to
  `POST /api/crm/activities`.
- `MobileDetailHeader`, `MobileRecordList`, `MobileFilterSheet`: reusable detail header,
  card list, and filter/sort bottom sheet.

### Status badges and live pills

`StatusBadge`: `inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium`
— tones: `active` = `bg-amber-100 text-amber-950`, `positive` = `bg-emerald-100
text-emerald-900`, `neutral` = `bg-stone-100 text-stone-600`, `danger` = `bg-destructive/10
text-destructive`. A leading dot (`size-1.5 rounded-full bg-current`) is optional. The
dashboard's live pill («پرسرویس آن شد») is the positive tone plus `gap-1.5` and a pulsing
green ring (`ops-sync-pulse`).

### Empty states

Simple (`EmptyState`): `rounded-xl border border-dashed border-stone-200 px-3 py-6
text-center text-sm text-muted-foreground`. Rich (see
[reservations.png](design/reference/archive-2026-09/reservations.png)): a centered column inside a dashed
panel — an amber icon chip `grid size-12 place-items-center rounded-2xl bg-amber-100/70
text-amber-700`, title `text-sm font-semibold text-stone-900`, and a description using
`text-xs leading-6 text-muted-foreground` with the narrow supporting text override.
Both forms name what will exist here, in Persian,
with a leading verb («هنوز هزینه‌ای ثبت نشده است.»).

### Stat / KPI cards (dashboard)

`cardClass` card, generous padding: icon chip `grid size-12 place-items-center rounded-2xl
bg-amber-100/70 text-amber-800`; label `text-sm text-stone-500`; value `text-2xl
font-extrabold tracking-tight text-stone-950` (Persian digits); footnote `mt-1 text-xs
text-stone-400`. The chart beneath renders in the amber chart family with a dashed skeleton
until data lands.

### Banners

- Warning / setup: `rounded-2xl border border-amber-500/25 bg-amber-500/[0.075] px-4 py-3.5
  text-sm text-amber-800` (hover deepen `bg-amber-500/[0.12]` if it's a link row).
- Info: `<InfoBox>` = `border-primary/30 bg-primary/5` with a teal icon.
- Error: `<ErrorBox>` = `border-destructive/30 bg-destructive/5`, icon + `text-destructive`.
  Both carry their own `mb-4`.

### Charts and loading

- Operational charts (dashboard): bars `fill-amber-200` growing from the baseline
  (staggered ~45 ms), trend line `stroke-amber-600 strokeWidth="2.4" strokeLinecap="round"`,
  gridlines `stroke-stone-100` 1px, axis labels `text-[10px] sm:text-xs text-stone-400` —
  the amber family, nothing else.
- Loading is **skeleton, not spinner** — everywhere, on any element that waits:
  - lists/tables: `LoadingSkeleton` / `SectionCardSkeleton` (`page-chrome.tsx`), or a
    bespoke `*Skeleton` component (e.g. `ReservationSkeleton`, `SetupDataSkeleton`);
  - KPI rows: `KpiRowSkeleton`; whole routes: `DashboardPageSkeleton` /
    `PlatformPageSkeleton` / `FormLoadingSkeleton` for entry forms;
  - text rows may use the `.ops-skeleton` shimmer; charts show dashed amber placeholders;
  - tables show 3–4 skeleton rows in the same column grid.
- A button whose action is in flight **swaps its label** («در حال ثبت…», «در حال ورود…»)
  and disables — it never grows a spinner. `animate-spin` is not in the vocabulary and the
  lint bans it.
- A lone «در حال بارگذاری…» sentence is not a loading state; the sentence belongs on the
  skeleton's `aria-label`, the shape belongs to the skeleton.

## Interaction states — the contract

| State | Navigation (nav, tabs, chips, table rows) | Forms & buttons |
| --- | --- | --- |
| Hover | `bg-stone-50` wash (+ `text-stone-950`); chips add `border-amber-300 bg-amber-50` | `bg-primary/80`, `bg-muted`, `bg-destructive/20` |
| Focus-visible | `ring-3 ring-amber-400/40` (tabs/nav/chips) or `ring-2 ring-amber-400/45` (rows) | `border-ring ring-3 ring-ring/50` — teal |
| Active/pressed | amber fill `bg-amber-100 text-amber-950 font-semibold`; rows `active:scale-[0.99]` | `active:translate-y-px` |
| Open (menus) | trigger `data-[state=open]:border-ring`; panel `shadow-md` | — |
| Selected (in list) | checkmark inline-end; row `bg-amber-50/60` in tables | `CheckIcon size-4` |
| Disabled | `opacity-50` + no pointer events, no color change | same |

Hovers never scale, shadow-lift, translate, or darken beyond the washes above. If a hover
needs a comment to explain, it's wrong.

## Motion

Vocabulary (all defined in `globals.css`, all gated on `prefers-reduced-motion`):

| Effect | Spec |
| --- | --- |
| State transitions | `transition-colors` (150 ms default ease) on every interactive color change; buttons `transition-all` |
| Press | buttons `translate-y-px`; big touch targets `scale-[0.98/0.99]` |
| Enter | `.ops-card-enter` 220 ms `cubic-bezier(0.2, 0.8, 0.2, 1)`, scale 0.98→1 + fade |
| List rows | `.ops-order-row` 200 ms translateY 8px→0, staggered ~60 ms |
| Chart bars | `.ops-chart-bar` 540 ms scaleY from baseline, staggered ~45 ms |
| Chart line | `.ops-chart-line` 620 ms draw |
| Live pulse | `.ops-sync-pulse` 650 ms expanding green ring |
| Sync spin | `.ops-sync-rotate` 600 ms on the refresh icon while in flight |
| Skeleton | `.ops-skeleton` 1200 ms warm-gray shimmer loop |
| Popovers | appear immediately (Radix default); a `shadow-md` panel, no entrance animation required |

Rules: 150–650 ms; ease-out family (`cubic-bezier(0.2, 0.8, 0.2, 1)`); move ≤ 8px; animate
opacity/transform/color only; stagger siblings, never animate them in unison; no bounce,
no elastic, no parallax, no hover zoom. `prefers-reduced-motion: reduce` kills all of it —
globally in `globals.css`, and ops components additionally check `matchMedia` before
staggering.

## The old look — never reintroduce

The app had a previous dialect. If a screen looks like any of these, it is a regression:

- **Cool neutrals** — `gray-*`, `slate-*`, `zinc-*`, `neutral-*` classes, blue-tinted
  borders or shadows (`rgb(15 23 42 / …)`). Neutrals are `stone-*` / the warm tokens.
- **Heavy card chrome** — `shadow-sm`/`shadow-md`/`shadow-lg` on cards, 2px borders,
  `border-stone-300` frames, dark headers on tables (`bg-stone-800 text-white`).
- **Light-only colour classes** — dark mode IS supported. A hardcoded neutral
  (`stone-*`, solid `bg-white`) or accent/status colour (`amber-*`, `emerald-*`,
  `rose-*`, `red-*`, `sky-*`) with no theme token and no paired `dark:` shade
  renders a light chip on a dark surface. Express neutrals with the tokens
  (`bg-card`, `text-foreground`, `border-border`, `muted-*` — they flip
  automatically) and pair the amber/status palettes with a `dark:` shade. The
  only fixed-surface exceptions are TOTP/QR images (always white) and the
  camera viewfinder (always black).
- **Wrong accents** — a selected chip as `bg-stone-900 text-white` or teal-filled; a filled
  dashboard button in amber (that's the POS's alone); blue focus rings; a third accent color
  on one screen.
- **Sharp or mismatched corners** — `rounded-md` buttons, `rounded-lg` cards, mixed radii in
  one component.
- **Motion that performs** — hover zoom, 500 ms+ transitions, bounce/elastic easing, spinners
  where a skeleton belongs.
- **Hand-rolled chrome** — a page spelling its own header spacing, tab pills or card border
  instead of composing `page-chrome.tsx` (this is how the old look happened in the first
  place).
- **Latin digits or raw currency integers in labels** — Persian digits via `toPersianDigits`,
  money via `formatMoneyText`.

**Raw hex classes are banned by the lint** (`design-lint.test.ts`), because a hex is the old
dialect's spelling of a token: it dodges restyles and drifts from the palette. The entire
dashboard — ledger, reports, overviews, POS and every board — is normalized; there is no
baseline. When you meet a legacy hex anywhere, translate it with this table — nearest
token, alpha preserved:

| Legacy | Token | Legacy | Token |
| --- | --- | --- | --- |
| `#FCFBF8` `#FCFCFA` `#FFFEFC` | `stone-50` | `#252522` | `stone-950` |
| `#F8F7F4` `#F7F6F2` `#F5F3EE` `#F3F2EF` `#F3EEE3` `#F1EFEA` `#F0EEE9` | `stone-100` | `#5E5B55` `#52504B` | `stone-600` |
| `#EAE8E2` `#DEDAD2` `#EEECE7` `#E8E4DD` | `stone-200/80` | `#77756F` | `stone-500` |
| `#FFF1D8` | `amber-100` | `#8B8A85` `#9C9A94` `#9A9891` | `stone-400` |
| `#FFF9EE` `#FFF8EA` `#FFF7E8` `#FFF3DE` `#FFF6E6` | `amber-50` | `#B7B4AD` | `stone-400` |
| `#F0D7A8` `#F2D097` `#E6D4AF` `#F7DCA9` | `amber-200` | `#D95757` | `destructive` |
| `#E9A11B` `#D9910E` | `amber-500` | `#B42318` `#A23C3C` `#9E4437` | `destructive` |
| `#C9840D` `#C98712` `#C88411` | `amber-600` | `#FDECEC` | `destructive/10` |
| `#B97905` `#A96800` `#9B6700` | `amber-700` | `#EBC4C1` `#E5CCC5` | `destructive/30` |
| `#8C5B00` `#8A5C00` | `amber-800` | `#FFF7F4` | `destructive/5` |
| `#3A290B` | `amber-950` | `#36B56A` | `emerald-500` |
| `#F6FCF8` `#E7F6EC` `#EFFAF3` `#EAF8EF` `#ECF8F0` `#F1FBF3` `#F3FCF6` `#E7F1E9` | `emerald-50` | `#23834A` `#1E7A45` `#155B33` `#246B43` `#258A4C` `#267044` `#2E7D32` `#2F6B41` | `emerald-700` |
| `#D8F0E1` | `emerald-100` | `#EEF2FF` (the one indigo chip) | `primary/10` |
| `#BDE4CB` `#B7DDC6` `#B7DFC6` `#B9E3C8` | `emerald-200` | `#3F4CA8` | `primary` |
| `#B57400` | `amber-700` | `#8A3126` `#9C3328` `#7E241C` | `red-800` |
| `#5B4214` `#6E4800` `#6E5A24` `#6F4600` `#76500A` | `amber-900` | `#2B2418` | `stone-900` |
| `#D9AE5B` `#E9C16B` | `amber-300` | `#D68D00` `#D99110` `#D99314` `#DB9612` | `amber-500` |
| `#FFEDCB` `#FFF0CF` `#F8F0D8` | `amber-100` | `#FFF3DB` `#FFF4DE` `#FFF6E7` `#FFFCF1` `#FFFCF5` | `amber-50` |
| `#67645E` `#8D8A82` `#8B8780` `#8A5A50` | `stone-500` | `#99958D` `#A8A49A` `#B9B6AE` `#9A8670` `#9C9992` | `stone-400` |
| `#D8D5CE` `#D9D6CF` `#DDD9D1` `#DEDAD1` `#E1DDD5` `#E5E1D8` | `stone-200/80` | `#F0EFEB` `#F2F0EB` `#F4F2ED` `#F5F4F1` `#F6F5F1` `#F7F5F0` | `stone-100` |
| violet status coding: `#6B3B8D` `#72518E` `#8B5BAF` | `chart-7` | `#F7F2FC` `#FAF4FF` `#F1E5FB` | `chart-7/5` |
| blue status coding: `#4B7D9B` `#35647D` | `chart-1` | `#F1F8FC` `#C7DCE8` | `chart-1/5` `chart-1/25` |

## Decision guide — which component for which need

Look the need up here **before** writing any chrome. If the need is not in this
table, the answer is almost always "compose the closest one", not "write a new
one": every duplicated pattern in this product started as a reasonable-looking
exception.

| You need… | Use | From |
| --- | --- | --- |
| A page's canvas | `PageShell` | `page-chrome.tsx` |
| A page title, description and actions | `PageHeader` | `page-chrome.tsx` |
| A titled surface | `SectionCard` (`flush` for edge-to-edge lists/tables) | `page-chrome.tsx` |
| A bespoke-layout surface that must still look like a card | `cardClass` | `page-chrome.tsx` |
| The small amber category line over a card title | `CardEyebrow` | `page-chrome.tsx` |
| An in-page menu of sub-screens | `SectionNav` (`variant="rail"` when long) | `section-nav.tsx` |
| A tab strip | `TabBar` + `TabPanel` | `page-chrome.tsx` |
| **A data table** | `DataTable` + `DataTableHead`/`Body`/`Row`/`Foot`, `Th`, `Td` | `data-table.tsx` |
| A money or count column | `<Td numeric>` (end-aligned, medium, `tabular-nums`) | `data-table.tsx` |
| **A filter chip / chip row** | `FilterChip` (+ `dense` for operational), `FilterChipRow` | `filters.tsx` |
| **A search field** | `SearchField` | `filters.tsx` |
| **A KPI tile / stat row** | `KpiCard` + `KpiRow` | `page-chrome.tsx` |
| A status pill | `StatusBadge` (`dot` for report headers) | `page-chrome.tsx` |
| An empty sub-list inside a titled card | `<EmptyState>one sentence</EmptyState>` | `page-chrome.tsx` |
| **A page region with nothing in it** | `<EmptyState icon title action>` | `page-chrome.tsx` |
| A loading region | `LoadingSkeleton` / `SectionCardSkeleton` / `KpiRowSkeleton` / `DashboardPageSkeleton` | `page-chrome.tsx` |
| A busy action | Swap the button's label («در حال ثبت…») and disable it — never a spinner | — |
| A form field | `Field` + `inputClass`, or the shadcn `Input`/`Select` | `ui.tsx`, `components/ui/` |
| An error / info callout | `ErrorBox` / `InfoBox` | `ui.tsx` |
| A modal or side panel | `overlayPanelClass` | `page-chrome.tsx` |
| A dropdown popover | `popoverPanelClass` | `page-chrome.tsx` |
| A date input | `JalaliDatePicker` — **never** `<input type="date">` | `jalali-date-picker.tsx` |
| A money amount | `useMoney().format` / `formatMoneyText` | `@/lib/money` |
| Any user-facing number | `toPersianDigits` / `formatPersianNumber` | `@/lib/digits` |

### When an operational variation is allowed

The POS sell screen is an **approved dense variation** of this same system, not
an exception to it. The variation is allowed only on **full-screen operational
surfaces** — POS, KDS, the floor plan, the waiter board, the delivery board, the
orders queue — and only in these dimensions:

- **taller touch targets** (44–52px instead of 40px): `FilterChip dense`;
- **denser cards and tighter gutters**, because the screen is read at arm's
  length at a counter;
- **a smaller page header**, or none, where the surface fills the viewport;
- **an amber filled CTA**, which on ordinary pages is teal.

Everything else is unchanged: same tokens, same radii, same colour roles, same
motion budget, same empty/loading/error states. The variation is **not** a
licence to hand-roll a chip or a table — `FilterChip` has `dense` precisely so
that density is a prop rather than a fork.

**The inverse is equally a rule:** do not push POS's density onto ordinary CRM,
Growth or Website Management pages, and never copy one app's navigation items,
content or business fields into another app to make them look alike. Share the
visual language; keep each workflow.

Note that CRM, Growth and Website Management render their app header in an **app
shell** and their menu in the dashboard sidebar, rather than using an in-page
`SectionNav`. That matches their information architecture and is deliberate —
do not "fix" it into a rail.

### The V19 accounting dialect (cockpit, orders, catalogue)

The Accounting app's V19 surfaces — the cockpit (`/accounting/overview`), the
orders queue and history, and the products catalogue board — are a **second,
approved dialect** of this same system, built from
`docs/design/bizamiz-{accounting,orders,orders-history,products}-v19.html`.
They are not drift from the rules above; they are the accounting realm's own
spelling of them:

- **Tokens.** `src/app/dashboard/v18/tokens.css` under `.v18-root` supplies the
  V19 palette: the green `--v18-primary`, the near-black `--v18-dark`, the
  4px spacing scale and the 8px radius cap.
- **Command header.** A two-row header — title + live sync pill + primary
  actions, then the screen's context/filter controls — stands in for
  `PageHeader` on these screens.
- **Dark service bar.** A four-tile dark architectural strip (40px grid,
  crosshair marks at the corners) summarising the screen. A tile may be a
  button that applies the filter it counts; the active tile carries a
  stronger border. The strip is the accounting cockpit's KPI vocabulary — it
  is **not** a card family to copy onto CRM, Growth, Website Management or
  settings pages.
- **Accent.** On these surfaces the green primary and the dark selected chip
  are the approved accent; the teal-brand / amber-selection rule in
  §Colour roles continues to govern ordinary pages. Do not mix the two
  accents inside one screen.
- **Products catalogue (2026-12).** `ProductsListSection` renders that strip,
  a chip row with live counts for its status filter, and sortable
  `DataTable` headers through the pure `sortProducts`/`nextSortState`
  helpers. `VariantSummary.updatedAt` is the real `items.updated_at` instant
  and is rendered through `formatJalali`. One tile per status, one chip per
  status, one sort per column — the same statuses everywhere.

### Before you call a screen complete

Run these, and say in your summary which ones you actually ran:

```bash
npx tsc --noEmit
npm test
npm run test:design      # design lint + primitive lint + loading coverage
npm run test:db          # needs the database
npm run build
npm run test:visual      # needs a built app + seeded database + Chromium
```

Then check the screen itself, not just the suite:

1. **Both themes** — toggle dark mode. A hardcoded light colour with no `dark:`
   pair is the most common regression, and the lint only catches the spellings
   it knows.
2. **Both widths** — a phone (375px) and a desktop. Section navs drill down on
   mobile; tables hand over to card lists.
3. **Every state** — hover a row, focus an input (teal ring) and a chip (amber
   ring), press a chip, disable a button, empty the list, force the error, and
   watch the loading skeleton. The language lives in the states as much as in
   the shapes.
4. **Keyboard only** — tab to every control, and check the focus ring is
   visible on each.
5. **Dates and numbers** — Jalali dates, Persian digits, and the business's
   selected money unit (Toman *or* Rial — never hard-coded).
6. **Against the reference** — open the matching approved screenshot beside the
   screen and compare the states, not just the layout.

## Checking your work

The bans on this page are **executable**, and there is no baseline anywhere — every file
must pass every rule:

- `src/app/dashboard/design-lint.test.ts` greps every non-test dashboard file for the
  banned patterns (cool neutrals, heavy shadows, restated card/page skins, light-only colour
  classes with no token/`dark:` counterpart, raw hex, solid `bg-white` off a QR image,
  comma-rgba shadow spellings, `animate-spin`, bare loading copy, a bare `<h1>` on a route),
  and checks that **every dashboard route carries the frame** —
  `PageShell` in the page or in a component it imports.
- `src/app/design-lint.test.ts` holds the same line on every other tenant-facing surface:
  login, welcome, setup, invite, consent, the business directory and `src/components`
  (minus the shadcn layer and the deliberately separate platform console).
- `src/app/dashboard/primitive-lint.test.ts` is the **structural** half: it walks the JSX
  and fails a screen that hand-builds a table (`<thead>` without `DataTable`), a filter
  chip (an `aria-pressed` button carrying the amber fill), a KPI tile (a local `StatCard`)
  or a rich empty state (an amber icon chip in a centred column). Operational surfaces are
  exempt **by path**, listed once with the reason. The table rule is now
  **unconditional**: the `TABLE_MIGRATION_BACKLOG` exception list was deleted when the last
  hand-rolled table was migrated, so there is no longer any way to exempt a file — a new
  `<thead>` in a non-operational tenant file fails immediately.
- `src/app/loading-coverage.test.ts` requires a skeleton boundary above every layout realm,
  and that every client component which starts a fetch also renders a `*Skeleton`.
- `src/app/reference-screenshots.test.ts` keeps this document honest about the approved
  screenshots: it fails if the six images are added and the availability note above still
  says they are missing, and equally if that note is deleted while they are still absent.

Run the lints with:

```bash
npm run test:design
# = vitest run src/app/dashboard/design-lint.test.ts src/app/design-lint.test.ts \
#              src/app/dashboard/primitive-lint.test.ts src/app/loading-coverage.test.ts \
#              src/app/reference-screenshots.test.ts
```

Those five files are also a required job on every pull request
(`.github/workflows/test.yml` → `design-checks`), together with the
`visual-regression` job described in
[`docs/design/visual-regression.md`](design/visual-regression.md).

The equivalent greps, if you want to see the violations yourself:

```bash
grep -rn 'shadow-sm\|shadow-md\|shadow-lg' src/app/dashboard/ src/app/login src/app/welcome src/app/setup && echo "card shadow drifted"
grep -rnE 'text-(gray|slate|zinc|neutral)-|bg-(gray|slate|zinc|neutral)-' src/app/dashboard/ && echo "cool neutral drifted"
grep -rnE -- '-\[#[0-9a-fA-F]{3,8}\]' src/app/dashboard/ && echo "raw hex drifted"
grep -rn 'animate-spin' src/app/dashboard/ src/app/login src/app/welcome src/app/components && echo "spinner drifted"
grep -rnE '(bg|text|border)-stone-[0-9]|(?<!/)bg-white\b' src/app/dashboard/ src/app/login src/app/welcome src/app/setup src/app/components | grep -v 'dark:' && echo "light-only colour drifted (dark mode)"
grep -rn 'mx-auto w-full max-w-\[' src/app/dashboard/ --include='*.tsx' | grep -v page-chrome && echo "PageShell bypassed"
# `platform/` is a separate identity and the POS-family paths are approved operational
# surfaces, so both are excluded here exactly as primitive-lint.test.ts excludes them.
grep -rn '<thead' src/app --include='*.tsx' \
  | grep -v data-table \
  | grep -vE 'src/app/platform/|src/app/dashboard/(pos|kitchen|floor|waiter|delivery|watch)/' \
  && echo "hand-rolled table in a tenant file (no exceptions remain)"
grep -rn '<h1' src/app/dashboard/ --include='page.tsx' && echo "PageHeader bypassed"
```

And the visual check: build the page, open it next to the matching reference screenshot, and
compare the *states* — hover a row, focus an input, press a chip. The language is in the
states as much as in the shapes.

And the automated visual check: `npm run test:visual` renders representative screens of
all four apps (including **both** Website Management managers) in a pinned Chromium at a
fixed viewport, timezone and locale with reduced motion, and diffs them against the
baselines in [`docs/design/visual/`](design/visual). Read
[`docs/design/visual-regression.md`](design/visual-regression.md) before touching a
baseline — a baseline is an approval, not a cache, and re-recording one to clear a red run
silently converts a regression into the new normal.

Older captures of the seeded demo data live in
[`docs/design/verification/`](design/verification); they document the earlier token
normalization and are historical, like the archived references.
