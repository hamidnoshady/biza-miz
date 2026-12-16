"use client";

/**
 * «اقلام انبار» for the retail stock model — the read-only catalogue board the
 * V20 retail workspace lists between documents and counts. Products are
 * created and edited in the Products app; this screen answers "what is in this
 * warehouse and at what cost/price", which is the inventory question.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PackagePlusIcon } from "lucide-react";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { useMoney } from "@/components/money/money-context";
import { api, ErrorBox } from "../ui";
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

const TRACKING_LABELS: Record<string, string> = {
  none: "عادی",
  batch: "بچ‌محور",
  serial: "سریالی",
  weight: "وزنی",
};

export function RetailItemsSection({ locationId }: { locationId: string }) {
  const money = useMoney();
  const [items, setItems] = useState<RetailItem[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  const load = useCallback(() => {
    if (!locationId) {
      setItems([]);
      return;
    }
    setError("");
    setItems(null);
    api<{ items: RetailItem[]; error?: string }>(
      `/api/stock/items?forCounts=false&locationId=${encodeURIComponent(locationId)}`,
    )
      .then(({ ok, data }) => {
        if (ok) setItems(data.items ?? []);
        else {
          setItems([]);
          setError("خواندن اقلام انبار ناموفق بود.");
        }
      })
      .catch(() => {
        setItems([]);
        setError("ارتباط با سرور برقرار نشد.");
      });
  }, [locationId]);

  useEffect(load, [load]);

  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase("fa");
    if (!term) return items ?? [];
    return (items ?? []).filter((item) =>
      [item.name, item.sku ?? ""].some((value) =>
        value.toLocaleLowerCase("fa").includes(term),
      ),
    );
  }, [items, query]);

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
            onChange={setQuery}
            placeholder="جستجوی نام یا کد کالا…"
            label="جستجوی کالاهای انبار"
          />
        }
        end={<span>{toPersianDigits(String(visible.length))} کالا</span>}
      />
      <div className="px-4 pt-3">
        <ErrorBox>{error}</ErrorBox>
      </div>
      {items === null ? (
        <div className="p-4">
          <LoadingSkeleton rows={5} label="در حال بارگذاری کالاها" />
        </div>
      ) : visible.length === 0 ? (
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
            {visible.map((item) => (
              <DataTableRow key={item.id}>
                <Td>
                  <span className="font-medium text-foreground">{item.name}</span>
                  {item.sku ? (
                    <span className="ms-2 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{item.sku}</span>
                  ) : null}
                </Td>
                <Td>{TRACKING_LABELS[item.tracking] ?? item.tracking}</Td>
                <Td numeric>{formatQuantity(item.quantity)}</Td>
                <Td numeric>{item.unitCost === null ? "—" : money.format(item.unitCost)}</Td>
                <Td numeric>{item.unitPrice === null ? "—" : money.format(item.unitPrice)}</Td>
              </DataTableRow>
            ))}
          </DataTableBody>
        </DataTable>
      )}
    </InventoryPanel>
  );
}
