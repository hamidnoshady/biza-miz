"use client";

/**
 * «مشخصات محصولات» — read-only V20 swatch-ledger view for specialist trades
 * (`jewelry`, `watch`, `automotive`). Reads each trade's native API without
 * touching variant-workspace attribute definitions or mutation endpoints, and
 * inspects full item specifications in the shared left-edge RTL `CatalogueDrawer`.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { EyeIcon, SlidersHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatPersianNumericText, formatQuantity, toPersianDigits } from "@/lib/digits";
import { normalizeListSearch } from "@/lib/product-list";
import {
  VEHICLE_BODY_TYPE_LABELS,
  VEHICLE_CONDITION_LABELS,
  VEHICLE_DRIVETRAIN_LABELS,
  VEHICLE_FUEL_TYPE_LABELS,
  VEHICLE_STATE_LABELS,
  VEHICLE_TRANSMISSION_LABELS,
  type VehicleBodyType,
  type VehicleCondition,
  type VehicleDrivetrain,
  type VehicleFuelType,
  type VehicleState,
  type VehicleTransmission,
} from "@/lib/automotive";
import type { WatchItemAttributes } from "@/lib/watch-attributes-service";
import {
  PURITY_LABELS,
  WEIGHT_ITEM_STATUS_LABELS,
  type ItemStone,
  type WeightItem,
} from "../jewelry/jewelry-manager";
import { CatalogueDrawer } from "../catalogue/catalogue-ui";
import { cardClass, EmptyState, SectionCardSkeleton } from "../page-chrome";
import { useResourceIdentityGeneration } from "../resource-identity";
import { api, inputClass } from "../ui";

type Industry = "jewelry" | "watch" | "automotive";
type StatusFilter = "all" | "active" | "inactive";
type Model = {
  id: string;
  name: string;
  sku: string | null;
  isActive: boolean;
  attributes: WatchItemAttributes | null;
};
type Vehicle = {
  serialId: string;
  displayName: string;
  stockNumber: string;
  locationId: string;
  condition?: VehicleCondition;
  state?: VehicleState;
  mileageKm?: number | null;
  trim?: string | null;
  plateNumber?: string | null;
};
type Listing =
  | { kind: "watch"; items: Model[] }
  | { kind: "jewelry"; items: WeightItem[] }
  | { kind: "automotive"; items: Vehicle[]; total: number; activeLocationId: string; branchName: string };
type VehicleDetail = Vehicle & {
  condition: VehicleCondition;
  vehicleYearCalendar: "jalali" | "gregorian";
  modelYear: number | null;
  productionYear: number | null;
  vin: string | null;
  chassisNumber: string | null;
  engineNumber: string | null;
  plateNumber: string | null;
  bodyType: VehicleBodyType | null;
  transmission: VehicleTransmission | null;
  fuelType: VehicleFuelType | null;
  drivetrain: VehicleDrivetrain | null;
  engineSpec: string | null;
  exteriorColor: string | null;
  interiorColor: string | null;
  mileageKm: number | null;
  priorOwners: number | null;
};
type Detail =
  | { kind: "jewelry"; stones: ItemStone[] }
  | { kind: "automotive"; vehicle: VehicleDetail };

const PAGE_SIZE = 20;
const MAX_PREVIEW_CHIPS = 6;

const COUNT_UNIT: Record<Industry, string> = {
  jewelry: "قطعه",
  watch: "مدل",
  automotive: "خودرو",
};

const SEARCH_PLACEHOLDER: Record<Industry, string> = {
  jewelry: "جست‌وجوی نام یا کد قطعه…",
  watch: "جست‌وجوی نام، کد یا رفرنس…",
  automotive: "جست‌وجوی نام یا کد خودرو…",
};

const CARD_FOOTER_HINT: Record<Industry, string> = {
  jewelry: "وزن، عیار و سنگ‌ها",
  watch: "مشخصات فنی مدل",
  automotive: "مشخصات فنی خودرو",
};

const MOVEMENTS: Record<string, string> = {
  automatic: "اتوماتیک",
  quartz: "کوارتز",
  manual: "کوکی",
  solar: "سولار",
  kinetic: "کینتیک",
  smart: "هوشمند",
};
const GENDERS: Record<string, string> = {
  men: "مردانه",
  women: "زنانه",
  unisex: "یونیسکس",
};

/** Keep exact measured weights; database quantities may have nine decimal places. */
function exactQuantity(value: string | null | undefined): string {
  if (value == null || value === "") return "ثبت نشده";
  const trimmed = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  return formatPersianNumericText(trimmed);
}

