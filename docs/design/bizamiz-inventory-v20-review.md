# Bizamiz Inventory V20 — full-section redesign preview

Status: **HTML review gate.** Nothing is implemented in the platform yet.
File: `docs/design/bizamiz-inventory-v20.html` (open it directly; no server, no network, fictional data).
Supersedes `bizamiz-inventory-v19-refined.html` for review; the V19 files stay as history.

## 1. Review rounds — what changed

### Round 3 (latest)

| Point | Change |
| --- | --- |
| «راهنمای سند» rules panel on the new receipt/issue screen | Removed with its permission note. The form now owns the full width, two-column fields, nothing beside it. |
| AI chat box looked wrong and was treated as page UI | Replaced with the shell's global dock copied from `bizamiz-orders-v19`: one rounded bar that expands on focus, spark mark, auto-growing textarea, send, «خودکار» mode, گفتگوها, collapse, and the floating transcript. Marked in the HTML as a global shell element. |
| Text fields, selects and offcanvas | Aligned to the five v19 references: `.form-field` anatomy, 12px/600 labels, 38px controls with 13px text and surface fill, select padding for the arrow, two-column form grid, `.lines-box` line tables, 500px drawer, 15.5px/700 drawer title, boxed `.meta-grid`, reference drop shadows. |

### Round 2

| Point | Change |
| --- | --- |
| Section tab strip under the hero looked wrong | Removed. The sidebar is the only section switcher, on every screen size. |
| «افزودن انبار» button sat loose under the fields | Moved into the panel header beside «خروجی» and it opens the warehouse drawer, like every other create action. |
| Global AI assistant missing | Added (round 3 swapped it for the real global dock). |
| Inner pages and offcanvas not designed | One shared drawer shell carries ten forms: warehouse, item, purchase, production, recipe, waste, transfer, return, opening stock, supplier. Document, count and record detail drawers keep their designs. |

## 2. Applicability matrix (modelled, not guessed)

| Destination | Hospitality · perpetual | Hospitality · periodic | Retail stock |
| --- | --- | --- | --- |
| لیست انبارها — warehouse list | ✓ | ✓ | ✓ |
| موجودی انبار — stock on hand, search, status chips | ✓ | ✓ | ✓ |
| انبارگردانی — counts | ✓ | — | ✓ |
| بستن دوره — period close | — | ✓ | — |
| ثبت رسید / حواله — document form with lines | ✓ | — | ✓ |
| رسید و حواله‌های انبار — document list + record | ✓ | ✓ (read-only) | ✓ |
| سند انبار — movement ledger / کاردکس | ✓ | — | — |
| اقلام انبار — items | ✓ | ✓ | ✓ |
| تولید — production orders | ✓ | — | — |
| دستورالعمل مصرف — consumption recipes | ✓ | ✓ | — |
| تأمین‌کنندگان — supplier view of the people directory | ✓ | ✓ | — |
| خرید — purchases | ✓ | ✓ | ✓ |
| ضایعات — waste | ✓ | — | — |
| انتقال بین انبارها — transfers | ✓ | — | — |
| بارکد و لیبل — barcode label | ✓ | — | — |
| موجودی اول دوره — opening stock | — | — | ✓ |
| برگشت کالا — returns | — | — | ✓ |
| گزارش‌ها — reports | — | — | ✓ |

Preview counts: **14 / 8 / 10**.

## 3. Drawers (offcanvas)

| Drawer | Fields | Lines | Opened from |
| --- | --- | --- | --- |
| افزودن انبار | نام، آدرس، تلفن، وضعیت، یادداشت | — | لیست انبارها |
| قلم جدید | نام، کد، بارکد، واحد پایه، واحد خرید، ضریب، آستانه، نوع، ردیابی، یادداشت | — | اقلام انبار |
| سفارش خرید | تأمین‌کننده، انبار مقصد، تاریخ، سررسید، مالیات، یادداشت | قلم / مقدار / بهای واحد | خرید |
| ثبت تولید | فرمول، تعداد بچ، انبار مواد، تاریخ، یادداشت | — | تولید |
| دستورالعمل مصرف | نام، قلم خروجی، مقدار، واحد، وضعیت | ماده / مقدار | دستورالعمل مصرف |
| ثبت ضایعات | قلم، مقدار، دلیل، انبار، تاریخ، یادداشت | — | ضایعات |
| انتقال بین انبارها | از انبار، به انبار، تاریخ، یادداشت | قلم / مقدار | انتقال |
| ثبت برگشت کالا | طرف‌حساب، دلیل، تاریخ، وضعیت، یادداشت | کالا / مقدار | برگشت کالا |
| موجودی اول دوره | انبار، تاریخ، یادداشت | کالا / مقدار / بهای واحد | موجودی اول دوره |
| افزودن تأمین‌کننده | نام، تلفن، انبار پیش‌فرض، کد شخص، وضعیت، یادداشت | — | تأمین‌کنندگان |
| ثبت رسید / حواله | نوع، انبار، طرف‌حساب، تاریخ شمسی، توضیح | قلم / مقدار / بهای واحد | سند انبار and header |
| شمارش انبار | انبار، تاریخ، یادداشت، بارکد و دوربین | اقلام شمارش‌شده | انبارگردانی |
| جزئیات رکورد | اطلاعات، سند حسابداری، سابقهٔ اصلاح | اقلام | هر فهرست |

Required fields block submit with a message; a valid submit closes the drawer and says nothing was sent. Line tables recalculate the total while typing.

## 4. Verified

- 18 combinations: 3 setups (hospitality perpetual, hospitality periodic, retail) × 2 themes × 3 viewports.
- 192 section renders, no page overflow, no console or page errors.
- Global dock present on every combination: expands on focus, sends a question, shows the reply in the transcript with a real answer from the fixtures, closes on Escape, never covers the review control.
- All 10 drawers open at the reference 500px width with their fields and controls; the document, count and record drawers still work.
- The document screen no longer contains «راهنمای سند».
- Shots attached to the review message are review artefacts, not committed baselines.

## 5. Not done here (deliberately)

- Print, export and barcode download are preview messages; no file or paper output.
- Nothing is persisted: every drawer submit is a demo confirmation.
- Periodic costing and lot variants are shown only where the current code exposes a distinct screen; the full capability list still needs the staging confirmation listed in the V19 brief §9.

## 6. Next step after HTML approval

Implement section by section on the canonical `src/app/(app)/accounting/inventory` route, reusing the shared primitives (`page-chrome`, `data-table`, `filters`, `ui`) and keeping the hospitality / retail stock domain owners behind the same checks (`inventory.view`, branch scope, tenant RLS).
