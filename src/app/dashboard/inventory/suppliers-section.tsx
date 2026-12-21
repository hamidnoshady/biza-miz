"use client";

/**
 * Inventory → «تأمین‌کنندگان» — the V20 branch supplier list.
 *
 * A supplier's identity is one row in the shared `parties` directory; this
 * screen only manages *this branch's alias* (`suppliers`, keyed on
 * `location_id`) — whether the branch buys from that party, the branch's own
 * note, and the active flag. The directory itself is the only creation/edit
 * path for the person, so «دفتر اشخاص» is the door to it rather than a second
 * party form.
 */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { PlusIcon, TruckIcon } from "lucide-react";
import { V18Button, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { partyDirectoryHref } from "@/lib/party-directory";
import { SEARCH_DEBOUNCE_MS } from "../parties/parties-section";
import { toPersianDigits } from "@/lib/digits";
import { api, ErrorBox, Field } from "../ui";
import { LoadingSkeleton, StatusBadge } from "../page-chrome";
import type { Runner, Supplier } from "./inventory-manager";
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
  InventoryMetaGrid,
  InventoryPanel,
  InventorySearch,
  InventoryToolbar,
} from "./v20/inventory-v20-ui";

interface PartyOption {
  id: string;
  name: string;
  phone?: string | null;
  accountingCode?: string | null;
}