function listErrorMessage(code: string | undefined): string {
  if (code === "forbidden") return "دسترسی مشاهدهٔ مشخصات محصولات این شعبه را ندارید.";
  if (code === "industry_mismatch") return "مشخصات تخصصی برای نوع کسب‌وکار شما در دسترس نیست.";
  if (code === "no_location") return "شعبهٔ فعالی برای این کسب‌وکار انتخاب نشده است.";
  return "فهرست مشخصات دریافت نشد.";
}

function watchPreviewChips(model: Model): string[] {
  const a = model.attributes;
  if (!a) return [];
  const chips: string[] = [];
  if (a.referenceNo) chips.push(`رفرنس: ${a.referenceNo}`);
  if (a.movement && MOVEMENTS[a.movement]) chips.push(`موتور: ${MOVEMENTS[a.movement]}`);
  if (a.caseMaterial) chips.push(`قاب: ${a.caseMaterial}`);
  if (a.caseDiameterMm != null) chips.push(`قطر: ${formatQuantity(a.caseDiameterMm)} میلی‌متر`);
  if (a.dialColor) chips.push(`صفحه: ${a.dialColor}`);
  if (a.braceletMaterial) chips.push(`بند: ${a.braceletMaterial}`);
  if (a.waterResistanceM != null) chips.push(`مقاومت آب: ${formatQuantity(a.waterResistanceM)} متر`);
  if (a.gender && GENDERS[a.gender]) chips.push(`دسته‌بندی: ${GENDERS[a.gender]}`);
  return chips;
}

function jewelryPreviewChips(item: WeightItem): string[] {
  const chips = [
    `عیار: ${PURITY_LABELS[item.purity] ?? "تعیین نشده"}`,
    `وزن خالص: ${exactQuantity(item.netWeight)} گرم`,
    `وزن ناخالص: ${exactQuantity(item.grossWeight)} گرم`,
  ];
  if (item.consignorName) chips.push(`امانی: ${item.consignorName}`);
  return chips;
}

function vehiclePreviewChips(vehicle: Vehicle): string[] {
  const chips: string[] = [];
  if (vehicle.condition && VEHICLE_CONDITION_LABELS[vehicle.condition]) {
    chips.push(`وضعیت: ${VEHICLE_CONDITION_LABELS[vehicle.condition]}`);
  }
  if (vehicle.mileageKm != null) {
    chips.push(`کارکرد: ${formatQuantity(vehicle.mileageKm)} کیلومتر`);
  }
  if (vehicle.trim) chips.push(`تیپ: ${vehicle.trim}`);
  if (vehicle.plateNumber) chips.push(`پلاک: ${vehicle.plateNumber}`);
  return chips;
}

function statusPillClasses(tone: "emerald" | "amber" | "rose" | "muted"): string {
  if (tone === "emerald") return "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-200";
  if (tone === "amber") return "bg-amber-100 text-amber-950 dark:bg-amber-500/20 dark:text-amber-200";
  if (tone === "rose") return "bg-rose-100 text-rose-800 dark:bg-rose-500/15 dark:text-rose-200";
  return "bg-muted text-muted-foreground";
}

function jewelryStatusBadge(item: WeightItem): { label: string; tone: "emerald" | "amber" | "rose" | "muted" } | null {
  if (item.status && WEIGHT_ITEM_STATUS_LABELS[item.status]) {
    const tone = item.status === "in_stock" ? "emerald" : item.status === "reserved" ? "amber" : "muted";
    return { label: WEIGHT_ITEM_STATUS_LABELS[item.status], tone };
  }
  if (item.isActive === false) return { label: "غیرفعال", tone: "rose" };
  return null;
}

function vehicleStatusBadge(vehicle: Vehicle): { label: string; tone: "emerald" | "amber" | "rose" | "muted" } | null {
  if (vehicle.state && VEHICLE_STATE_LABELS[vehicle.state]) {
    const tone =
      vehicle.state === "in_stock"
        ? "emerald"
        : vehicle.state === "reserved" || vehicle.state === "transferred"
          ? "amber"
          : "muted";
    return { label: VEHICLE_STATE_LABELS[vehicle.state], tone };
  }
  if (vehicle.condition && VEHICLE_CONDITION_LABELS[vehicle.condition]) {
    return { label: VEHICLE_CONDITION_LABELS[vehicle.condition], tone: vehicle.condition === "new" ? "emerald" : "muted" };
  }
  return null;
}

