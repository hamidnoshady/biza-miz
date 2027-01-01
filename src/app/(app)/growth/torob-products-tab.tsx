"use client";

import type { Ref } from "react";
import { ExternalLinkIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { V18Alert, V18Button, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { DataTable } from "@/app/dashboard/data-table";
import { formatJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";
import { cmsSectionHref, wpSectionHref } from "@/app/(app)/websites/website-routes";
import {
  PRODUCT_STATE_COPY,
  PUBLICATION_RULE_COPY,
  type PublicationRule,
  type TorobDecision,
} from "@/lib/torob/publication";
import { TOROB_FEED_SKIP_COPY } from "@/lib/torob/feed";
import { TOROB_PRODUCT_STATUS_COPY, torobStatusTone } from "@/lib/torob/observed-state";
import {
  TOROB_PRODUCT_EVIDENCE_FILTERS,
  filterProductEvidence,
  formatPersianNumber,
  type TorobProductEvidenceKey,
  type TorobProductEvidence as TorobProductEvidenceShape,
} from "@/lib/torob/workspace";
import type { FeedPreview, PublicationResponse } from "./torob-workspace-shared";
import { formatToman } from "./torob-workspace-shared";
import { StateBox } from "./torob-workspace-ui";
import styles from "./torob-workspace.module.css";

const STATE_TONE = {
  published: "positive",
  excluded: "neutral",
  unselected: "neutral",
  blocked: "danger",
} as const;

function DecisionButton({
  decision,
  rule,
  disabled,
  onDecide,
}: {
  decision: TorobDecision | null;
  rule: PublicationRule;
  disabled: boolean;
  onDecide: (decision: TorobDecision | null) => void;
}) {
  const next: TorobDecision | null =
    decision === null ? (rule === "selected" ? "include" : "exclude") : decision === "include" ? "exclude" : null;
  const label = next === "include" ? "انتشار در ترب" : next === "exclude" ? "کنار گذاشتن" : "بازگرداندن به قاعده";
  return (
    <V18Button size="sm" disabled={disabled} onClick={() => onDecide(next)}>
      {label}
    </V18Button>
  );
}

export function TorobProductsTab({
  data,
  search,
  page,
  onSearchChange,
  onPageChange,
  filter,
  onFilterChange,
  evidenceFor,
  canConfigure,
  busy,
  onWrite,
  onBuildPreview,
  feed,
  onOpenProduct,
  periodDenied,
  hasObservation,
  headingRef,
}: {
  data: PublicationResponse;
  search: string;
  page: number;
  onSearchChange: (value: string) => void;
  onPageChange: (page: number) => void;
  filter: TorobProductEvidenceKey;
  onFilterChange: (filter: TorobProductEvidenceKey) => void;
  evidenceFor: (productId: string) => TorobProductEvidenceShape;
  canConfigure: boolean;
  busy: boolean;
  onWrite: (body: Record<string, unknown>, message: string) => void;
  onBuildPreview: () => void;
  feed: FeedPreview | null;
  onOpenProduct: (productId: string) => void;
  periodDenied: boolean;
  hasObservation: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const { shop, counts, page: paging, products, ruleCopy } = data;
  const rule = shop.publicationRule as PublicationRule;
  const fixHref = shop.kind === "woocommerce" ? wpSectionHref("overview") : cmsSectionHref("overview");
  const filtered = filterProductEvidence(
    products.map((product) => ({ product })),
    filter,
    evidenceFor,
  );
  const totalMatching = paging.matching;
  const catalogueEmpty = counts.total === 0 && !search;
  const searchEmpty = products.length === 0 && search.trim() !== "";
  const filterEmpty = products.length > 0 && filtered.length === 0;
  const resultCount = filter === "all"
    ? formatPersianNumber(totalMatching)
    : `${formatPersianNumber(filtered.length)} از ${formatPersianNumber(totalMatching)}`;

  return (
    <div className={styles.pageStack}>
      <h2 ref={headingRef} tabIndex={-1} className={styles.visuallyHidden}>محصولات ترب</h2>
      <V18Panel
        title="قاعدهٔ انتشار"
        description={ruleCopy[rule].summary}
        actions={
          canConfigure ? (
            <div className="flex flex-wrap items-center gap-2">
              <V18Button
                size="sm"
                variant={rule === "all" ? "primary" : "default"}
                disabled={busy || rule === "all"}
                onClick={() => onWrite({ rule: "all" }, "قاعدهٔ انتشار ذخیره نشد.")}
              >
                {ruleCopy.all.label}
              </V18Button>
              <V18Button
                size="sm"
                variant={rule === "selected" ? "primary" : "default"}
                disabled={busy || rule === "selected"}
                onClick={() => onWrite({ rule: "selected" }, "قاعدهٔ انتشار ذخیره نشد.")}
              >
                {ruleCopy.selected.label}
              </V18Button>
            </div>
          ) : (
            <V18Pill tone="neutral">فقط خواندنی</V18Pill>
          )
        }
      >
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>{ruleCopy[rule].untouched}</p>
          <label className="flex items-center gap-2 text-foreground min-h-11">
            <input
              type="checkbox"
              className="size-4 rounded border-border"
              checked={shop.includeOutOfStock}
              disabled={busy || !canConfigure}
              onChange={(event) =>
                onWrite(
                  { rule, includeOutOfStock: event.target.checked },
                  "تنظیم ناموجودها ذخیره نشد.",
                )
              }
            />
            محصولات ناموجود هم در فید بمانند
          </label>
          <p className="text-xs">
            محصولی که در فروشگاه منتشر نشده باشد در هر حالتی به ترب نمی‌رود؛ برای انتشار باید نخست در خود
            فروشگاه منتشر شود.
          </p>
          {!canConfigure ? (
            <V18Alert tone="info" title="دسترسی فقط خواندنی">
              مشاهدهٔ محصولات و شواهد مجاز است؛ تغییر قاعدهٔ انتشار و انتخاب محصولات به مجوز تنظیم ترب نیاز دارد.
            </V18Alert>
          ) : null}
        </div>
      </V18Panel>

      <V18Panel
        title="محصولات ترب"
        description="قیمت فروشگاه، وضعیت انتشار و شواهد تأییدشدهٔ هر محصول. جایگاه مشاهده‌شده و پیشنهادهای رقیب در دسترس نیست."
        actions={
          <V18Button size="sm" disabled={busy} onClick={onBuildPreview}>
            پیش‌نمایش فید
          </V18Button>
        }
      >
        <div className={styles.searchRow}>
          <div className={styles.searchBox}>
            <label className={styles.visuallyHidden} htmlFor="torob-product-search">
              جست‌وجوی نام یا شناسهٔ محصول
            </label>
            <input
              id="torob-product-search"
              className={styles.searchInput}
              placeholder="نام یا شناسهٔ محصول"
              value={search}
              onChange={(event) => {
                onPageChange(1);
                onSearchChange(event.target.value);
              }}
              autoComplete="off"
              spellCheck={false}
            />
            {search ? (
              <button
                type="button"
                className={styles.searchClear}
                aria-label="پاک کردن جست‌وجو"
                onClick={() => {
                  onSearchChange("");
                  onPageChange(1);
                }}
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <label className={styles.visuallyHidden} htmlFor="torob-evidence-filter">
            فیلتر شواهد
          </label>
          <select
            id="torob-evidence-filter"
            className={styles.filterSelect}
            value={filter}
            onChange={(event) => onFilterChange(event.target.value as TorobProductEvidenceKey)}
          >
            {TOROB_PRODUCT_EVIDENCE_FILTERS.map((option) => (
              <option key={option.key} value={option.key}>{option.label}</option>
            ))}
          </select>
          <span className={styles.resultCount} aria-live="polite">
            {resultCount} محصول
          </span>
        </div>

        <div className="mt-4">
          {filtered.length === 0 ? (
            catalogueEmpty ? (
              <StateBox title="این فروشگاه هنوز محصولی ندارد">
                کاتالوگ این وب‌سایت محصولی برای انتشار ندارد. پس از افزودن محصول در بخش وب‌سایت، این فهرست پر می‌شود.
              </StateBox>
            ) : searchEmpty ? (
              <StateBox title="محصولی با این جست‌وجو پیدا نشد">
                نام یا شناسه را کوتاه‌تر کنید یا جست‌وجو را پاک کنید. این نتیجه با خالی بودن کاتالوگ فرق دارد.
                <span className="block mt-2">
                  <V18Button size="sm" variant="soft" onClick={() => { onSearchChange(""); onPageChange(1); }}>
                    پاک کردن جست‌وجو
                  </V18Button>
                </span>
              </StateBox>
            ) : filterEmpty ? (
              <StateBox
                title="با این فیلتر شواهدی پیدا نشد"
                action={
                  <V18Button size="sm" variant="soft" onClick={() => onFilterChange("all")}>
                    نمایش همهٔ محصولات
                  </V18Button>
                }
              >
                محصولاتی در این صفحه وجود دارند، اما هیچ‌کدام با فیلتر انتخاب‌شده شاهد تأییدشده‌ای ندارند.
              </StateBox>
            ) : (
              <StateBox title="محصولی در این صفحه نیست">
                این صفحه رکوردی برنگرداند؛ ممکن است صفحهٔ فعلی خالی باشد. صفحهٔ اول را امتحان کنید.
              </StateBox>
            )
          ) : (
            <DataTable
              caption="محصولات این فروشگاه، قیمت، وضعیت انتشار، وضعیت گزارش‌شدهٔ ترب و شواهد قابل استفاده"
              tableClassName={styles.responsiveTable}
              dedicatedMobileView
              frame={false}
            >
              <thead>
                <tr>
                  <th scope="col">محصول</th>
                  <th scope="col">قیمت ما</th>
                  <th scope="col">وضعیت انتشار</th>
                  <th scope="col">گزارش ترب</th>
                  <th scope="col">شواهد</th>
                  <th scope="col">جزئیات</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map(({ product }) => {
                  const evidence = evidenceFor(product.id);
                  return (
                    <tr key={product.id}>
                      <td data-label="محصول">
                        <div className="min-w-0">
                          <span className="font-medium text-foreground">{product.name}</span>
                          <span className={styles.cellSub}>
                            <span className={styles.mono}>{product.id}</span>
                            {product.categoryName ? ` · ${product.categoryName}` : ""}
                          </span>
                        </div>
                      </td>
                      <td data-label="قیمت ما">
                        <span className={styles.numeric}>{formatToman(product.priceToman)}</span>
                      </td>
                      <td data-label="وضعیت انتشار">
                        <V18Pill tone={STATE_TONE[product.state]}>{PRODUCT_STATE_COPY[product.state]}</V18Pill>
                        {product.reasonCopy ? (
                          <span className={styles.cellSub}>
                            {product.reasonCopy}{" "}
                            <Link className="text-primary hover:underline" href={fixHref}>
                              رسیدگی در وب‌سایت
                              <ExternalLinkIcon className="inline h-3 w-3" aria-hidden />
                            </Link>
                          </span>
                        ) : null}
                      </td>
                      <td data-label="گزارش ترب">
                        {product.torobStatus ? (
                          <>
                            <V18Pill tone={torobStatusTone(product.torobStatus)}>
                              {TOROB_PRODUCT_STATUS_COPY[product.torobStatus]}
                            </V18Pill>
                            {product.torobPages > 1 ? (
                              <span className={styles.cellSub}>{toPersianDigits(product.torobPages)} صفحه در ترب</span>
                            ) : null}
                          </>
                        ) : (
                          <span className={styles.cellSub}>
                            {hasObservation ? "بدون وضعیت گزارش‌شده" : "خوانده نشده"}
                          </span>
                        )}
                      </td>
                      <td data-label="شواهد">
                        <V18Pill tone={evidence.tone}>{evidence.label}</V18Pill>
                        <span className={styles.cellSub}>
                          {periodDenied
                            ? "کلیک‌ها: بدون دسترسی"
                            : `جایگاه مشاهده‌شده: نامشخص · کلیک: ${formatPersianNumber(evidence.clickCount)}`}
                        </span>
                      </td>
                      <td data-label="جزئیات">
                        <div className="flex flex-wrap items-center gap-2 justify-end">
                          <V18Button size="sm" onClick={() => onOpenProduct(product.id)}>
                            جزئیات
                          </V18Button>
                          {canConfigure ? (
                            <DecisionButton
                              decision={product.decision}
                              rule={rule}
                              disabled={busy}
                              onDecide={(decision) =>
                                onWrite({ productId: product.id, decision }, "انتخاب این محصول ذخیره نشد.")
                              }
                            />
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTable>
          )}
        </div>

        {paging.totalPages > 1 ? (
          <div className={styles.pager}>
            <V18Button size="sm" disabled={busy || paging.page <= 1} onClick={() => onPageChange(paging.page - 1)}>
              صفحهٔ قبل
            </V18Button>
            <span>
              صفحهٔ {toPersianDigits(paging.page)} از {toPersianDigits(paging.totalPages)}
            </span>
            <V18Button
              size="sm"
              disabled={busy || paging.page >= paging.totalPages}
              onClick={() => onPageChange(paging.page + 1)}
            >
              صفحهٔ بعد
            </V18Button>
          </div>
        ) : null}
        <p className={styles.cellSub}>
          محصولات این صفحه با جست‌وجوی سرور و فیلتر شواهد نمایش داده می‌شوند؛ «در فید ترب» یعنی بیزامیز آن را
          برای ترب آماده می‌کند و نمایش در ترب فقط از گزارش خود ترب خوانده می‌شود.
        </p>
      </V18Panel>

      {feed ? <FeedPreviewPanel feed={feed} /> : null}
    </div>
  );
}

function FeedPreviewPanel({ feed }: { feed: FeedPreview }) {
  if (feed.status === "blocked") {
    return (
      <V18Panel title="پیش‌نمایش فید" description="همان چیزی که ترب با این قاعده دریافت می‌کند.">
        <p className="text-sm font-medium text-foreground">فید ساخته نشد</p>
        <p className="mt-1 text-sm text-muted-foreground">{feed.blocked?.message ?? "دلیل نامشخص"}</p>
      </V18Panel>
    );
  }
  const summary = feed.summary;
  return (
    <V18Panel title="پیش‌نمایش فید" description="همان چیزی که ترب با این قاعده دریافت می‌کند.">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-medium text-foreground">آمادهٔ ارسال: {toPersianDigits(summary?.total ?? 0)} صفحه</span>
        <span className="text-muted-foreground">
          موجود {toPersianDigits(summary?.inStock ?? 0)} · ناموجود {toPersianDigits(summary?.outOfStock ?? 0)}
        </span>
        <span className="text-muted-foreground">
          {toPersianDigits(summary?.pageCount ?? 1)} صفحهٔ فید (هر صفحه ۱۰۰ محصول)
        </span>
        <span className="text-xs text-muted-foreground">
          ساخته‌شده {toPersianDigits(formatJalali(new Date(feed.builtAt), { withTime: true }))}
        </span>
      </div>
      <p className={styles.cellSub}>
        این فهرست چیزی است که برای ترب آماده می‌شود؛ ارسال آن مرحلهٔ بعد است و دیده‌شدن در ترب را فقط خود
        ترب تأیید می‌کند.
      </p>
      {summary?.skippedTotal && summary.skippedTotal > 0 ? (
        <div className="mt-2 space-y-1">
          <p className="text-xs font-medium text-foreground">
            {toPersianDigits(summary.skippedTotal)} محصول منتشر نمی‌شود:
          </p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {(summary.skippedByReason ?? []).map((entry) => (
              <li key={entry.reason}>{entry.copy} ({toPersianDigits(entry.count)})</li>
            ))}
          </ul>
        </div>
      ) : null}
      {feed.skipped.length > 0 ? (
        <ul className="mt-2 space-y-0.5 text-xs text-muted-foreground">
          {feed.skipped.slice(0, 5).map((entry) => (
            <li key={`${entry.productId}:${entry.variantId ?? ""}`}>
              {entry.name} — {TOROB_FEED_SKIP_COPY[entry.reason]}
            </li>
          ))}
          {feed.skipped.length > 5 ? <li>و {toPersianDigits(feed.skipped.length - 5)} مورد دیگر…</li> : null}
        </ul>
      ) : null}
    </V18Panel>
  );
}