export function SuppliersSection({
  suppliers,
  busy,
  run,
  locationName,
  canAdjust = true,
}: {
  suppliers: Supplier[];
  busy: boolean;
  run: Runner;
  /** The active branch — the list is that branch's aliases. */
  locationName?: string | null;
  canAdjust?: boolean;
}) {
  const [search, setSearch] = useState("");
  // Keep only the id: the row is derived from the latest reloaded list, so the
  // drawer never keeps showing a stale is_active after a toggle or delete.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = useMemo(
    () => suppliers.find((supplier) => supplier.id === selectedId) ?? null,
    [suppliers, selectedId],
  );
  const [adding, setAdding] = useState(false);
  const visible = useMemo(() => {
    const term = search.trim().toLocaleLowerCase("fa");
    if (!term) return suppliers;
    return suppliers.filter((supplier) =>
      [supplier.displayName ?? supplier.name, supplier.displayPhone ?? supplier.phone]
        .filter(Boolean)
        .some((value) => value!.toLocaleLowerCase("fa").includes(term)),
    );
  }, [suppliers, search]);

  return (
    <>
      <InventoryPanel
        eyebrow="اقلام و عملیات"
        title="تأمین‌کنندگان"
        description="نمای فیلترشدهٔ دفتر اشخاص با نقش تأمین‌کننده؛ شخص، کد حسابداری و سابقهٔ خرید یکی است."
        actions={
          <>
            <Link
              href={partyDirectoryHref("suppliers")}
              className="v18-btn is-sm inline-flex items-center gap-1.5"
            >
              <TruckIcon size={15} aria-hidden="true" />
              دفتر اشخاص
            </Link>
            <V18Button
              size="sm"
              variant="primary"
              icon={PlusIcon}
              onClick={() => setAdding(true)}
              disabled={!canAdjust}
            >
              افزودن تأمین‌کننده
            </V18Button>
          </>
        }
        flush
      >
        <InventoryToolbar
          start={
            <InventorySearch
              value={search}
              onChange={setSearch}
              placeholder="جستجوی نام یا تلفن تأمین‌کننده…"
              label="جستجوی تأمین‌کنندگان"
            />
          }
          end={<span>{toPersianDigits(String(visible.length))} تأمین‌کننده</span>}
        />

        {suppliers.length === 0 ? (
          <InventoryEmpty title="این شعبه هنوز تأمین‌کننده‌ای ندارد">
            با «افزودن تأمین‌کننده» یک شخص از دفتر اشخاص را به این شعبه پیوند دهید.
          </InventoryEmpty>
        ) : visible.length === 0 ? (
          <InventoryEmpty title="تأمین‌کننده‌ای با این جستجو پیدا نشد">
            عبارت دیگری بنویسید.
          </InventoryEmpty>
        ) : (
          <>
            <DataTable
              caption="تأمین‌کنندگان این شعبه"
              className="hidden border-0 md:block"
              tableClassName="min-w-[680px]"
            >
              <DataTableHead>
                <Th>نام</Th>
                <Th>تلفن</Th>
                <Th>انبار پیش‌فرض</Th>
                <Th>پروندهٔ شخص</Th>
                <Th>وضعیت</Th>
              </DataTableHead>
              <DataTableBody>
                {visible.map((supplier) => (
                  <DataTableRow key={supplier.id} onClick={() => setSelectedId(supplier.id)}>
                    <Td>
                      <span className="cell-title font-medium text-foreground">
                        {supplier.displayName ?? supplier.name}
                      </span>
                      <span className="cell-sub block text-xs text-muted-foreground">
                        {supplier.partyId ? "در دفتر اشخاص" : "بدون پروندهٔ مشترک"}
                      </span>
                    </Td>
                    <Td className="tabular-nums">
                      {toPersianDigits((supplier.displayPhone ?? supplier.phone) || "—")}
                    </Td>
                    <Td>{locationName ?? "شعبهٔ فعال"}</Td>
                    <Td>{supplier.partyId ? "دارد" : "—"}</Td>
                    <Td>
                      {supplier.is_active ? (
                        <StatusBadge tone="positive">فعال</StatusBadge>
                      ) : (
                        <StatusBadge tone="neutral">غیرفعال</StatusBadge>
                      )}
                    </Td>
                  </DataTableRow>
                ))}
              </DataTableBody>
            </DataTable>

            <div className="divide-y divide-border/80 md:hidden">
              {visible.map((supplier) => (
                <button
                  key={supplier.id}
                  type="button"
                  onClick={() => setSelectedId(supplier.id)}
                  className="block w-full space-y-1 p-4 text-start"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-foreground">
                        {supplier.displayName ?? supplier.name}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                        {toPersianDigits((supplier.displayPhone ?? supplier.phone) || "—")}
                      </p>
                    </div>
                    {supplier.is_active ? (
                      <StatusBadge tone="positive">فعال</StatusBadge>
                    ) : (
                      <StatusBadge tone="neutral">غیرفعال</StatusBadge>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
      </InventoryPanel>

      <SupplierDrawer
        open={adding || selected !== null}
        adding={adding}
        supplier={selected}
        suppliers={suppliers}
        busy={busy}
        run={run}
        canAdjust={canAdjust}
        locationName={locationName}
        onClose={() => {
          setAdding(false);
          setSelectedId(null);
        }}
      />
    </>
  );
}

function SupplierDrawer({
  open,
  adding,
  supplier,
  suppliers,
  busy,
  run,
  canAdjust,
  locationName,
  onClose,
}: {
  open: boolean;
  adding: boolean;
  supplier: Supplier | null;
  suppliers: Supplier[];
  busy: boolean;
  run: Runner;
  canAdjust: boolean;
  locationName?: string | null;
  onClose: () => void;
}) {
  const [linkQuery, setLinkQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [parties, setParties] = useState<PartyOption[] | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setNotes(supplier?.notes ?? "");
    setLinkQuery("");
    setAppliedQuery("");
    setError("");
  }, [open, supplier]);

  useEffect(() => {
    if (!open || !adding) return;
    const timer = window.setTimeout(() => setAppliedQuery(linkQuery), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [linkQuery, open, adding]);

  useEffect(() => {
    if (!open || !adding) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ roles: "Supplier", page: "1", pageSize: "100" });
    if (appliedQuery.trim()) params.set("q", appliedQuery.trim());
    void api<{ parties: PartyOption[] }>(`/api/parties?${params}`, {
      signal: controller.signal,
    }).then(({ ok, aborted, data }) => {
      if (aborted) return;
      setParties(ok ? (data.parties ?? []) : []);
    });
    return () => controller.abort();
  }, [appliedQuery, open, adding]);

  const linked = useMemo(
    () => new Set(suppliers.map((s) => s.partyId).filter(Boolean)),
    [suppliers],
  );
  const name = supplier ? supplier.displayName ?? supplier.name : "";
  const phone = supplier ? supplier.displayPhone ?? supplier.phone : null;
  const active = supplier ? supplier.is_active : false;

  async function saveNotes() {
    if (!supplier) return;
    const ok = await run(
      () =>
        api(`/api/inventory/suppliers/${supplier.id}`, {
          method: "PATCH",
          body: JSON.stringify({ notes: notes.trim() || null }),
        }),
      setError,
    );
    if (ok) onClose();
  }

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      title={adding ? "افزودن تأمین‌کننده" : name || "تأمین‌کننده"}
      eyebrow={adding ? "شعبه" : "تأمین‌کننده"}
      description={
        adding
          ? "تأمین‌کننده یک شخص در دفتر اشخاص است؛ اینجا فقط به شعبهٔ فعال پیوند می‌خورد."
          : `انبار پیش‌فرض: ${locationName ?? "شعبهٔ فعال"}`
      }
      width="sm"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <V18Button onClick={onClose}>بستن</V18Button>
          {!adding && supplier ? (
            <div className="flex flex-wrap items-center gap-2">
              <V18Button
                variant="primary"
                onClick={saveNotes}
                busy={busy}
                busyLabel="در حال ذخیره…"
                disabled={!canAdjust}
              >
                ذخیره یادداشت
              </V18Button>
            </div>
          ) : null}
        </div>
      }
    >
      {adding ? (
        <div className="space-y-3">
          <ErrorBox>{error}</ErrorBox>
          <Field label="جستجو در تأمین‌کنندگان دفتر اشخاص">
            <input
              className="v18-input"
              value={linkQuery}
              onChange={(event) => setLinkQuery(event.target.value)}
              placeholder="نام یا تلفن…"
            />
          </Field>
          {parties === null ? (
            <LoadingSkeleton rows={3} compact label="در حال بارگذاری تأمین‌کنندگان" />
          ) : null}
          {parties && parties.length > 0 ? (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {parties
                .filter((party) => !linked.has(party.id))
                .map((party) => (
                  <li key={party.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="min-w-0 truncate">
                      {party.name}
                      {party.phone ? (
                        <span className="text-xs text-muted-foreground">
                          {" "}
                          ({toPersianDigits(party.phone)})
                        </span>
                      ) : null}
                    </span>
                    <V18Button
                      size="sm"
                      disabled={busy}
                      onClick={async () => {
                        const ok = await run(
                          () =>
                            api("/api/inventory/suppliers", {
                              method: "POST",
                              body: JSON.stringify({ partyId: party.id }),
                            }),
                          setError,
                        );
                        if (ok) onClose();
                      }}
                    >
                      افزودن به این شعبه
                    </V18Button>
                  </li>
                ))}
            </ul>
          ) : null}
          {parties && parties.every((party) => linked.has(party.id)) ? (
            <p className="text-xs text-muted-foreground">
              هر تأمین‌کننده‌ای که در پروندهٔ مشترک هست، به این شعبه هم پیوند خورده است.
            </p>
          ) : null}
          {parties && parties.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              تأمین‌کننده‌ای در اشخاص پیدا نشد؛ با «دفتر اشخاص» یکی بسازید.
            </p>
          ) : null}
        </div>
      ) : supplier ? (
        <div className="space-y-4">
          <ErrorBox>{error}</ErrorBox>
          <InventoryMetaGrid
            items={[
              { label: "نام", value: name },
              { label: "تلفن", value: phone ? toPersianDigits(phone) : "—" },
              { label: "انبار پیش‌فرض", value: locationName ?? "شعبهٔ فعال" },
              { label: "پروندهٔ شخص", value: supplier.partyId ? "در دفتر اشخاص" : "بدون پروندهٔ مشترک" },
              { label: "وضعیت", value: active ? "فعال" : "غیرفعال" },
            ]}
          />
          <Field label="یادداشت این شعبه" hint="نام، تلفن و کد حسابداری در دفتر اشخاص نگه‌داری می‌شود.">
            <input
              className="v18-input"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              disabled={!canAdjust}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <V18Button
              size="sm"
              disabled={busy || !canAdjust}
              onClick={async () => {
                setError("");
                await run(
                  () =>
                    api(`/api/inventory/suppliers/${supplier.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({ isActive: !supplier.is_active }),
                    }),
                  setError,
                );
              }}
            >
              {supplier.is_active ? "غیرفعال کردن" : "فعال کردن"}
            </V18Button>
            <V18Button
              size="sm"
              variant="danger"
              disabled={busy || !canAdjust}
              onClick={async () => {
                if (!window.confirm(`«${name}» از این شعبه حذف شود؟ (پروندهٔ شخص در اشخاص دست‌نخورده می‌ماند.)`)) return;
                setError("");
                const ok = await run(
                  () => api(`/api/inventory/suppliers/${supplier.id}`, { method: "DELETE" }),
                  setError,
                );
                if (ok) onClose();
              }}
            >
              حذف از این شعبه
            </V18Button>
          </div>
        </div>
      ) : null}
    </V18SlideOver>
  );
}
