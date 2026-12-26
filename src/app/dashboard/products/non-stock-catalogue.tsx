"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useMoney } from "@/components/money/money-context";
import { buttonVariants } from "@/components/ui/button";
import { ACCOUNTING_WORKSPACE_HREFS, accountingProductsHref } from "@/lib/app-routes";
import { formatPersianNumber } from "@/lib/digits";
import { SERVICE_TEMPLATE_KIND_LABELS, type ServiceTemplate } from "@/lib/product-service-template-input";
import type { MenuTreePayload } from "@/lib/restaurant-menu";
import { DataTable, DataTableBody, DataTableHead, DataTableRow, Td, Th } from "../data-table";
import { FilterChip, FilterChipRow, SearchField } from "../filters";
import { StatusBadge } from "../page-chrome";
import { CatalogueHeader, CatalogueKpiStrip, CatalogueKpiStripSkeleton, CataloguePanel, CatalogueSkeletonList, CatalogueState, type CatalogueMetricTile } from "../catalogue/catalogue-ui";
import catalogueStyles from "../catalogue/catalogue.module.css";
import { V18Button } from "../v18/v18-ui";
import { useResourceIdentityGeneration } from "../resource-identity";
import { api } from "../ui";

type CatalogueProps = {
  mode: "menu" | "service";
  locationId: string;
  locationName: string;
  canEdit: boolean;
};

type Row = {
  id: string;
  name: string;
  category: string;
  searchText: string;
  priceRial: string | null;
  isActive: boolean;
};

async function loadRows(mode: CatalogueProps["mode"], locationId: string, signal: AbortSignal): Promise<Row[]> {
  if (mode === "menu") {
    const result = await api<MenuTreePayload>("/api/menu", { signal });
    if (!result.ok) throw new Error("menu_read_failed");
    const categories = new Map(result.data.categories.map((category) => [category.id, category.name]));
    return result.data.items.map((item) => ({
      id: item.id,
      name: item.name,
      category: (item.category_id && categories.get(item.category_id)) || "بدون دسته",
      searchText: item.sku ?? "",
      priceRial: String(item.price),
      isActive: item.is_active,
    }));
  }
  const result = await api<{ templates: ServiceTemplate[] }>("/api/sales/service-templates", {
    signal,
    headers: { "x-product-location-id": locationId },
  });
  if (!result.ok) throw new Error("templates_read_failed");
  return result.data.templates.map((template) => ({
    id: template.id,
    name: template.name,
    category: SERVICE_TEMPLATE_KIND_LABELS[template.kind],
    searchText: template.description ?? "",
    priceRial: template.priceRial,
    isActive: template.isActive,
  }));
}

/** Drop all old branch data and filters on the same identity boundary as POS. */
export function NonStockCatalogue(props: CatalogueProps) {
  const generation = useResourceIdentityGeneration();
  return <CatalogueBoard key={`${generation}:${props.mode}:${props.locationId}`} {...props} />;
}

