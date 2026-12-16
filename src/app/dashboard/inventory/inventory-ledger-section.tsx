"use client";

/**
 * «سند انبار» — the V20 cardex.
 *
 * Every stock movement already in the append-only ledger, newest first, with
 * its running balance from the database's own window function. The list is
 * read-only: a correction is a new document, count, waste or transfer, never an
 * edit here.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { RotateCwIcon } from "lucide-react";
import { V18Button } from "@/app/dashboard/v18/v18-ui";
import { formatQuantity, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { useMoney } from "@/components/money/money-context";
import {
  integerRialText,
  movementDirection,
  movementTypeLabel,
  STOCK_MOVEMENT_TYPE_LABELS,
  STOCK_MOVEMENT_TYPES,
  type StockMovementType,
} from "@/lib/stock-movements";
import { api, ErrorBox } from "../ui";
import { LoadingSkeleton, StatusBadge } from "../page-chrome";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import {
  InventoryChip,
  InventoryEmpty,
  InventoryPanel,
  InventorySearch,
  InventoryToolbar,
} from "./v20/inventory-v20-ui";

interface LedgerRow {
  id: string;
  occurred_at: string;
  type: string;
  quantity: string;
  unit_cost: string | null;
  value_rial: string | null;
  item_name: string;
  sku: string | null;
  unit: string;
  source_type: string | null;
  note: string | null;
  created_by_name: string | null;
  balance: string;
}

const TONE: Record<string, "active" | "positive" | "neutral" | "danger"> = {
  purchase: "positive",
  transfer_in: "positive",
  sale: "neutral",
  transfer_out: "neutral",
  waste: "danger",
  adjustment: "active",
};

export function InventoryLedgerSection({ locationId }: { locationId: string }) {
  const money = useMoney();
  const [rows, setRows] = useState<LedgerRow[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [type, setType] = useState<StockMovementType | "">("");

  const load = useCallback(() => {
    if (!locationId) {
      setRows([]);
      return;
    }
    setLoading(true);
    setError("");
    api<{ rows: LedgerRow[]; error?: string }>(
      `/api/inventory/stock-movements?locationId=${encodeURIComponent(locationId)}`,
    )
      .then(({ ok, data }) => {
        setLoading(false);
        if (ok) setRows(data.rows ?? []);
        else {
          setRows([]);
          setError("خواندن سند انبار ناموفق بود.");
        }
      })
      .catch(() => {
        setLoading(false);
        setRows([]);
        setError("ارتباط با سرور برقرار نشد.");
      });
  }, [locationId]);

  useEffect(load, [load]);

  const visible = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("fa");
    return (rows ?? []).filter((row) => {
      if (type && row.type !== type) return false;
      if (!term) return true;
      return [row.item_name, row.sku ?? "", row.note ?? ""]
        .some((value) => value.toLocaleLowerCase("fa").includes(term));
    });
  }, [rows, search, type]);

  /** Money column text; a fractional/legacy raw value never throws during render. */
  function unitCostText(value: string | null): string {
    const cost = integerRialText(value);
    return cost === null ? "—" : money.formatText(cost);
  }

  const inValue = visible
    .filter((row) => movementDirection(row.quantity) === "in")
    .reduce((sum, row) => sum + Number(row.value_rial ?? 0), 0);
  const outValue = visible
    .filter((row) => movementDirection(row.quantity) === "out")
    .reduce((sum, row) => sum + Number(row.value_rial ?? 0), 0);

  return (
    <InventoryPanel
      eyebrow="سند انبار"
      title="سند انبار (کاردکس)"
      description="هر گردش انبار با سند، مقدار ورود و خروج و ماندهٔ همان قلم ثبت می‌شود."
      actions={
        <V18Button size="sm" icon={RotateCwIcon} onClick={load} busy={loading} busyLabel="در حال به‌روزرسانی…">
          به‌روزرسانی
        </V18Button>
      }
      footer={
        rows ? (
          <>
            <span>
              {toPersianDigits(String(visible.length))} سطر · ورودی{" "}
              {money.formatText(String(Math.round(inValue)))} · خروجی{" "}
              {money.formatText(String(Math.round(outValue)))}
            </span>
            <span>۲۰۰ گردش آخر</span>
          </>
        ) : undefined
      }
      flush
    >
      <InventoryToolbar
        start={
          <>
            <InventorySearch
              value={search}
              onChange={setSearch}
              placeholder="جستجوی قلم، کد یا یادداشت…"
              label="جستجوی سند انبار"
            />
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="نوع گردش">
              <InventoryChip selected={type === ""} onClick={() => setType("")}>
                همه
              </InventoryChip>
              {STOCK_MOVEMENT_TYPES.map((movementType) => (
                <InventoryChip
                  key={movementType}
                  selected={type === movementType}
                  onClick={() => setType(movementType)}
                >
                  {STOCK_MOVEMENT_TYPE_LABELS[movementType]}
                </InventoryChip>
              ))}
            </div>
          </>
        }
      />

      {error ? (
        <div className="px-4 pt-3">
          <ErrorBox>{error}</ErrorBox>
        </div>
      ) : null}

      {rows === null ? (
        <div className="p-4">
          <LoadingSkeleton rows={6} label="در حال بارگذاری سند انبار" />
        </div>
      ) : visible.length === 0 ? (
        <InventoryEmpty title="گردشی با این فیلتر پیدا نشد">
          {rows.length === 0
            ? "با ثبت رسید یا حواله، سند انبار پر می‌شود."
            : "فیلترها یا جستجو را پاک کنید."}
        </InventoryEmpty>
      ) : (
        <>
          <DataTable
            caption="سند انبار (کاردکس)"
            className="hidden border-0 md:block"
            tableClassName="min-w-[820px]"
          >
            <DataTableHead>
              <Th>تاریخ</Th>
              <Th>قلم</Th>
              <Th>نوع</Th>
              <Th numeric>ورود</Th>
              <Th numeric>خروج</Th>
              <Th numeric>مانده</Th>
              <Th numeric>بهای واحد</Th>
            </DataTableHead>
            <DataTableBody>
              {visible.map((row) => {
                const direction = movementDirection(row.quantity);
                return (
                  <DataTableRow key={row.id}>
                    <Td nowrap className="tabular-nums">{formatJalali(row.occurred_at)}</Td>
                    <Td>
                      <span className="font-medium text-foreground">{row.item_name}</span>
                      <span className="cell-sub block text-xs text-muted-foreground">
                        {row.sku ? <span className="code-chip me-1">{row.sku}</span> : null}
                        {row.created_by_name ?? row.note ?? ""}
                      </span>
                    </Td>
                    <Td>
                      <StatusBadge tone={TONE[row.type] ?? "neutral"}>
                        {movementTypeLabel(row.type)}
                      </StatusBadge>
                    </Td>
                    <Td numeric>{direction === "in" ? `${formatQuantity(row.quantity)} ${row.unit}` : "—"}</Td>
                    <Td numeric>{direction === "out" ? `${formatQuantity(row.quantity)} ${row.unit}` : "—"}</Td>
                    <Td numeric>{formatQuantity(row.balance)}</Td>
                    <Td numeric>{unitCostText(row.unit_cost)}</Td>
                  </DataTableRow>
                );
              })}
            </DataTableBody>
          </DataTable>

          <div className="divide-y divide-border/80 md:hidden">
            {visible.map((row) => (
              <article key={row.id} className="space-y-2 p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-foreground">{row.item_name}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                      {formatJalali(row.occurred_at)}
                      {row.sku ? ` · ${row.sku}` : ""}
                    </p>
                  </div>
                  <StatusBadge tone={(TONE[row.type] as never) ?? "neutral"}>
                    {movementTypeLabel(row.type)}
                  </StatusBadge>
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <p className="text-muted-foreground">ورود / خروج</p>
                    <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {formatQuantity(row.quantity)} {row.unit}
                    </p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">مانده</p>
                    <p className="mt-0.5 font-semibold tabular-nums text-foreground">{formatQuantity(row.balance)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">بهای واحد</p>
                    <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                      {unitCostText(row.unit_cost)}
                    </p>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </InventoryPanel>
  );
}
