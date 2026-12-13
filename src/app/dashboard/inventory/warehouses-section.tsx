"use client";

/**
 * «لیست انبارها» — the V20 warehouse directory.
 *
 * Warehouses are the business's locations. The list owns the complete
 * experience: stock summaries, low-stock visibility, search, status filtering
 * and a direct way to open a warehouse's stock. «افزودن انبار» lives in the
 * panel header and opens the approved 500px left-edge drawer; there is no
 * create form loose under the fields.
 */
import { PlusIcon, RotateCwIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { useMoney } from "@/components/money/money-context";
import { api, ErrorBox, Field, inputClass } from "../ui";
import { LoadingSkeleton, StatusBadge } from "../page-chrome";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "../data-table";
import {
  InventoryChip,
  InventoryEmpty,
  InventoryPanel,
  InventorySearch,
  InventoryToolbar,
} from "./v20/inventory-v20-ui";

export interface WarehouseSupplier {
  id: string;
  name: string;
}

export interface Warehouse {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  item_count: string;
  stock_value_rial: string;
  low_stock_count: string;
  last_movement_at: string | null;
  suppliers: WarehouseSupplier[];
}

interface WarehousesResponse {
  warehouses: Warehouse[];
}

type WarehouseStatusFilter = "all" | "active" | "inactive";

const WAREHOUSE_ERRORS: Record<string, string> = {
  missing_fields: "نام انبار را وارد کنید.",
  branch_name_taken: "انباری با این نام وجود دارد.",
  location_name_taken: "انباری با این نام وجود دارد.",
  name_too_long: "نام انبار بیش از حد طولانی است.",
  address_too_long: "آدرس بیش از حد طولانی است.",
  phone_too_long: "شمارهٔ تلفن بیش از حد طولانی است.",
  branch_limit_exceeded: "به سقف تعداد انبار/شعبه در پلن فعلی رسیده‌اید.",
};

export function warehouseErrorMessage(code: string | undefined): string {
  if (!code) return "";
  return WAREHOUSE_ERRORS[code] ??
    (code === "unauthorized"
      ? "وارد نشده‌اید."
      : code === "forbidden"
        ? "دسترسی مجاز نیست."
        : code === "bad_request"
          ? "درخواست نامعتبر بود."
          : `خطای غیرمنتظره (${code}). دوباره تلاش کنید.`);
}

const FILTERS: Array<{ key: WarehouseStatusFilter; label: string }> = [
  { key: "all", label: "همه" },
  { key: "active", label: "فعال" },
  { key: "inactive", label: "غیرفعال" },
];

function warehouseMatches(warehouse: Warehouse, search: string, status: WarehouseStatusFilter): boolean {
  if (status !== "all" && (status === "active") !== warehouse.is_active) return false;
  const term = search.trim().toLocaleLowerCase("fa");
  if (!term) return true;
  return [warehouse.name, warehouse.address, warehouse.phone]
    .filter(Boolean)
    .some((value) => value!.toLocaleLowerCase("fa").includes(term));
}

function WarehouseStatus({ warehouse }: { warehouse: Warehouse }) {
  return warehouse.is_active ? <StatusBadge tone="positive">فعال</StatusBadge> : <StatusBadge tone="neutral">غیرفعال</StatusBadge>;
}

function WarehouseDetails({ warehouse }: { warehouse: Warehouse }) {
  return (
    <p className="mt-1 min-w-0 truncate text-xs text-muted-foreground">
      {[warehouse.address, warehouse.phone].filter(Boolean).join(" · ") || "بدون آدرس یا تلفن"}
    </p>
  );
}

function WarehouseStats({ warehouse }: { warehouse: Warehouse }) {
  const money = useMoney();
  return (
    <div className="grid grid-cols-3 gap-2 text-xs">
      <div className="min-w-0 rounded-lg bg-muted/60 px-2 py-2">
        <p className="text-muted-foreground">اقلام</p>
        <p className="mt-1 truncate font-semibold tabular-nums text-foreground">{toPersianDigits(warehouse.item_count)}</p>
      </div>
      <div className="min-w-0 rounded-lg bg-muted/60 px-2 py-2">
        <p className="text-muted-foreground">ارزش موجودی</p>
        <p className="mt-1 truncate font-semibold tabular-nums text-foreground">{money.format(Number(warehouse.stock_value_rial))}</p>
      </div>
      <div className="min-w-0 rounded-lg bg-muted/60 px-2 py-2">
        <p className="text-muted-foreground">کمبود</p>
        <p className="mt-1 truncate font-semibold tabular-nums text-foreground">
          {Number(warehouse.low_stock_count) > 0 ? `${toPersianDigits(warehouse.low_stock_count)} قلم` : "—"}
        </p>
      </div>
    </div>
  );
}

export function WarehousesSection({
  onOpenStock,
  onChanged,
  canAdjust = true,
}: {
  onOpenStock: (locationId: string) => void;
  /** Lets the workspace shell refresh the header's warehouse scope and KPI strip. */
  onChanged?: () => void | Promise<void>;
  canAdjust?: boolean;
}) {
  const money = useMoney();
  const [warehouses, setWarehouses] = useState<Warehouse[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<WarehouseStatusFilter>("all");
  const [createOpen, setCreateOpen] = useState(false);

  const load = useCallback(async (notify = false) => {
    setLoading(true);
    setError("");
    try {
      const result = await api<WarehousesResponse>("/api/inventory/warehouses");
      if (!result.ok) {
        setError(warehouseErrorMessage((result.data as { error?: string }).error) || "خواندن فهرست انبارها انجام نشد.");
        return;
      }
      setWarehouses(result.data.warehouses);
      if (notify) await onChanged?.();
    } catch {
      setError("ارتباط با سرور برقرار نشد. دوباره تلاش کنید.");
    } finally {
      setLoading(false);
    }
  }, [onChanged]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleWarehouses = useMemo(
    () => (warehouses ?? []).filter((warehouse) => warehouseMatches(warehouse, search, status)),
    [warehouses, search, status],
  );

  return (
    <InventoryPanel
      eyebrow="انبارها"
      title="لیست انبارها"
      description="همهٔ انبارهای کسب‌وکار با موجودی، کمبود و وضعیت فعال در یک نگاه."
      actions={
        <>
          <V18Button size="sm" icon={RotateCwIcon} onClick={() => void load(true)} busy={loading} busyLabel="در حال به‌روزرسانی…">
            به‌روزرسانی
          </V18Button>
          <V18Button
            size="sm"
            variant="primary"
            icon={PlusIcon}
            onClick={() => setCreateOpen(true)}
            disabled={!canAdjust}
          >
            افزودن انبار
          </V18Button>
        </>
      }
      flush
    >
      {warehouses === null && loading ? (
        <div className="p-4">
          <LoadingSkeleton rows={4} label="در حال بارگذاری انبارها" />
        </div>
      ) : warehouses === null ? (
        <div className="p-4">
          <ErrorBox>{error || "خواندن فهرست انبارها انجام نشد."}</ErrorBox>
          <div className="mt-2">
            <V18Button size="sm" onClick={() => void load(true)}>
              تلاش دوباره
            </V18Button>
          </div>
        </div>
      ) : (
        <>
          <InventoryToolbar
            start={
              <>
                <InventorySearch
                  value={search}
                  onChange={setSearch}
                  placeholder="جستجوی نام، آدرس یا تلفن…"
                  label="جستجو در انبارها"
                />
                <div className="flex flex-wrap gap-1.5" role="group" aria-label="فیلتر وضعیت انبار">
                  {FILTERS.map((filter) => (
                    <InventoryChip
                      key={filter.key}
                      selected={status === filter.key}
                      onClick={() => setStatus(filter.key)}
                    >
                      {filter.label}
                    </InventoryChip>
                  ))}
                </div>
              </>
            }
            end={<span>{toPersianDigits(String(visibleWarehouses.length))} انبار</span>}
          />
          {error ? (
            <div className="px-4 pt-3">
              <ErrorBox>{error}</ErrorBox>
            </div>
          ) : null}
          {warehouses.length === 0 ? (
            <InventoryEmpty title="هنوز انباری ثبت نشده است">
              اولین انبار را بسازید تا موجودی و اسناد به آن تعلق بگیرد.
            </InventoryEmpty>
          ) : visibleWarehouses.length === 0 ? (
            <InventoryEmpty
              title="انباری با این جستجو یا فیلتر پیدا نشد"
              action={
                <V18Button
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setStatus("all");
                  }}
                >
                  حذف فیلترها
                </V18Button>
              }
            >
              فیلترها یا جستجو را پاک کنید.
            </InventoryEmpty>
          ) : (
            <>
              <DataTable
                caption="فهرست انبارها با موجودی و وضعیت"
                className="hidden border-0 md:block"
                tableClassName="min-w-[720px]"
              >
                  <DataTableHead>
                    <Th className="sm:px-5">انبار</Th>
                    <Th numeric>اقلام</Th>
                    <Th numeric>ارزش موجودی</Th>
                    <Th>کمبود</Th>
                    <Th>آخرین تغییر</Th>
                    <Th>وضعیت</Th>
                  </DataTableHead>
                  <DataTableBody>
                    {visibleWarehouses.map((warehouse) => (
                      <DataTableRow key={warehouse.id}>
                        <Td className="sm:px-5">
                          <button
                            type="button"
                            onClick={() => onOpenStock(warehouse.id)}
                            className="max-w-full text-start font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring focus-visible:ring-amber-400/40"
                            title="مشاهده موجودی این انبار"
                          >
                            {warehouse.name}
                          </button>
                          <WarehouseDetails warehouse={warehouse} />
                        </Td>
                        <Td numeric>{toPersianDigits(warehouse.item_count)}</Td>
                        <Td numeric>{money.format(Number(warehouse.stock_value_rial))}</Td>
                        <Td>
                          {Number(warehouse.low_stock_count) > 0 ? (
                            <StatusBadge tone="danger">{toPersianDigits(warehouse.low_stock_count)} قلم</StatusBadge>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                        </Td>
                        <Td muted className="text-xs tabular-nums">
                          {warehouse.last_movement_at ? formatJalali(warehouse.last_movement_at) : "—"}
                        </Td>
                        <Td>
                          <WarehouseStatus warehouse={warehouse} />
                        </Td>
                      </DataTableRow>
                    ))}
                  </DataTableBody>
              </DataTable>
              <div className="divide-y divide-border/80 md:hidden">
                {visibleWarehouses.map((warehouse) => (
                  <article key={warehouse.id} className="space-y-3 p-4">
                    <div className="flex min-w-0 items-start justify-between gap-3">
                      <div className="min-w-0">
                        <button type="button" onClick={() => onOpenStock(warehouse.id)} className="max-w-full truncate text-start font-semibold text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring focus-visible:ring-amber-400/40">
                          {warehouse.name}
                        </button>
                        <WarehouseDetails warehouse={warehouse} />
                      </div>
                      <WarehouseStatus warehouse={warehouse} />
                    </div>
                    <WarehouseStats warehouse={warehouse} />
                    <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span>{warehouse.last_movement_at ? `آخرین تغییر: ${formatJalali(warehouse.last_movement_at)}` : "هنوز تغییری ثبت نشده است"}</span>
                      <button type="button" onClick={() => onOpenStock(warehouse.id)} className="min-h-10 shrink-0 rounded-lg px-3 font-semibold text-amber-800 underline-offset-4 hover:bg-amber-50 hover:underline dark:text-amber-300 dark:hover:bg-amber-500/10">
                        مشاهده موجودی
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            </>
          )}
        </>
      )}

      <AddWarehouseDrawer
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async () => {
          setCreateOpen(false);
          await load(true);
        }}
      />
    </InventoryPanel>
  );
}

function AddWarehouseDrawer({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void | Promise<void>;
}) {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setName("");
    setAddress("");
    setPhone("");
    setError("");
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/inventory/warehouses", {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), address: address.trim() || undefined, phone: phone.trim() || undefined }),
      });
      if (!result.ok) {
        setError(warehouseErrorMessage((result.data as { error?: string }).error));
        return;
      }
      await onCreated();
    } catch {
      setError("ارتباط با سرور برقرار نشد. دوباره تلاش کنید.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title="افزودن انبار"
      eyebrow="انبارها"
      description="هر انبار یک شعبهٔ مستقل است؛ نام باید یکتا باشد."
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>انصراف</V18Button>
          <V18Button
            type="submit"
            form="warehouse-create-form"
            variant="primary"
            busy={busy}
            busyLabel="در حال ثبت…"
          >
            ثبت انبار
          </V18Button>
        </div>
      }
    >
      <form id="warehouse-create-form" onSubmit={submit} className="space-y-3">
        <ErrorBox>{error}</ErrorBox>
        <Field label="نام انبار">
          <input className={inputClass} value={name} onChange={(event) => setName(event.target.value)} placeholder="مثلاً: انبار مرکزی" maxLength={80} autoComplete="organization" required />
        </Field>
        <Field label="آدرس (اطلاعاتی)">
          <input className={inputClass} value={address} onChange={(event) => setAddress(event.target.value)} placeholder="نشانی انبار" maxLength={500} autoComplete="street-address" />
        </Field>
        <Field label="تلفن (اطلاعاتی)">
          <input className={inputClass} dir="ltr" inputMode="tel" value={phone} onChange={(event) => setPhone(toLatinDigits(event.target.value))} placeholder="۰۲۱…" maxLength={32} autoComplete="tel" />
        </Field>
        <p className="text-[11px] leading-6 text-muted-foreground">
          نام تکراری پذیرفته نیست و انبار غیرفعال در فرم‌های سند نمایش داده نمی‌شود.
        </p>
        {/* Keeps the browser's implicit submit available to assistive tech. */}
        <button type="submit" className="sr-only">
          ثبت انبار
        </button>
      </form>
    </V18SlideOver>
  );
}