type StatusBadge = { label: string; tone: "emerald" | "amber" | "rose" | "muted" };

function describeCardItem(item: Model | WeightItem | Vehicle): {
  id: string;
  name: string;
  code: string | null;
  chips: string[];
  badge: StatusBadge | null;
  emptyHint: string;
} {
  if ("serialId" in item) {
    return {
      id: item.serialId,
      name: item.displayName,
      code: item.stockNumber,
      chips: vehiclePreviewChips(item),
      badge: vehicleStatusBadge(item),
      emptyHint: "جزئیات فنی کامل در کشوی مشخصات",
    };
  }
  if ("attributes" in item) {
    return {
      id: item.id,
      name: item.name,
      code: item.sku,
      chips: watchPreviewChips(item),
      badge: { label: item.isActive ? "فعال" : "غیرفعال", tone: item.isActive ? "emerald" : "rose" },
      emptyHint: "مشخصات فنی ثبت نشده است",
    };
  }
  return {
    id: item.id,
    name: item.name,
    code: item.sku,
    chips: jewelryPreviewChips(item),
    badge: jewelryStatusBadge(item),
    emptyHint: "مشخصات فنی ثبت نشده است",
  };
}

/** Trade-owned attributes only: no variant definitions or mutation APIs. */
export function SpecialistAttributes({ industry }: { industry: Industry }) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [page, setPage] = useState(0);
  const [reload, setReload] = useState(0);
  const [listing, setListing] = useState<Listing | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [selection, setSelection] = useState<{ id: string; branch?: string } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailError, setDetailError] = useState(false);
  const [detailReload, setDetailReload] = useState(0);

  const identityGeneration = useResourceIdentityGeneration();
  const lastIdentityRef = useRef<number | null>(null);
  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const serverQuery = industry === "automotive" ? query : "";
  const serverPage = industry === "automotive" ? page : 0;

  useEffect(() => {
    const identityChanged = lastIdentityRef.current !== identityGeneration;
    lastIdentityRef.current = identityGeneration;
    if (identityChanged) {
      setListing(null);
      setSelection(null);
      setDetail(null);
      setDetailError(false);
      setPage(0);
    }

    const seq = ++listSeqRef.current;
    const controller = new AbortController();
    setLoading(true);
    setListError("");

    async function load() {
      if (industry === "automotive") {
        const params = new URLSearchParams({
          limit: String(PAGE_SIZE),
          offset: String(serverPage * PAGE_SIZE),
          q: serverQuery,
        });
        const res = await api<{
          vehicles?: Vehicle[];
          total?: number;
          activeLocationId?: string | null;
          locations?: { id: string; name: string }[];
          error?: string;
        }>(`/api/automotive/vehicles?${params}`, { signal: controller.signal });
        if (controller.signal.aborted || res.aborted || seq !== listSeqRef.current) return;
        if (
          !res.ok ||
          !Array.isArray(res.data?.vehicles) ||
          typeof res.data.total !== "number" ||
          !res.data.activeLocationId ||
          !Array.isArray(res.data.locations)
        ) {
          setListing(null);
          setListError(listErrorMessage(res.data?.error));
          setLoading(false);
          return;
        }
        const branchName = res.data.locations.find((location) => location.id === res.data.activeLocationId)?.name;
        if (!branchName || res.data.vehicles.some((vehicle) => vehicle.locationId !== res.data.activeLocationId)) {
          setListing(null);
          setListError(listErrorMessage(res.data?.error));
          setLoading(false);
          return;
        }
        setListing({
          kind: "automotive",
          items: res.data.vehicles,
          total: res.data.total,
          activeLocationId: res.data.activeLocationId,
          branchName,
        });
        setLoading(false);
      } else {
        const res = await api<{ items?: Model[] | WeightItem[]; error?: string }>(`/api/${industry}/items`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.aborted || seq !== listSeqRef.current) return;
        if (!res.ok || !Array.isArray(res.data?.items)) {
          setListing(null);
          setListError(listErrorMessage(res.data?.error));
          setLoading(false);
          return;
        }
        if (industry === "watch") setListing({ kind: "watch", items: res.data.items as Model[] });
        else setListing({ kind: "jewelry", items: res.data.items as WeightItem[] });
        setLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [industry, serverPage, serverQuery, reload, identityGeneration]);

  useEffect(() => {
    if (!selection || industry === "watch") return;
    const seq = ++detailSeqRef.current;
    const controller = new AbortController();
    setDetail(null);
    setDetailError(false);

    async function load() {
      const id = encodeURIComponent(selection!.id);
      if (industry === "jewelry") {
        const res = await api<{ item?: { id: string }; stones?: ItemStone[] }>(`/api/jewelry/items/${id}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.aborted || seq !== detailSeqRef.current) return;
        if (!res.ok || res.data?.item?.id !== selection!.id || !Array.isArray(res.data.stones)) {
          setDetailError(true);
        } else {
          setDetail({ kind: "jewelry", stones: res.data.stones });
        }
      } else {
        const res = await api<{ vehicle?: VehicleDetail }>(`/api/automotive/vehicles/${id}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.aborted || seq !== detailSeqRef.current) return;
        if (
          !res.ok ||
          res.data?.vehicle?.serialId !== selection!.id ||
          res.data.vehicle.locationId !== selection!.branch
        ) {
          setDetailError(true);
        } else {
          setDetail({ kind: "automotive", vehicle: res.data.vehicle });
        }
      }
    }

    void load();
    return () => controller.abort();
  }, [selection, industry, detailReload]);

  const watchCounts = useMemo(() => {
    if (listing?.kind !== "watch") return { all: 0, active: 0, inactive: 0 };
    const active = listing.items.filter((item) => item.isActive).length;
    return { all: listing.items.length, active, inactive: listing.items.length - active };
  }, [listing]);

  const filtered = useMemo(() => {
    if (!listing || listing.kind === "automotive") return [];
    const needle = normalizeListSearch(query);
    if (listing.kind === "watch") {
      return listing.items.filter((item) => {
        if (statusFilter === "active" && !item.isActive) return false;
        if (statusFilter === "inactive" && item.isActive) return false;
        return normalizeListSearch(`${item.name} ${item.sku ?? ""} ${item.attributes?.referenceNo ?? ""}`).includes(needle);
      });
    }
    return listing.items.filter((item) =>
      normalizeListSearch(`${item.name} ${item.sku ?? ""} ${item.consignorName ?? ""}`).includes(needle),
    );
  }, [listing, query, statusFilter]);

  const total = listing?.kind === "automotive" ? listing.total : filtered.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const visible =
    listing?.kind === "automotive"
      ? listing.items
      : filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  const selectedWatch = listing?.kind === "watch" ? listing.items.find((item) => item.id === selection?.id) ?? null : null;
  const selectedGold = listing?.kind === "jewelry" ? listing.items.find((item) => item.id === selection?.id) ?? null : null;
  const selectedVehicle =
    listing?.kind === "automotive" ? listing.items.find((item) => item.serialId === selection?.id) ?? null : null;

  const drawerTitle =
    selectedWatch?.name ??
    selectedGold?.name ??
    (detail?.kind === "automotive" ? detail.vehicle.displayName : selectedVehicle?.displayName) ??
    "مشخصات ثبت‌شده";

  function changeQuery(value: string) {
    setQuery(value);
    setPage(0);
    setSelection(null);
  }

  function select(id: string) {
    setDetail(null);
    setDetailError(false);
    setSelection({ id, branch: listing?.kind === "automotive" ? listing.activeLocationId : undefined });
  }

  return (
    <div className="min-w-0 space-y-4">
      {listError && !listing ? (
        <section role="alert" className={`${cardClass} flex flex-wrap items-center justify-between gap-3 p-4`}>
          <p className="text-sm text-destructive">{listError}</p>
          <Button type="button" variant="outline" onClick={() => setReload((n) => n + 1)}>
            تلاش دوباره
          </Button>
        </section>
      ) : null}

      {loading && !listing && !listError ? <SectionCardSkeleton rows={3} /> : null}

      {listing !== null ? (
        <section className={`${cardClass} min-w-0 p-4 sm:p-5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="flex items-center gap-2 font-semibold text-foreground">
                <span className="inline-grid size-7 place-items-center rounded-lg bg-amber-100 text-amber-950 dark:bg-amber-500/20 dark:text-amber-200">
                  <SlidersHorizontalIcon className="size-4" aria-hidden="true" />
                </span>
                دفتر مشخصات شعبه
              </h2>
              {listing.kind === "automotive" ? (
                <span className="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                  شعبهٔ فعال: {listing.branchName}
                </span>
              ) : null}
            </div>
            <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              {toPersianDigits(total)} {COUNT_UNIT[industry]}
            </span>
          </div>

          <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="search"
                className={`${inputClass} sm:max-w-xs`}
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                placeholder={SEARCH_PLACEHOLDER[industry]}
                aria-label="جستجوی مشخصات محصول"
              />
              {industry === "watch" ? (
                <div
                  className="inline-flex shrink-0 rounded-xl border border-border/80 bg-muted/40 p-1"
                  role="group"
                  aria-label="فیلتر وضعیت"
                >
                  {([
                    { key: "all" as const, label: "همه", count: watchCounts.all },
                    { key: "active" as const, label: "فعال", count: watchCounts.active },
                    { key: "inactive" as const, label: "غیرفعال", count: watchCounts.inactive },
                  ]).map((option) => (
                    <button
                      key={option.key}
                      type="button"
                      onClick={() => {
                        setStatusFilter(option.key);
                        setPage(0);
                        setSelection(null);
                      }}
                      aria-pressed={statusFilter === option.key}
                      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-amber-400/50 ${
                        statusFilter === option.key
                          ? "bg-amber-100 text-amber-950 dark:bg-amber-500/25 dark:text-amber-100"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {option.label}
                      <span
                        className={
                          statusFilter === option.key
                            ? "text-[11px] text-amber-950/70 dark:text-amber-100/80"
                            : "text-[11px] text-muted-foreground/80"
                        }
                      >
                        {toPersianDigits(option.count)}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
            <div
              className="flex shrink-0 items-center gap-1.5 rounded-xl border border-border/80 bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground"
              data-testid="specialist-readonly-badge"
            >
              <EyeIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span>فقط‌خواندنی از سامانهٔ تخصصی</span>
            </div>
          </div>

          {loading ? (
            <div className="mt-4">
              <SectionCardSkeleton rows={3} />
            </div>
          ) : visible.length === 0 ? (
            <div className="mt-4">
              <EmptyState>کالایی در این صفحه پیدا نشد.</EmptyState>
            </div>
          ) : (
            <div
              className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3"
              data-testid="specialist-cards"
            >
              {visible.map((item, index) => {
                const { id, name, code, chips, badge, emptyHint } = describeCardItem(item);
                const isSelected = selection?.id === id;

                return (
                  <section
                    key={id}
                    className={`${cardClass} relative flex min-w-0 flex-col justify-between p-4 ${
                      isSelected ? "ring-2 ring-amber-400/60" : ""
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-start justify-between gap-2">
                        <span
                          className="inline-grid size-8 shrink-0 place-items-center rounded-lg bg-amber-100 text-sm font-bold text-amber-950 dark:bg-amber-500/20 dark:text-amber-200"
                          aria-hidden="true"
                        >
                          {toPersianDigits(currentPage * PAGE_SIZE + index + 1)}
                        </span>
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {code ? (
                            <bdi
                              dir="ltr"
                              className="max-w-full break-all rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
                            >
                              {code}
                            </bdi>
                          ) : null}
                          {badge ? (
                            <span className={`rounded-md px-1.5 py-0.5 text-xs font-medium ${statusPillClasses(badge.tone)}`}>
                              {badge.label}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <h3 className="mt-3 break-words font-semibold text-foreground">{name}</h3>

                      {chips.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {chips.slice(0, MAX_PREVIEW_CHIPS).map((chip) => (
                            <span
                              key={chip}
                              className="max-w-full break-words rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground"
                            >
                              {chip}
                            </span>
                          ))}
                          {chips.length > MAX_PREVIEW_CHIPS ? (
                            <span className="max-w-full break-words rounded-md bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                              +{toPersianDigits(chips.length - MAX_PREVIEW_CHIPS)}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <p className="mt-2 text-xs text-muted-foreground">
                          {emptyHint}
                        </p>
                      )}
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-border/60 pt-3">
                      <span className="text-xs text-muted-foreground">{CARD_FOOTER_HINT[industry]}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => select(id)}
                        aria-label={`مشخصات ${name}${code ? ` ${code}` : ""}`}
                      >
                        مشاهدهٔ مشخصات
                      </Button>
                    </div>
                  </section>
                );
              })}
            </div>
          )}

          {pages > 1 ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
              <span className="text-xs text-muted-foreground" aria-live="polite">
                صفحهٔ {toPersianDigits(currentPage + 1)} از {toPersianDigits(pages)}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={currentPage === 0}
                  onClick={() => {
                    setPage(currentPage - 1);
                    setSelection(null);
                  }}
                >
                  قبلی
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={currentPage + 1 >= pages}
                  onClick={() => {
                    setPage(currentPage + 1);
                    setSelection(null);
                  }}
                >
                  بعدی
                </Button>
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

      <CatalogueDrawer
        open={selection !== null}
        onClose={() => setSelection(null)}
        title={drawerTitle}
        subtitle="این اطلاعات از سامانهٔ تخصصی خوانده می‌شود و در این صفحه قابل ویرایش نیست."
        width="sm"
        footer={
          <div className="flex w-full items-center justify-end">
            <Button type="button" variant="outline" size="sm" onClick={() => setSelection(null)}>
              بستن
            </Button>
          </div>
        }
      >
        {selectedWatch ? (
          <WatchFacts model={selectedWatch} />
        ) : selectedGold ? (
          <JewelryFacts
            item={selectedGold}
            detail={detail}
            detailError={detailError}
            onRetry={() => setDetailReload((n) => n + 1)}
          />
        ) : industry === "automotive" ? (
          detailError ? (
            <Retry onRetry={() => setDetailReload((n) => n + 1)} />
          ) : !detail ? (
            <SectionCardSkeleton rows={3} />
          ) : detail.kind === "automotive" ? (
            <VehicleFacts vehicle={detail.vehicle} />
          ) : null
        ) : null}
      </CatalogueDrawer>
    </div>
  );
}

function Retry({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="space-y-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <p className="text-destructive">جزئیات دریافت نشد؛ شعبه و دسترسی را بررسی کنید.</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        تلاش دوباره
      </Button>
    </div>
  );
}

function Fact({ label, value, ltr }: { label: string; value?: string | null; ltr?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-border/60 bg-muted/30 p-2.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium text-foreground">
        {value ? ltr ? <bdi dir="ltr">{value}</bdi> : value : "ثبت نشده"}
      </dd>
    </div>
  );
}

function JewelryFacts({
  item,
  detail,
  detailError,
  onRetry,
}: {
  item: WeightItem;
  detail: Detail | null;
  detailError: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="space-y-4 text-sm">
      <dl className="grid gap-2 sm:grid-cols-2">
        <Fact label="کد قطعه" value={item.sku} ltr />
        <Fact label="عیار" value={PURITY_LABELS[item.purity] ?? "تعیین نشده"} />
        <Fact label="وزن خالص" value={`${exactQuantity(item.netWeight)} گرم`} />
        <Fact label="وزن ناخالص" value={`${exactQuantity(item.grossWeight)} گرم`} />
        {item.status && WEIGHT_ITEM_STATUS_LABELS[item.status] ? (
          <Fact label="وضعیت" value={WEIGHT_ITEM_STATUS_LABELS[item.status]} />
        ) : null}
        {item.consignorName ? <Fact label="امانت‌گذار" value={item.consignorName} /> : null}
      </dl>

      <div className="space-y-2 border-t border-border/60 pt-3">
        <h4 className="font-semibold text-foreground">سنگ‌ها</h4>
        {detailError ? (
          <Retry onRetry={onRetry} />
        ) : !detail ? (
          <SectionCardSkeleton rows={2} />
        ) : detail.kind === "jewelry" ? (
          detail.stones.length > 0 ? (
            <ul className="space-y-1.5">
              {detail.stones.map((stone) => (
                <li
                  key={stone.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-sm"
                >
                  <span className="font-medium text-foreground">{stone.stoneType}</span>
                  <span className="text-xs text-muted-foreground">{exactQuantity(stone.carat)} قیراط</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">سنگی ثبت نشده است.</p>
          )
        ) : null}
      </div>
    </div>
  );
}

function WatchFacts({ model }: { model: Model }) {
  const a = model.attributes;
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        {model.sku ? (
          <bdi dir="ltr" className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
            {model.sku}
          </bdi>
        ) : null}
        <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${statusPillClasses(model.isActive ? "emerald" : "rose")}`}>
          {model.isActive ? "فعال" : "غیرفعال"}
        </span>
      </div>
      {!a ? (
        <p className="text-muted-foreground">مشخصاتی برای این مدل ثبت نشده است.</p>
      ) : (
        <dl className="grid gap-2 sm:grid-cols-2">
          <Fact label="رفرنس" value={a.referenceNo} ltr />
          <Fact label="نوع موتور" value={a.movement ? MOVEMENTS[a.movement] : null} />
          <Fact label="جنس قاب" value={a.caseMaterial} />
          <Fact label="قطر قاب" value={a.caseDiameterMm == null ? null : `${formatQuantity(a.caseDiameterMm)} میلی‌متر`} />
          <Fact
            label="ابعاد قاب"
            value={
              a.caseDimensionsMm?.length
                ? `${a.caseDimensionsMm.map((dimension) => formatQuantity(dimension)).join(" × ")} میلی‌متر`
                : null
            }
          />
          <Fact label="رنگ قاب" value={a.caseColor} />
          <Fact label="شکل قاب" value={a.caseShape} />
          <Fact
            label="مقاومت در برابر آب"
            value={a.waterResistanceM == null ? null : `${formatQuantity(a.waterResistanceM)} متر`}
          />
          <Fact label="رنگ صفحه" value={a.dialColor} />
          <Fact label="جنس بند" value={a.braceletMaterial} />
          <Fact label="رنگ بند" value={a.braceletColor} />
          <Fact label="نوع قفل" value={a.claspType} />
          <Fact label="دسته‌بندی" value={a.gender ? GENDERS[a.gender] : null} />
        </dl>
      )}
    </div>
  );
}

function VehicleFacts({ vehicle: v }: { vehicle: VehicleDetail }) {
  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <bdi dir="ltr" className="rounded-md bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">
          {v.stockNumber}
        </bdi>
        <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${statusPillClasses(v.condition === "new" ? "emerald" : "muted")}`}>
          {VEHICLE_CONDITION_LABELS[v.condition]}
        </span>
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        <Fact label="وضعیت خودرو" value={VEHICLE_CONDITION_LABELS[v.condition]} />
        <Fact
          label="سال مدل"
          value={
            v.modelYear == null
              ? null
              : v.vehicleYearCalendar === "jalali"
                ? toPersianDigits(v.modelYear)
                : "سال شمسی ثبت نشده"
          }
        />
        <Fact
          label="سال تولید"
          value={
            v.productionYear == null
              ? null
              : v.vehicleYearCalendar === "jalali"
                ? toPersianDigits(v.productionYear)
                : "سال شمسی ثبت نشده"
          }
        />
        <Fact label="شناسهٔ خودرو (VIN)" value={v.vin} ltr />
        <Fact label="شمارهٔ شاسی" value={v.chassisNumber} ltr />
        <Fact label="شمارهٔ موتور" value={v.engineNumber} ltr />
        <Fact label="پلاک" value={v.plateNumber} />
        <Fact label="نوع بدنه" value={v.bodyType ? VEHICLE_BODY_TYPE_LABELS[v.bodyType] : null} />
        <Fact label="گیربکس" value={v.transmission ? VEHICLE_TRANSMISSION_LABELS[v.transmission] : null} />
        <Fact label="سوخت" value={v.fuelType ? VEHICLE_FUEL_TYPE_LABELS[v.fuelType] : null} />
        <Fact label="محور محرک" value={v.drivetrain ? VEHICLE_DRIVETRAIN_LABELS[v.drivetrain] : null} />
        <Fact label="مشخصات موتور" value={v.engineSpec} />
        <Fact label="رنگ بیرونی" value={v.exteriorColor} />
        <Fact label="رنگ داخلی" value={v.interiorColor} />
        <Fact label="کارکرد" value={v.mileageKm == null ? null : `${formatQuantity(v.mileageKm)} کیلومتر`} />
        <Fact label="تعداد مالکان قبلی" value={v.priorOwners == null ? null : toPersianDigits(v.priorOwners)} />
      </dl>
    </div>
  );
}
