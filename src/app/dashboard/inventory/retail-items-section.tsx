"use client";

/**
 * «اقلام انبار» for the retail stock model — the read-only catalogue board the
 * V20 retail workspace lists between documents and counts. Products are
 * created and edited in the Products app; this screen answers "what is in this
 * warehouse and at what cost/price", which is the inventory question.
 */
import { useState } from "react";
import { useRetailPage } from "./use-retail-page";
import { RETAIL_INVENTORY_PAGE_SIZE, RETAIL_INVENTORY_SEARCH_LIMIT, RETAIL_TRACKING_LABELS, type RetailInventoryPage } from "@/lib/retail-inventory-page";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import Link from "next/link";
import { PackagePlusIcon } from "lucide-react";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { useMoney } from "@/components/money/money-context";
import { ErrorBox } from "../ui";
import { LoadingSkeleton } from "../page-chrome";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import {
  InventoryEmpty,
  InventoryPanel,
  InventorySearch,
  InventoryToolbar,
} from "./v20/inventory-v20-ui";

interface RetailItem {
  id: string;
  name: string;
  sku: string | null;
  tracking: string;
  quantity: string;
  /** The API's camelCase contract for `/api/stock/items` — not snake_case. */
  unitCost: number | null;
  unitPrice: number | null;
}

export const RETAIL_ITEMS_PAGE_SIZE = RETAIL_INVENTORY_PAGE_SIZE;

type CataloguePage = { items: RetailItem[]; pagination: RetailInventoryPage };

export function RetailItemsSection({ locationId }: { locationId: string }) {
  const money = useMoney();
  const [query, setQuery] = useState("");
  const { data, error, loading, currentPage, pageCount, totalCount, choosePage } = useRetailPage<CataloguePage>(
    "/api/stock/items",
    new URLSearchParams({ forCounts: "false", locationId, search: query.trim() }),
    "خواندن اقلام انبار ناموفق بود.",
  );
  const items = data?.items ?? [];

  return (
    <InventoryPanel
      eyebrow="اقلام"
      title="کالاها"
      description="کالاهای فروش این انبار با موجودی، بهای تمام‌شده و قیمت فروش. ساخت و ویرایش کالا در «محصولات» است."
      actions={
        <Link href="/accounting/products" className="v18-btn is-sm inline-flex items-center gap-1.5">
          <PackagePlusIcon size={15} aria-hidden="true" />
          محصولات
        </Link>
      }
      flush
    >
      <InventoryToolbar
        start={
          <InventorySearch
            value={query}
            onChange={(value) => setQuery(value.slice(0, RETAIL_INVENTORY_SEARCH_LIMIT))}
            placeholder="جستجوی نام یا کد کالا…"
            label="جستجوی کالاهای انبار"
          />
        }
        end={<span>{toPersianDigits(String(totalCount))} کالا</span>}
      />
      <div className="px-4 pt-3">
        <ErrorBox>{error}</ErrorBox>
      </div>
      {loading ? (
        <div className="p-4">
          <LoadingSkeleton rows={5} label="در حال بارگذاری کالاها" />
        </div>
      ) : error ? null : items.length === 0 ? (
        <InventoryEmpty title="کالایی در این انبار پیدا نشد">
          کالاها از برنامهٔ «محصولات» ساخته می‌شوند.
        </InventoryEmpty>
      ) : (
        <DataTable caption="کالاهای این انبار" tableClassName="min-w-[680px]">
          <DataTableHead>
            <Th>کالا</Th>
            <Th>ردیابی</Th>
            <Th numeric>موجودی</Th>
            <Th numeric>بهای تمام‌شده</Th>
            <Th numeric>قیمت فروش</Th>
          </DataTableHead>
          <DataTableBody>
            {items.map((item) => (
              <DataTableRow key={item.id}>
                <Td>
                  <span className="font-medium text-foreground">{item.name}</span>
                  {item.sku ? (
                    <span className="ms-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{item.sku}</span>
                  ) : null}
                </Td>
                <Td>{RETAIL_TRACKING_LABELS[item.tracking] ?? item.tracking}</Td>
                <Td numeric>{formatQuantity(item.quantity)}</Td>
                <Td numeric>{item.unitCost === null ? "—" : money.format(item.unitCost)}</Td>
                <Td numeric>{item.unitPrice === null ? "—" : money.format(item.unitPrice)}</Td>
              </DataTableRow>
            ))}
          </DataTableBody>
        </DataTable>
      )}
      {pageCount > 1 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/80 px-4 py-3 text-xs">
          <V18Button
            type="button"
            size="sm"
            disabled={currentPage <= 1}
            onClick={() => choosePage(currentPage - 1)}
          >
            صفحهٔ قبل
          </V18Button>
          <span className="tabular-nums text-muted-foreground">
            صفحهٔ {toPersianDigits(String(currentPage))} از {toPersianDigits(String(pageCount))} · نمایش{" "}
            {toPersianDigits(String((currentPage - 1) * RETAIL_ITEMS_PAGE_SIZE + 1))} تا{" "}
            {toPersianDigits(String(Math.min(currentPage * RETAIL_ITEMS_PAGE_SIZE, totalCount)))} از{" "}
            {toPersianDigits(String(totalCount))} کالا
          </span>
          <V18Button
            type="button"
            size="sm"
            disabled={currentPage >= pageCount}
            onClick={() => choosePage(currentPage + 1)}
          >
            صفحهٔ بعد
          </V18Button>
        </div>
      ) : null}
    </InventoryPanel>
  );
}
