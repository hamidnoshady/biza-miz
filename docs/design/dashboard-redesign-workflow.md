# Bizamiz dashboard redesign workflow

## From page request to release

1. **Inspect the current page.** Open the requested Bizamiz route in the browser. Use a permitted demo or test workspace and record the URL, environment and business capabilities observed. Inspect the current GitHub code and trace the page through its real APIs or server actions, including validation, permissions, tenant scoping, settings and responses. Identify which supported business types change the page and which differences are driven by capabilities. Report any browser or API checks that could not be completed.
2. **Prepare the HTML review.** Load the `frontend-design` skill for every requested page. Review the existing HTML, shared assets and design notes in `docs/design/`. Keep previous design work and save the new or revised standalone HTML there. Show the common layout and applicable business-type variations using capability-based sections. Match real API contracts and show loading, empty, error and permission states where relevant. Label any sample data in the HTML preview. Check interactions, accessibility, RTL, and the light and dark viewport matrix below.
3. **Wait for Hamid's decision on the HTML.** Share the preview and identify the variations and checks covered. If Hamid requests changes, revise the HTML and submit it for review again. If Hamid rejects it, stop that version. Start platform implementation only after Hamid explicitly approves the page's HTML.
4. **Implement and verify in staging.** Build the approved page into Bizamiz using shared components, real APIs and capability-based variations. Check server-side permissions and tenant isolation. In the same change, remove the page's superseded runtime layouts, components, styles, assets and obsolete flags. Check static references, routing, configuration, dynamic imports and external consumers before deleting files. Keep shared code still in use, documented compatibility redirects and HTML design references. Run repository checks, deploy through the existing staging workflow, and verify each applicable business type through its normal entry point. Record the deployed revision, URL, results and any retained shared or compatibility code.
5. **Promote the complete redesign to production.** Wait until every page in the agreed redesign scope is approved, implemented and verified in staging. Use the existing production promotion workflow after Hamid authorizes that release. Record and verify the live result.

The HTML review may use clearly labeled fixtures. The shipped platform must use real APIs and handlers.

## Frontend review checklist

Apply this checklist to every Bizamiz frontend change.

1. **Compare current UI.** Inspect the live page and source. Compare two relevant redesigned routes where available, including a sibling in the same app. For each affected pattern, identify the shared component or token in [the design system](../design-system.md). Reuse it for matching roles across pages, including font family, size, weight, line height, tabular numerals, color, spacing, borders, radii, icons, and control density. Compare page headers, filters, tabs, buttons, forms, tables and cards, statuses, drawers, and their interaction states as applicable. Preserve approved app-specific design patterns and business capabilities. Fix shared drift at its source when that change is in scope and record any exception.
2. **Check the browser.** Test desktop (1440×900), tablet (768×1024), and mobile (375×812) in light and dark themes. Check RTL and any other direction the surface supports. Cover the relevant roles, business variations, loading, empty and error states, and common actions. Check horizontal overflow, clipped labels and fields, table-to-card behavior, drawers, keyboard focus, touch targets, and floating controls overlapping actions or content.
3. **Record evidence.** Name the reference routes, shared components or tokens reused, tested viewports, themes, capabilities and interactions. Include representative screenshots or test output and report specific unchecked cases.

## Design specification

The following is Hamid's supplied design specification.