function CatalogueBoard({ mode, locationId, locationName, canEdit }: CatalogueProps) {
  const money = useMoney();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "inactive">("all");
  const menu = mode === "menu";
  const title = menu ? "محصولات منو" : "الگوهای خدمت";
  const term = search.trim().toLocaleLowerCase("fa");
  const visible = rows?.filter((item) =>
    (status === "all" || item.isActive === (status === "active"))
    && [item.name, item.category, item.searchText].some((field) => field.toLocaleLowerCase("fa").includes(term)),
  ) ?? [];
  const active = rows?.filter((row) => row.isActive).length ?? 0;

  useEffect(() => {
    const controller = new AbortController();
    loadRows(mode, locationId, controller.signal).then(
      (next) => { if (!controller.signal.aborted) setRows(next); },
      () => { if (!controller.signal.aborted) setFailed(true); },
    );
    return () => controller.abort();
  }, [mode, locationId, attempt]);

  const total = rows?.length ?? 0;
  const tiles: CatalogueMetricTile[] = [
    { key: "all", label: menu ? "همهٔ آیتم‌ها" : "همهٔ الگوها", value: formatPersianNumber(total), hint: "در این شعبه", active: status === "all", onClick: () => setStatus("all") },
    { key: "active", label: "فعال", value: formatPersianNumber(active), hint: "مشاهدهٔ فعال‌ها", tone: "ok", active: status === "active", onClick: () => setStatus("active") },
    { key: "inactive", label: "غیرفعال", value: formatPersianNumber(total - active), hint: "مشاهدهٔ غیرفعال‌ها", active: status === "inactive", onClick: () => setStatus("inactive") },
    { key: "context", label: menu ? "دسته‌های دارای آیتم" : "مبلغ توافقی", hint: menu ? "در منوی شعبه" : "بدون مبلغ ثابت", value: formatPersianNumber(menu
      ? new Set(rows?.map((row) => row.category).filter((category) => category !== "بدون دسته")).size
      : rows?.filter((row) => row.priceRial === null).length ?? 0) },
  ];

  return (
    <div className="v18-surface-root">
      <div className={`v18-page-content ${catalogueStyles.page}`}>
        <CatalogueHeader
          title={title}
          description={menu
            ? "برای دسته‌بندی، افزودنی‌ها و تغییر قیمت به مدیریت منو بروید."
            : "خدمات، بسته‌ها و قراردادهای مستمر با مبلغ پیشنهادی یا توافقی."}
          scope={`شعبه: ${locationName}`}
          actions={
            <>
              {menu ? <Link href={ACCOUNTING_WORKSPACE_HREFS.menu} className={buttonVariants({ variant: "outline" })}>مدیریت منو</Link> : null}
              {canEdit ? <Link href={accountingProductsHref("new")} className={buttonVariants()}>{menu ? "افزودن آیتم" : "افزودن الگو"}</Link> : null}
            </>
          }
        />
        {failed ? (
          <CatalogueState tone="error" role="alert" title="دریافت فهرست ممکن نشد. اتصال و شعبهٔ فعال را بررسی کنید."
            action={<V18Button size="sm" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>تلاش دوباره</V18Button>} />
        ) : !rows ? (
          <>
            <CatalogueKpiStripSkeleton />
            <CataloguePanel title={title}><CatalogueSkeletonList /></CataloguePanel>
          </>
        ) : (
          <>
          <CatalogueKpiStrip ariaLabel={`شاخص‌های ${title}`} tiles={tiles} />
          <CataloguePanel title={title} titleId="non-stock-list" count={formatPersianNumber(visible.length)} toolbar={
            <>
              <SearchField value={search} onChange={setSearch} label={`جست‌وجو در ${title}`} placeholder={menu ? "نام، دسته یا کد آیتم" : "نام، نوع یا شرح الگو"} />
              <FilterChipRow label="فیلتر وضعیت">
                <FilterChip selected={status === "all"} onClick={() => setStatus("all")}>همه</FilterChip>
                <FilterChip selected={status === "active"} onClick={() => setStatus("active")}>فعال</FilterChip>
                <FilterChip selected={status === "inactive"} onClick={() => setStatus("inactive")}>غیرفعال</FilterChip>
              </FilterChipRow>
            </>
          }>
            {!rows.length ? (
              <CatalogueState title={menu ? "هنوز آیتمی در منو نیست." : "هنوز الگویی ثبت نشده است."} />
            ) : !visible.length ? (
              <CatalogueState title="نتیجه‌ای پیدا نشد." action={<V18Button size="sm" onClick={() => { setSearch(""); setStatus("all"); }}>پاک کردن فیلترها</V18Button>} />
            ) : (
              <DataTable caption={title}>
                <DataTableHead><Th>نام</Th><Th>{menu ? "دسته" : "نوع الگو"}</Th><Th numeric>{menu ? "قیمت فروش" : "مبلغ پیشنهادی"}</Th><Th>وضعیت</Th></DataTableHead>
                <DataTableBody>
                  {visible.map((row) => (
                    <DataTableRow key={row.id}>
                      <Td><Link className="font-medium underline underline-offset-4" href={accountingProductsHref(row.id)}>{row.name}</Link></Td>
                      <Td>{row.category}</Td>
                      <Td numeric>{row.priceRial === null ? "توافقی" : money.formatText(row.priceRial)}</Td>
                      <Td><StatusBadge tone={row.isActive ? "positive" : "neutral"} dot>{row.isActive ? "فعال" : "غیرفعال"}</StatusBadge></Td>
                    </DataTableRow>
                  ))}
                </DataTableBody>
              </DataTable>
            )}
          </CataloguePanel>
          </>
        )}
      </div>
    </div>
  );
}
