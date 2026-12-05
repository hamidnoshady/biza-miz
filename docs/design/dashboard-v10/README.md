# V10 global shell — staging verification set

Captured on **staging.bizamiz.ir** from image `ghcr.io/hamidnoshady/biza-miz:sha-7283fe7`
(`APP_IMAGE_SHA=7283fe7`, healthy) on 2026-12-05, with the pinned Playwright
Chromium (1440/1280/1024/768/390/360, light and dark).

| File | What it proves |
|---|---|
| `dashboard-1440-light.png` | the V10 rail, one top bar, credit in the header, one dock |
| `dashboard-1440-collapsed.png` | 78px icon-only rail, 50x44 branch dot, avatar-only footer |
| `dashboard-1440-dark.png` | the same shell on the dark surface |
| `notifications-1440.png` | rebuilt inbox panel: unread count, mark-all, همه/خوانده‌نشده, footer |
| `profile-menu-1440.png` | identity header, shift, platform items and sign-out in the profile menu |
| `accounting-1440-light.png` | an app route: launcher active and its sections embedded in the same rail |
| `accounting-1440-dark.png` | the same app route in dark mode |
| `workspace-1440.png` | My Workspace on an eligible tenant (AEC demo), same shell |
| `pos-1440.png` | the POS screen inside the same rail/top bar/dock |
| `dashboard-390-light.png`, `dashboard-390-dark.png`, `dashboard-360-light.png` | phone layout and the drawer toggle |
| `drawer-390.png` | the 286px off-canvas rail with backdrop |

`verification-report.json` is the machine output of the run: **61/61 checks**,
no failed console responses. It covers one sidebar, one settings entry, one AI
dock, collapsed width/labels/branch, notification states, profile identity and
shift, LTR scroller, every app route, the workspace tenant, responsive rail
widths, the mobile drawer and dark mode.

Reproduce with the script kept in the PR description (Playwright inside the
staging app container, which ships Chromium for receipt printing).