1. Design System & Tokens (Vercel Technical Minimalism · RTL)
Single Source of Truth (tokens.css):
Light Mode (default): --bg: #ffffff, --surface: #fafafa, --surface-elevated: #ffffff, --surface-dark: #171717, --border: #ebebeb, --border-strong: #d4d4d4, --text: #171717, --text-muted: #4d4d4d, --primary: #297a3a, --on-primary: #ffffff.
Dark Mode (html[data-theme="dark"]): --bg: #0a0a0a, --surface: #111111, --surface-elevated: #141414, --border: #262626, --border-strong: #3d3d3d, --text: #ededed, --text-muted: #a1a1a1, --primary: #3ea654.
Semantic Status (always paired with icon + Persian label, never color-only): Warning #9a5b13 / #fff8eb, Danger #b42318 / #fef3f2.
Spacing, Radii & Shadows:
Strict 4px spacing scale (4, 8, 12, 16, 20, 24, 32, 40px).
Crisp technical radii: sm: 1px, md: 2px, lg: 6px, xl: 8px, pill: 9999px (no bubbly consumer radii).
Hairline 1px card borders (0 0 0 1px var(--border)) instead of heavy drop shadows.
CSS Hygiene & Specificity:
Zero !important declarations.
Wrap base button/link resets in :where(...) or @layer base so single-class component styles never lose borders, backgrounds, or padding.
Apply appearance: none (-webkit-appearance: none; -moz-appearance: none;) on all <select> elements so only one custom chevron renders.
Place utility .is-hidden / [hidden] rules at the end of the stylesheet so they always override display: flex/grid.
Delete all old/legacy CSS files and replaced components as each page is migrated—never leave conflicting legacy styles behind.
2. Typography, Localization & Persian RTL Rules
100% Persian Farsi Copy & Digits — Zero English Leaks:
Primary font: Vazirmatn (font-variant-numeric: tabular-nums on all numbers, prices, and dates).
Never expose raw backend enums, technical keys, or Latin digits (missing, woocommerce_order, open, held, CRM, CSV/Excel/PDF, #15557)—map every enum through a central Persian dictionary (ثبت‌نشده, سفارش ووکامرس, باز, نگه‌داشته, ارتباط با مشتری, فایل اکسل, #۱۵۵۵۷).
Reserve Geist Mono strictly for keyboard shortcuts (<kbd>Ctrl K</kbd>, /).
Signed Numbers & Deltas in RTL:
Wrap every negative currency amount and signed delta (-۴٬۳۲۳٬۸۰۸, +۵٬۰۰۰) in <bdi dir="ltr"> (unicode-bidi: isolate) so signs never trail on the right edge.
Jalali (Shamsi) Persian Date Picker Everywhere:
Every date input, filter, and form date field MUST use the shared viewport-clamped Jalali Date Picker (Saturday-first ش ی د س چ پ ج, auto-flip upward, clamped inside desktop & 375px viewports, converting cleanly to/from backend API format). Never use native Gregorian <input type="date">.
3. Global Shell & Canonical Page Structure (No Per-Page Rebuilds)
Single Global Shell (mounted once across all routes):
Global Topbar (60px): Sidebar toggle, dynamic RTL breadcrumbs (hiding ancestor crumbs at <= 600px so the bell never overflows 375px), compact <kbd>Ctrl K</kbd> Command Palette Search, and Notifications popover with real items & unread badge.
Global V19 Sidebar: Unified brand header (bizamiz), collapsible accordion nav groups with collapsed item counts, inline Persian menu filter for large in-app menus, بازگشت به میز کار inside sub-apps, account credit + cloud sync context card, shift toggle, profile footer, desktop 72px icon rail with hover tooltips, and mobile slide-over drawer.
Global Floating AI Dock: Persists across routes with interruptible WAAPI FLIP morph (26px → 12px radius, overflow: hidden, cubic-bezier(0.16, 1, 0.3, 1)).
Bottom Scroll Clearance: Every main scrollable container MUST have padding-bottom: 144px+ so the floating AI dock never occludes bottom cards, tables, or CTAs.
Canonical 2-Row Command Header (identical across all pages, matching حسابداری):
Row 1: <h1> title + inline live sync pill on the right; primary/secondary actions on the left (no floating eyebrow above <h1>).
Row 2: Inline workspace tabs, mode switchers, or filter controls.
Dark Architectural Hero / KPI Strip (#171717 + 40px hairline grid & + corner crosshairs): Used consistently for top-level executive summaries and live KPI cockpits.
4. Interactions, Forms, Tables & Offcanvas Drawers
Left-Edge RTL Offcanvas Drawers Only (Zero Center Form/Detail Modals):
Every form and record detail view MUST either link to its dedicated page (when one exists) OR open in the shared Left-Edge RTL Offcanvas Drawer (left: 0, border-right: 1px solid var(--border), sticky footer, inert + aria-hidden="true" when closed)—never on the right edge over the sidebar, and never as a center modal.
Structured, Sortable Hairline Data Tables:
Always use crisp <thead> + sortable columns on desktop (<= 5 primary columns; verbose metadata lives in the left offcanvas drawer, never bloated 11-column tables or messy inline row accordions).
At <= 769px, every table MUST transform cleanly into a zero-overflow 2-column hairline card-grid layout so amounts, status pills, and primary labels stay immediately readable without horizontal clipping.
Global Core + Business-Type Extension Slots:
Build ONE global page per module (Orders, Orders History, POS, Products/Menu) and conditionally render industry-specific controls (کافه و رستوران, فروشگاه, طلا و جواهر, ساعت, پوشاک, آرایشی, عمده‌فروشی) via capability flags—never duplicate whole pages per business type.
Keep UI behavior settings (like POS Customer/Table requirements) configurable via state/settings APIs in the main Settings section rather than cluttering operational pages.
5. Real Backend APIs, Accessibility & Responsive Verification
Real Backend APIs Only: Every list, KPI, filter, form submission, mutation, validation rule, loading skeleton, empty state, and Persian error message MUST be backed by real APIs—never ship mock arrays or fake handlers.
Accessibility: outline: 2px solid var(--primary); outline-offset: 2px; focus rings, >= 44px touch targets on mobile (<= 769px) and >= 48–52px in Touch Fullscreen POS mode, prefers-reduced-motion support, and inert focus management on all closed drawers/overlays.
Verification Gate: Zero console/network errors, 0px horizontal overflow across 1440×900, 768×1024, and 375×812, in both Light and Dark modes.
