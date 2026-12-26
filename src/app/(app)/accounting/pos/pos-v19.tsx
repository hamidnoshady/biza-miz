"use client";

/**
 * The unified V19 selling screen — «صندوق فروش و فاکتور».
 *
 * One component serves every trade. The industry only decides which real
 * catalogue `pos-catalog.ts` loads and which line payload the invoice service
 * receives; the layout, the two selectable modes (card grid / invoice form),
 * the order panel and the guided checkout are shared.
 *
 * The cart is deliberately one state: switching mode, switching fullscreen,
 * or opening the cart as a drawer never re-creates it.
 */
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import Link from "next/link";
import {
  AlertTriangleIcon,
  BanknoteIcon,
  BarcodeIcon,
  BookOpenIcon,
  CameraIcon,
  CheckIcon,
  ChevronLeftIcon,
  ClipboardListIcon,
  CreditCardIcon,
  FileTextIcon,
  Grid2X2Icon,
  InfoIcon,
  LockIcon,
  MapPinIcon,
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  PackageIcon,
  PercentIcon,
  PlusIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  ScanLineIcon,
  SearchIcon,
  ShoppingCartIcon,
  SplitIcon,
  Trash2Icon,
  TruckIcon,
  UserIcon,
  UtensilsIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { api, errorMessage } from "@/app/dashboard/ui";
import { apiOrQueue } from "@/app/dashboard/offline-queue";
import {
  DataTable,
  DataTableBody,
  DataTableHead,
  DataTableRow,
  Td,
  Th,
} from "@/app/dashboard/data-table";
import { CameraBarcodeScanner } from "@/components/scanner/camera-barcode-scanner";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useMoney } from "@/components/money/money-context";
import { accountingProductsHref } from "@/lib/app-routes";
import { toLatinDigits, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { safeRandomId } from "@/lib/client-id";
import { kickDrawer, printSaleReceipt } from "@/lib/printing/client";
import type { Industry } from "@/lib/industries";
import type { PosTable } from "@/lib/pos-selection";
import { listSelectableTables } from "@/lib/pos-selection";
import type { PaymentMethodView } from "@/lib/payment-methods";
import { usePaymentMethods } from "@/app/dashboard/payment-ways";
import { useBusinessInfo } from "@/app/dashboard/use-business-info";
import { sizePackCartLine, type TillSizePack } from "@/app/dashboard/size-packs/size-pack-cart";
import { sizePackErrorMessage } from "@/lib/fashion-size-pack-messages";
import {
  V18Alert,
  V18Button,
  V18Field,
  V18IconButton,
  V18Pill,
  V18SlideOver,
} from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import {
  filterProducts,
  goldQuote,
  loadPosCatalog,
  unavailableProductForQuery,
  type PosCatalog,
  type PosOptionGroup,
  type PosProduct,
} from "./pos-catalog";
import { cartTotals, lineTotals, type PosOrderDiscount } from "./pos-v19-cart";
import { DEFAULT_POS_DISCOUNT_PRESETS, type PosDiscountPreset } from "@/lib/pos-discount-presets";
import styles from "./pos-v19.module.css";

type DrawerKey = "customer" | "table" | "courier" | "option" | "split" | null;
type FlowIntent = "settle" | "open";
type FlowStage = "customer" | "table" | "courier";
type PaymentMode = "single" | "split";

interface PosUiProps {
  requireCustomer: boolean;
  requireTable: boolean;
  defaultMode: "easy" | "normal";
}

interface Customer {
  id: string;
  name: string;
  phone: string | null;
  address: string | null;
  balance?: number;
  storeCredit?: number;
}

interface Courier {
  id: string;
  name: string;
  phone: string | null;
}

/** The one shipping method that needs no registered courier row. */
const POSTAL_COURIER: Courier = {
  id: "post",
  name: "ارسال پستی / تیپاکس",
  phone: null,
};

interface CartLine {
  key: string;
  product: PosProduct;
  name: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  vatPercent: number;
  tags: string[];
  note: string;
  /** Modifier ids for a café line; the server recomputes the price from these. */
  modifierIds: string[];
  /** Industry-specific values the review drawer/submission needs. */
  meta: Record<string, unknown>;
}

interface OptionDraft {
  product: PosProduct;
  quantity: number;
  modifierIds: Set<string>;
  note: string;
  discount: number;
  weight: number;
  purity: string;
  makingChargeType: "percent" | "fixed";
  makingChargeValue: number;
  profitPercent: number;
  unitPrice: number;
  warrantyMonths: number;
  pack: boolean;
}

const SETTLEMENT_LABELS: Record<string, string> = {
  card: "کارتخوان",
  cash: "نقدی",
  card_to_card: "کارت‌به‌کارت",
  online: "آنلاین",
  credit: "نسیه",
};
const SETTLEMENT_ORDER = ["card", "cash", "card_to_card", "online", "credit"] as const;

const TABLE_STATUS_LABELS: Record<string, string> = {
  free: "آزاد",
  seated: "نشسته",
  bill_requested: "درخواست صورتحساب",
  cleaning: "در حال نظافت",
  out_of_service: "خارج از سرویس",
};

const ORDER_TYPE_LABELS = {
  dine_in: "حضوری",
  takeaway: "بیرون‌بر",
  delivery: "ارسالی",
} as const;

function rial(input: string): number {
  const digits = input
    .replace(/[^\d۰-۹٠-٩]/g, "")
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
  const value = Number(digits);
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function decimalInput(value: string): number {
  const normalized = value
    .replace(/[۰-۹]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[٫,]/g, ".")
    .replace(/[^\d.]/g, "");
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseCustomer(raw: Record<string, unknown>): Customer {
  const addressInfo = (raw.addressInfo ?? raw.address_info) as Record<string, unknown> | undefined;
  const address =
    (typeof raw.address === "string" && raw.address.trim()) ||
    (typeof addressInfo?.street === "string" && addressInfo.street.trim()) ||
    null;
  return {
    id: String(raw.id),
    name: String(raw.name ?? raw.displayName ?? "مشتری"),
    phone: typeof raw.phone === "string" ? raw.phone : null,
    address,
    balance: Number(raw.balance ?? 0) || 0,
    storeCredit: Number(raw.storeCredit ?? 0) || 0,
  };
}

function friendlyError(code: string | undefined): string {
  switch (code) {
    case "empty_invoice":
      return "فاکتور خالی است؛ حداقل یک قلم اضافه کنید.";
    case "address_required":
      return "برای ارسال، نشانی تحویل الزامی است.";
    case "courier_not_found":
      return "پیک انتخاب‌شده برای این شعبه فعال نیست.";
    case "customer_not_found":
      return "مشتری انتخاب‌شده پیدا نشد؛ فهرست را تازه کنید.";
    case "too_many_open_tenders":
      return "فقط یک روش پرداخت می‌تواند مبلغ باز داشته باشد.";
    case "invalid_delivery":
      return "اطلاعات ارسال کامل نیست؛ دوباره بررسی کنید.";
    default:
      return errorMessage(code ?? "");
  }
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/**
 * Renders one monetary amount in standard Iranian RTL layout:
 * Persian digits on the right, one space, single unit label on the left.
 */
function PosMoney({ amount, className }: { amount: number; className?: string }) {
  const money = useMoney();
  return (
    <span className={className ? `${styles.moneyAmount} ${className}` : styles.moneyAmount} dir="rtl">
      <bdi dir="ltr">{money.format(amount, { withUnit: false })}</bdi>{" "}
      <span>{money.unitLabel}</span>
    </span>
  );
}

function PosQtyStepper({
  id,
  value,
  max,
  disabled = false,
  onChange,
}: {
  id: string;
  value: string;
  max: number;
  disabled?: boolean;
  onChange: (next: string) => void;
}) {
  const safeMax = Math.max(1, Math.min(999, Math.trunc(max)));
  const parsed = Number(toLatinDigits(value).replace(/[^0-9]/g, ""));
  const current = Number.isFinite(parsed) && parsed > 0 ? Math.min(safeMax, Math.trunc(parsed)) : 1;

  function step(delta: number) {
    if (disabled) return;
    const next = Math.max(1, Math.min(safeMax, current + delta));
    onChange(String(next));
  }

  return (
    <div className={styles.formStepper}>
      <button
        type="button"
        className={styles.formStepperBtn}
        aria-label="کاهش تعداد"
        disabled={disabled || current <= 1}
        onClick={() => step(-1)}
      >
        <MinusIcon size={14} aria-hidden="true" />
      </button>
      <PersianNumberInput
        id={id}
        className={styles.formStepperInput}
        inputMode="numeric"
        allowDecimal={false}
        allowNegative={false}
        grouping={false}
        disabled={disabled}
        value={value}
        aria-label="تعداد"
        onChange={(event) => {
          const digits = toLatinDigits(event.target.value).replace(/[^0-9]/g, "");
          if (!digits) {
            onChange("");
            return;
          }
          const clamped = Math.min(safeMax, Math.max(1, Number(digits)));
          onChange(String(clamped));
        }}
        onBlur={() => {
          onChange(String(current));
        }}
      />
      <button
        type="button"
        className={styles.formStepperBtn}
        aria-label="افزایش تعداد"
        disabled={disabled || current >= safeMax}
        onClick={() => step(1)}
      >
        <PlusIcon size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function PosV19({
  industry,
  isCafe,
  initialTableId,
  uiSettings,
  defaultVatPercent,
  canDiscount,
  discountPresets = DEFAULT_POS_DISCOUNT_PRESETS,
  canManageCustomers,
  canManageDelivery,
  goldDefaults,
}: {
  industry: Industry;
  isCafe: boolean;
  initialTableId: string | null;
  uiSettings: PosUiProps;
  defaultVatPercent: number;
  canDiscount: boolean;
  discountPresets?: readonly PosDiscountPreset[];
  canManageCustomers: boolean;
  canManageDelivery: boolean;
  goldDefaults: { wage: number; profit: number };
}) {
  const money = useMoney();
  const business = useBusinessInfo();
  const payment = usePaymentMethods();
  const narrow = useMediaQuery("(max-width: 1023px)");
  const [fullscreen, setFullscreen] = useState(false);
  const [mode, setMode] = useState<"easy" | "normal">(uiSettings.defaultMode);
  const [catalog, setCatalog] = useState<PosCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [pickerQuery, setPickerQuery] = useState("");
  const [category, setCategory] = useState("همه");

  const [cart, setCart] = useState<CartLine[]>([]);
  const [orderDiscount, setOrderDiscount] = useState<PosOrderDiscount>({ type: "percent", value: 0 });
  const [manualDiscountOpen, setManualDiscountOpen] = useState(false);
  const [manualDiscountKind, setManualDiscountKind] = useState<"percent" | "amount">("percent");
  const [manualDiscountText, setManualDiscountText] = useState("");
  const [orderType, setOrderType] = useState<"dine_in" | "takeaway" | "delivery">("dine_in");
  const [deliveryMode, setDeliveryMode] = useState<"pickup" | "shipping">("pickup");
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [customerConfirmed, setCustomerConfirmed] = useState(false);
  const [tableId, setTableId] = useState(initialTableId ?? "");
  const [guests, setGuests] = useState(2);
  const [courierId, setCourierId] = useState("");
  const [note, setNote] = useState("");

  const [tables, setTables] = useState<PosTable[]>([]);
  const [tableSearch, setTableSearch] = useState("");
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [couriersLoaded, setCouriersLoaded] = useState(false);

  const [drawer, setDrawer] = useState<DrawerKey>(null);
  const [flow, setFlow] = useState<{ intent: FlowIntent; stage: FlowStage } | null>(null);
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);

  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [customerLoading, setCustomerLoading] = useState(false);
  const [quickName, setQuickName] = useState("");
  const [quickPhone, setQuickPhone] = useState("");
  const [quickAddress, setQuickAddress] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [addressDraft, setAddressDraft] = useState("");
  const [addressBusy, setAddressBusy] = useState(false);

  const [option, setOption] = useState<OptionDraft | null>(null);

  const [paymentMode, setPaymentMode] = useState<PaymentMode>("single");
  const [selectedMethodId, setSelectedMethodId] = useState("");
  const [paymentReference, setPaymentReference] = useState("");
  const [splitInputs, setSplitInputs] = useState<Record<string, string>>({});

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saleResult, setSaleResult] = useState<{ number: number | null; url: string } | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [barcode, setBarcode] = useState("");
  const [barcodeBusy, setBarcodeBusy] = useState(false);
  const [normalProductKey, setNormalProductKey] = useState("");
  const [normalQty, setNormalQty] = useState("1");
  const [normalPrice, setNormalPrice] = useState("");
  const [normalDiscount, setNormalDiscount] = useState("");
  const [normalTax, setNormalTax] = useState("");
  const [normalNote, setNormalNote] = useState("");
  const [serviceDescription, setServiceDescription] = useState("");
  const [serviceQty, setServiceQty] = useState("1");
  const [servicePrice, setServicePrice] = useState("");
  const [packs, setPacks] = useState<TillSizePack[]>([]);
  const [packId, setPackId] = useState("");
  const [packQty, setPackQty] = useState("1");
  const [toast, setToast] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);
  const barcodeRef = useRef<HTMLInputElement>(null);
  const clientRequestIdRef = useRef<string | null>(null);

  const isServiceTrade = industry === "service_saas" || industry === "architecture_construction" || industry === "advertising_agency";
  const shipping =
    (isCafe && orderType === "delivery") || (!isCafe && deliveryMode === "shipping");
  const cartAsDrawer = fullscreen || narrow;
  const selectedTable = tables.find((table) => table.id === tableId) ?? null;
  const selectedCourier = couriers.find((courier) => courier.id === courierId) ?? (courierId === POSTAL_COURIER.id ? POSTAL_COURIER : null);
  const methods = payment.methods;
  const allowDineIn = business.features?.dine_in !== false && business.features?.reservations !== false;
  const allowDelivery = business.features?.delivery !== false;

  const quickMethods = useMemo(() => {
    const out: { settlement: string; label: string; method: PaymentMethodView | null }[] = [];
    for (const settlement of SETTLEMENT_ORDER) {
      const method = methods.find((entry) => entry.settlement === settlement) ?? null;
      out.push({ settlement, label: SETTLEMENT_LABELS[settlement], method });
    }
    return out;
  }, [methods]);

  const selectedMethod = methods.find((method) => method.id === selectedMethodId) ?? null;
  const splitNeedsReference =
    paymentMode === "split" &&
    methods.some((method) => method.requiresReference && rial(splitInputs[method.id] ?? "") > 0);

  const filtered = useMemo(() => {
    if (!catalog) return [];
    return filterProducts(catalog.products, { category, query: deferredSearch });
  }, [catalog, category, deferredSearch]);

  const unavailableMatch = useMemo(
    () => unavailableProductForQuery(catalog, deferredSearch),
    [catalog, deferredSearch],
  );
  const unavailablePickerMatch = useMemo(
    () => unavailableProductForQuery(catalog, pickerQuery),
    [catalog, pickerQuery],
  );
  const unavailableEmptyText =
    unavailablePickerMatch?.reason === "no_serial_unit"
      ? (
          <>
            این مدل هنوز دستگاه سریال‌دار آمادهٔ فروش ندارد؛ از عملیات ساعت دستگاه ثبت کنید.{" "}
            <Link href="/accounting/watch" className={styles.priceFieldLink}>
              عملیات ساعت · ثبت دستگاه
            </Link>
          </>
        )
      : unavailablePickerMatch?.reason === "out_of_stock"
        ? "این کالا در انبار موجود نیست."
        : "نتیجه‌ای یافت نشد.";

  const productOptions = useMemo(
    () =>
      (catalog?.products ?? []).map((product) => ({
        value: product.key,
        label: `${product.name}${product.sku ? ` — ${product.sku}` : ""}${
          product.consigned ? ` · امانی · موجودی ${toPersianDigits(product.quantity ?? "0")}` : ""
        }`,
        searchString: `${product.name} ${product.sku ?? ""} ${(product.searchCodes ?? []).join(" ")} ${product.barcode ?? ""}`,
      })),
    [catalog],
  );

  const normalProduct = useMemo(
    () => catalog?.products.find((product) => product.key === normalProductKey) ?? null,
    [catalog, normalProductKey],
  );

  const normalPickerAria = useMemo(() => {
    const option = productOptions.find((entry) => entry.value === normalProductKey);
    return `انتخاب کالا: ${option?.label ?? "یک کالا انتخاب کنید…"}`;
  }, [normalProductKey, productOptions]);

  const packOptions = useMemo(
    () =>
      packs.map((pack) => ({
        value: pack.id,
        label: `${pack.name} — ${money.format(pack.priceRial)} (قابل فروش ${toPersianDigits(String(pack.available))})`,
      })),
    [money, packs],
  );

  const packPickerAria = useMemo(() => {
    const option = packOptions.find((entry) => entry.value === packId);
    return `انتخاب بسته: ${option?.label ?? "یک بسته انتخاب کنید…"}`;
  }, [packId, packOptions]);

  const totals = useMemo(
    () =>
      cartTotals(
        cart.map((line) => ({
          ...line,
          orderDiscountEligible: line.product.kind !== "gold" && !line.meta.sizePackId,
        })),
        orderDiscount,
      ),
    [cart, orderDiscount],
  );
  const selectedPack = packs.find((pack) => pack.id === packId) ?? null;
  const packQuantity = Math.max(1, Number(rial(packQty)) || 1);
  const packConsignedMessage =
    selectedPack?.consignedComponents && selectedPack.consignedComponents.length > 0
      ? sizePackErrorMessage("pack_contains_consigned", { items: selectedPack.consignedComponents })
      : null;
  const packPreview =
    selectedPack && !packConsignedMessage && packQuantity <= selectedPack.available
      ? sizePackCartLine(selectedPack, packQuantity, defaultVatPercent, "preview")
      : null;
  const discountAllowed =
    canDiscount &&
    !(cart.length > 0 && cart.every((line) => line.product.kind === "gold" || Boolean(line.meta.sizePackId)));

  useEffect(() => {
    if (!discountAllowed) {
      if (orderDiscount.value !== 0) {
        setOrderDiscount({ type: "percent", value: 0 });
      }
      setManualDiscountOpen(false);
      setManualDiscountText("");
    }
  }, [discountAllowed, orderDiscount]);

  const cartQtyByProduct = useMemo(() => {
    const map = new Map<string, number>();
    for (const line of cart) map.set(line.product.key, (map.get(line.product.key) ?? 0) + line.quantity);
    return map;
  }, [cart]);

  const notify = useCallback((text: string, tone: "ok" | "err" = "ok") => {
    setToast({ tone, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const next = await loadPosCatalog(industry, { vatPercent: defaultVatPercent });
      setCatalog(next);
      setCategory("همه");
      setNormalProductKey((current) => current || next.products[0]?.key || "");
    } catch {
      setLoadError("ارتباط با فهرست فروش برقرار نشد. دوباره تلاش کنید.");
    } finally {
      setLoading(false);
    }
  }, [defaultVatPercent, industry]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (isCafe) {
      api<{ tables?: PosTable[] }>("/api/tables")
        .then(({ ok, data }) => {
          if (ok) setTables(data.tables ?? []);
        })
        .catch(() => undefined);
    }
  }, [isCafe]);

  useEffect(() => {
    if (!shipping || !canManageDelivery || couriersLoaded || !business.loaded) return;
    // The courier roster is the delivery feature's own resource. A shop that
    // has not enabled delivery still ships with the built-in postal option;
    // asking its forbidden endpoint would only paint a 403 in the console.
    if (business.features?.delivery === false) {
      setCouriersLoaded(true);
      return;
    }
    setCouriersLoaded(true);
    api<{ couriers?: Courier[] }>("/api/couriers")
      .then(({ ok, data }) => {
        if (ok) setCouriers(data.couriers ?? []);
      })
      .catch(() => undefined);
  }, [shipping, canManageDelivery, couriersLoaded, business.loaded, business.features?.delivery]);

  useEffect(() => {
    if (industry !== "fashion_apparel") return;
    api<{ packs?: TillSizePack[] }>("/api/size-packs?active=1")
      .then(({ ok, data }) => {
        if (ok) setPacks(data.packs ?? []);
      })
      .catch(() => undefined);
  }, [industry]);

  useEffect(() => {
    if (business.loaded && isCafe) {
      if (business.features?.delivery === false && orderType === "delivery") setOrderType("takeaway");
      if (business.features?.dine_in === false && orderType === "dine_in") setOrderType("takeaway");
    }
  }, [business.loaded, business.features, isCafe, orderType]);

  useEffect(() => {
    if (!drawer || drawer !== "customer") return;
    let cancelled = false;
    const controller = new AbortController();
    setCustomerLoading(true);
    const timer = window.setTimeout(
      () => {
        api<{ customers?: Record<string, unknown>[] }>(
          `/api/parties?withBalance=1&role=Customer&q=${encodeURIComponent(customerQuery.trim())}`,
          { signal: controller.signal },
        )
          .then(({ ok, data, aborted }) => {
            if (cancelled || aborted) return;
            if (ok) setCustomerResults((data.customers ?? []).map(parseCustomer));
          })
          .catch(() => undefined)
          .finally(() => {
            if (!cancelled) setCustomerLoading(false);
          });
      },
      customerQuery.trim() ? 250 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [drawer, customerQuery]);

  // The global shell is hidden while the touch-friendly viewport mode is on.
  // A CSS attribute, not the browser's Fullscreen API, so there is no dark
  // native close affordance and no permission prompt.
  useEffect(() => {
    if (fullscreen) document.documentElement.dataset.posFullscreen = "1";
    else delete document.documentElement.dataset.posFullscreen;
    return () => {
      delete document.documentElement.dataset.posFullscreen;
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullscreen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (typing) return;
      if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        if (mode === "normal") barcodeRef.current?.focus();
        else searchRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mode]);

  useEffect(() => {
    setSelectedMethodId((current) => {
      if (methods.some((method) => method.id === current)) return current;
      const quick = quickMethods.find((entry) => entry.method);
      return quick?.method?.id ?? methods[0]?.id ?? "";
    });
  }, [methods, quickMethods]);

  useEffect(() => {
    const selectedProduct = catalog?.products.find((product) => product.key === normalProductKey);
    if (!selectedProduct) return;
    setNormalPrice(selectedProduct.price ? String(money.toInput(selectedProduct.price)) : "");
    setNormalTax(String(selectedProduct.vatPercent));
  }, [catalog, normalProductKey, money]);

  const tableChoices = useMemo(
    () => listSelectableTables({ tables, query: tableSearch }),
    [tables, tableSearch],
  );

  function resetSale() {
    setCart([]);
    setOrderDiscount({ type: "percent", value: 0 });
    setManualDiscountOpen(false);
    setManualDiscountText("");
    setCustomer(null);
    setCustomerConfirmed(false);
    setTableId("");
    setGuests(2);
    setCourierId("");
    setNote("");
    setPaymentMode("single");
    setSplitInputs({});
    setPaymentReference("");
    clientRequestIdRef.current = null;
  }

  function addLine(line: CartLine) {
    setCart((current) => {
      // Only café items with the exact same add-ons/note merge; retail units
      // stay separate so a serial or a batch can never be sold twice by one
      // merged quantity.
      if (line.product.kind === "menu") {
        const existing = current.find(
          (entry) =>
            entry.product.key === line.product.key &&
            entry.note === line.note &&
            entry.modifierIds.join(",") === line.modifierIds.join(","),
        );
        if (existing) {
          return current.map((entry) =>
            entry.key === existing.key
              ? { ...entry, quantity: entry.quantity + line.quantity }
              : entry,
          );
        }
      }
      return [...current, line];
    });
    notify("قلم به فاکتور اضافه شد.");
  }

  function openOption(product: PosProduct) {
    if (product.kind === "service") return;
    setOption({
      product,
      quantity: 1,
      modifierIds: new Set(),
      note: "",
      discount: 0,
      weight: Number(product.weight?.netWeight ?? 0) || 1,
      purity: product.weight?.purity ?? "18",
      makingChargeType: "percent",
      makingChargeValue: goldDefaults.wage,
      profitPercent: goldDefaults.profit,
      unitPrice: product.price || 0,
      warrantyMonths: product.warrantyMonths ?? 0,
      pack: false,
    });
    setDrawer("option");
  }

  function handleProduct(product: PosProduct) {
    if (product.hasOptions || product.kind === "gold" || product.kind === "watch" || product.kind === "vehicle" || product.kind === "cosmetic") {
      openOption(product);
      return;
    }
    if (product.kind === "menu") {
      addLine({
        key: safeRandomId(),
        product,
        name: product.name,
        quantity: 1,
        unitPrice: product.price,
        discount: 0,
        vatPercent: product.vatPercent,
        tags: [],
        note: "",
        modifierIds: [],
        meta: {},
      });
      return;
    }
    if (product.price <= 0) {
      openOption(product);
      return;
    }
    addLine({
      key: safeRandomId(),
      product,
      name: product.name,
      quantity: 1,
      unitPrice: product.price,
      discount: 0,
      vatPercent: product.vatPercent,
      tags: product.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`),
      note: "",
      modifierIds: [],
      meta: {},
    });
  }

  const optionTotals = useMemo(() => {
    if (!option) return null;
    const product = option.product;
    let unit = option.unitPrice;
    let extra = 0;
    const tags: string[] = [];
    if (product.kind === "menu") {
      for (const group of product.modifierGroups) {
        for (const choice of group.options) {
          if (option.modifierIds.has(choice.id)) {
            extra += choice.priceDelta;
            tags.push(choice.name);
          }
        }
      }
    } else if (product.kind === "gold") {
      const quote = goldQuote({
        netWeight: option.weight,
        purity: option.purity,
        pricePerGram: catalog?.goldPricePerGram ?? 0,
        makingChargeType: option.makingChargeType,
        makingChargeValue: option.makingChargeValue,
        profitPercent: option.profitPercent,
        vatPercent: product.vatPercent,
      });
      unit = quote.total;
      tags.push(`${toPersianDigits(option.weight)} گرم`, `${toPersianDigits(option.purity)} عیار`);
    } else if (product.kind === "watch") {
      tags.push(`سریال ${toPersianDigits(product.sku ?? "")}`, `گارانتی ${toPersianDigits(option.warrantyMonths)} ماهه`);
    } else if (product.kind === "vehicle") {
      tags.push(`کد ${toPersianDigits(product.stockNumber ?? "")}`);
    } else if (product.kind === "cosmetic") {
      const first = product.batches[0];
      if (first) {
        tags.push(
          `بچ ${toPersianDigits(first.batchNumber)}`,
          first.expiryDate ? `انقضا ${formatJalali(first.expiryDate)}` : "بدون تاریخ انقضا",
        );
      }
    } else {
      tags.push(...product.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`));
      if (option.pack && product.conversionFactor && product.conversionFactor > 1) {
        tags.push(`بسته ${toPersianDigits(product.conversionFactor)} عددی`);
      }
    }
    const factor = option.pack && product.conversionFactor && product.conversionFactor > 1 ? product.conversionFactor : 1;
    const unique = product.kind === "gold" || product.kind === "watch" || product.kind === "vehicle";
    const lineQty = unique ? 1 : option.quantity * factor;
    const totals = lineTotals({
      unitPrice: unit + extra,
      quantity: lineQty,
      discount: option.discount,
      vatPercent: product.vatPercent,
    });
    return { unit: unit + extra, extra, tags, factor, lineQty, totals };
  }, [catalog?.goldPricePerGram, option]);

  function confirmOption() {
    if (!option || !optionTotals) return;
    const product = option.product;
    if (!isCafe && product.kind !== "gold" && optionTotals.unit <= 0) {
      notify("برای این کالا قیمت فروش را وارد کنید.", "err");
      return;
    }
    if (product.kind === "gold" && !catalog?.goldPricePerGram) {
      notify("نرخ طلا خوانده نشد؛ ابتدا نرخ روز را ثبت کنید.", "err");
      return;
    }
    let meta: Record<string, unknown> = {};
    if (product.kind === "gold") {
      meta = {
        makingChargeType: option.makingChargeType,
        makingChargeValue: option.makingChargeValue,
        profitPercent: option.profitPercent,
      };
    } else if (product.kind === "watch") {
      meta = { warrantyMonths: option.warrantyMonths };
    } else if (product.kind === "cosmetic") {
      meta = {};
    }
    addLine({
      key: safeRandomId(),
      product,
      name: product.name,
      quantity: optionTotals.lineQty,
      unitPrice: optionTotals.unit,
      discount: canDiscount ? option.discount : 0,
      vatPercent: product.vatPercent,
      tags: optionTotals.tags,
      note: option.note,
      modifierIds: product.kind === "menu" ? [...option.modifierIds] : [],
      meta,
    });
    setOption(null);
    setDrawer(null);
  }

  function changeQuantity(key: string, delta: number) {
    setCart((current) =>
      current
        .map((line) => {
          if (line.key !== key) return line;
          if (line.meta.sizePackId) return line;
          if (line.product.kind === "watch" || line.product.kind === "vehicle" || line.product.kind === "gold") {
            return line;
          }
          const quantity = Math.max(0, line.quantity + delta);
          if (quantity === 0) return null;
          return { ...line, quantity };
        })
        .filter((line): line is CartLine => line !== null),
    );
  }

  function removeLine(key: string) {
    setCart((current) => current.filter((line) => line.key !== key));
  }

  async function lookupBarcode(code: string) {
    const needle = code.trim();
    if (!needle) return;
    setBarcodeBusy(true);
    setError("");
    try {
      const local = catalog?.products.find(
        (product) =>
          product.barcode === needle ||
          product.sku === needle ||
          product.stockNumber === needle,
      );
      if (local) {
        handleProduct(local);
        setBarcode("");
        return;
      }
      const { ok, data } = await api<{
        matches?: { itemId: string; serialId?: string | null; itemName?: string }[];
      }>(`/api/barcodes/lookup?code=${encodeURIComponent(needle)}`);
      if (ok && data.matches?.length) {
        const match = data.matches[0];
        const product =
          catalog?.products.find((entry) => entry.id === match.serialId) ??
          catalog?.products.find((entry) => entry.id === match.itemId);
        if (product) {
          handleProduct(product);
          setBarcode("");
          return;
        }
      }
      notify("کالایی با این بارکد پیدا نشد.", "err");
    } catch {
      notify("خواندن بارکد انجام نشد.", "err");
    } finally {
      setBarcodeBusy(false);
    }
  }

  function addPackToCart() {
    if (!selectedPack || !packPreview || packConsignedMessage) return;
    const synthetic: PosProduct = {
      key: `pack-${selectedPack.id}-${safeRandomId()}`,
      id: selectedPack.id,
      name: packPreview.label,
      sku: null,
      price: selectedPack.priceRial,
      category: "بسته‌های سایزی",
      barcode: null,
      imageMediaId: null,
      imageUrl: null,
      kind: "stocked",
      hasOptions: false,
      quantity: String(selectedPack.available),
      unit: null,
      subUnit: null,
      conversionFactor: null,
      attributes: [],
      batches: [],
      modifierGroups: [],
      weight: null,
      warrantyMonths: null,
      stockNumber: null,
      sellableQuantity: null,
      consigned: false,
      vatPercent: defaultVatPercent,
    };
    addLine({
      key: safeRandomId(),
      product: synthetic,
      name: packPreview.label,
      quantity: 1,
      unitPrice: selectedPack.priceRial,
      discount: 0,
      vatPercent: defaultVatPercent,
      tags: [`بستهٔ سایزی · ${toPersianDigits(packQuantity)} بسته`],
      note: "",
      modifierIds: [],
      meta: { sizePackId: selectedPack.id, packQuantity },
    });
    setPackId("");
    setPackQty("1");
  }

  function addFromNormalForm() {    if (isServiceTrade) {
      const description = serviceDescription.trim();
      const priceValue = money.fromInput(Number(rial(servicePrice)));
      const quantity = Math.max(1, Math.min(999, Number(rial(serviceQty)) || 1));
      if (!description) {
        setError("شرح خدمت را بنویسید.");
        return;
      }
      if (priceValue <= 0) {
        setError("مبلغ خدمت را وارد کنید.");
        return;
      }
      const synthetic: PosProduct = {
        key: `service-${safeRandomId()}`,
        id: "",
        name: description,
        sku: null,
        price: priceValue,
        category: "خدمات",
        barcode: null,
        imageMediaId: null,
        imageUrl: null,
        kind: "service",
        hasOptions: false,
        quantity: null,
        unit: null,
        subUnit: null,
        conversionFactor: null,
        attributes: [],
        batches: [],
        modifierGroups: [],
        weight: null,
        warrantyMonths: null,
        stockNumber: null,
        sellableQuantity: null,
        consigned: false,
        vatPercent: defaultVatPercent,
      };
      addLine({
        key: safeRandomId(),
        product: synthetic,
        name: description,
        quantity,
        unitPrice: priceValue,
        discount: canDiscount ? money.fromInput(Number(rial(normalDiscount))) : 0,
        vatPercent: defaultVatPercent,
        tags: ["خدمت"],
        note: normalNote.trim(),
        modifierIds: [],
        meta: { description },
      });
      setServiceDescription("");
      setServicePrice("");
      setServiceQty("1");
      setNormalDiscount("");
      setNormalNote("");
      return;
    }

    if (!normalProduct) {
      setError("یک کالا انتخاب کنید.");
      return;
    }
    if (normalProduct.quantity !== null && Number(normalProduct.quantity) <= 0) {
      setError("این کالا موجود نیست.");
      return;
    }
    if (normalProduct.hasOptions || normalProduct.kind === "gold" || normalProduct.kind === "watch" || normalProduct.kind === "vehicle" || normalProduct.kind === "cosmetic") {
      openOption(normalProduct);
      return;
    }
    const maxAllowedQty =
      normalProduct.quantity !== null && Number(normalProduct.quantity) > 0
        ? Math.min(999, Math.floor(Number(normalProduct.quantity)))
        : 999;
    const quantity = Math.max(1, Math.min(maxAllowedQty, Number(rial(normalQty)) || 1));
    const priceValue = normalProduct.kind === "menu"
      ? normalProduct.price
      : normalPrice.trim()
        ? money.fromInput(Number(rial(normalPrice)))
        : normalProduct.price;
    if (priceValue <= 0) {
      setError("قیمت واحد باید بیشتر از صفر باشد.");
      return;
    }
    addLine({
      key: safeRandomId(),
      product: normalProduct,
      name: normalProduct.name,
      quantity,
      unitPrice: priceValue,
      discount: !canDiscount || normalProduct.kind === "menu" ? 0 : money.fromInput(Number(rial(normalDiscount))),
      vatPercent: normalProduct.kind === "menu" ? normalProduct.vatPercent : Number(rial(normalTax)) || normalProduct.vatPercent,
      tags: normalProduct.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`),
      note: normalNote.trim(),
      modifierIds: [],
      meta: {},
    });
    setNormalQty("1");
    setNormalDiscount("");
    setNormalNote("");
  }

  function ensureCustomerStep(intent: FlowIntent): boolean {
    if (shipping) {
      if (!customer || !customer.address) {
        setFlow({ intent, stage: "customer" });
        setDrawer("customer");
        return false;
      }
      if (!courierId) {
        setFlow({ intent, stage: "courier" });
        setDrawer("courier");
        return false;
      }
      return true;
    }
    if (uiSettings.requireCustomer && !customerConfirmed) {
      setFlow({ intent, stage: "customer" });
      setDrawer("customer");
      return false;
    }
    if (isCafe && orderType === "dine_in" && uiSettings.requireTable && !tableId) {
      setFlow({ intent, stage: "table" });
      setDrawer("table");
      return false;
    }
    return true;
  }

  function beginCheckout(intent: FlowIntent) {
    setError("");
    setSaleResult(null);
    if (cart.length === 0) {
      setError("فاکتور خالی است؛ ابتدا یک قلم اضافه کنید.");
      return;
    }
    if (intent === "settle" && !isCafe) {
      // A shop invoice is a settled document; there is no open-ticket stage.
      if (!payment.loaded) {
        setError("روش‌های دریافت وجه هنوز خوانده نشده‌اند.");
        return;
      }
      if (paymentMode === "single" && !selectedMethod) {
        setError("یک روش دریافت وجه انتخاب کنید.");
        return;
      }
    }
    if (intent === "settle" && isCafe && !selectedMethod) {
      setError("یک روش دریافت وجه انتخاب کنید.");
      return;
    }
    if (intent === "settle" && paymentMode === "single" && selectedMethod?.requiresReference && !paymentReference.trim()) {
      setError("برای این روش پرداخت، شماره پیگیری الزامی است.");
      return;
    }
    if (intent === "settle" && splitNeedsReference && !paymentReference.trim()) {
      setError("برای یکی از روش‌های پرداخت ترکیبی، شماره پیگیری الزامی است.");
      return;
    }
    if (intent === "settle" && paymentMode === "split") {
      const splitTotal = Object.values(splitInputs).reduce(
        (sum, value) => sum + money.fromInput(Number(rial(value))),
        0,
      );
      if (splitTotal !== totals.total) {
        setError("مجموع مبالغ روش‌های پرداخت با مبلغ فاکتور برابر نیست؛ تقسیم را دوباره باز کنید.");
        return;
      }
    }
    if (!ensureCustomerStep(intent)) return;
    void submitSale(intent, {});
  }

  function continueAfterCustomer(picked: Customer | null) {
    setCustomer(picked);
    setCustomerConfirmed(true);
    if (!flow) {
      setDrawer(null);
      return;
    }
    if (shipping) {
      if (!picked?.address) {
        setError("برای ارسال، مشتری باید نشانی تحویل داشته باشد. نشانی را ثبت کنید.");
        return;
      }
      if (!courierId) {
        setFlow({ intent: flow.intent, stage: "courier" });
        setDrawer("courier");
        return;
      }
      const intent = flow.intent;
      setFlow(null);
      setDrawer(null);
      void submitSale(intent, { customer: picked });
      return;
    }
    if (isCafe && orderType === "dine_in" && uiSettings.requireTable && !tableId) {
      setFlow({ intent: flow.intent, stage: "table" });
      setDrawer("table");
      return;
    }
    const intent = flow.intent;
    setFlow(null);
    setDrawer(null);
    void submitSale(intent, { customer: picked });
  }

  function continueAfterTable(picked: string) {
    setTableId(picked);
    if (!flow) {
      setDrawer(null);
      return;
    }
    const intent = flow.intent;
    setFlow(null);
    setDrawer(null);
    void submitSale(intent, { tableId: picked });
  }

  function continueAfterCourier(picked: string) {
    setCourierId(picked);
    if (!flow) {
      setDrawer(null);
      return;
    }
    const intent = flow.intent;
    setFlow(null);
    setDrawer(null);
    void submitSale(intent, { courierId: picked });
  }

  async function submitSale(
    intent: FlowIntent,
    overrides: { customer?: Customer | null; tableId?: string; courierId?: string },
  ) {
    if (busy) return;
    const saleCustomer = overrides.customer !== undefined ? overrides.customer : customer;
    const saleTable = overrides.tableId ?? tableId;
    const saleCourier = overrides.courierId ?? courierId;

    if (shipping) {
      if (!saleCustomer?.address) {
        setError("برای ارسال، نشانی تحویل مشتری الزامی است.");
        return;
      }
      if (!saleCourier) {
        setError("پیک ارسال را انتخاب کنید.");
        return;
      }
    }

    setBusy(true);
    setError("");
    setNotice("");
    if (!clientRequestIdRef.current) clientRequestIdRef.current = safeRandomId();
    const clientRequestId = clientRequestIdRef.current;

    try {
      if (isCafe) {
        const orderBody = {
          type: orderType,
          clientRequestId,
          tableId: orderType === "dine_in" ? saleTable || undefined : undefined,
          customerId: saleCustomer?.id ?? undefined,
          guestCount: orderType === "dine_in" ? guests : undefined,
          discount:
            canDiscount && totals.orderDiscount > 0
              ? {
                  type: orderDiscount.type,
                  value: orderDiscount.type === "percent" ? orderDiscount.value : totals.orderDiscount,
                }
              : undefined,
          note: note.trim() || undefined,
          items: cart.map((line) => ({
            menuItemId: line.product.id,
            quantity: line.quantity,
            modifiers: line.modifierIds.length ? line.modifierIds : undefined,
            note: line.note || undefined,
          })),
          delivery:
            orderType === "delivery"
              ? {
                  address: saleCustomer?.address ?? "",
                  phone: saleCustomer?.phone ?? undefined,
                  fee: 0,
                  courierId: saleCourier && saleCourier !== POSTAL_COURIER.id ? saleCourier : undefined,
                }
              : undefined,
        };
        const created = await apiOrQueue<{
          id?: string;
          orderNumber?: number;
          error?: string;
          totals?: { total: number };
        }>("/api/orders", { method: "POST", body: orderBody }, {
          type: "order.create",
          payload: orderBody as unknown as Record<string, unknown>,
          description: `سفارش ${ORDER_TYPE_LABELS[orderType]}`,
        });
        if (!created.ok) {
          setError(friendlyError(created.data.error));
          clientRequestIdRef.current = null;
          return;
        }
        if (created.queued) {
          setNotice(
            "ارتباط با سرور قطع است؛ سفارش در صف همگام‌سازی ثبت شد و پس از اتصال ارسال می‌شود.",
          );
          notify("سفارش در صف همگام‌سازی ثبت شد.");
          resetSale();
          return;
        }
        if (!created.data.id) {
          setError("سفارش ثبت نشد؛ دوباره تلاش کنید.");
          return;
        }
        if (intent === "settle") {
          const paid = await api<{ error?: string }>(`/api/orders/${created.data.id}/pay`, {
            method: "POST",
            body: JSON.stringify({
              payments: tenderBody("order"),
              customerId: saleCustomer?.id ?? undefined,
            }),
          });
          if (!paid.ok) {
            setError(
              `سفارش ${toPersianDigits(created.data.orderNumber ?? 0)} ثبت شد، اما دریافت وجه انجام نشد: ${friendlyError(
                paid.data.error,
              )}`,
            );
            setSaleResult({ number: created.data.orderNumber ?? null, url: "/accounting/orders" });
            resetSale();
            return;
          }
          printReceipt(created.data.id, "سفارش");
        }
        setSaleResult({
          number: created.data.orderNumber ?? null,
          url: "/accounting/orders",
        });
        notify(intent === "settle" ? "فاکتور ثبت و تسویه شد." : "سفارش باز ثبت شد.");
        resetSale();
        return;
      }

      const lines = buildRetailLines(cart, totals.orderDiscount);
      if (lines.length === 0) {
        setError("فاکتور خالی است.");
        return;
      }
      const body = {
        lines,
        tenders: tenderBody("retail"),
        customerId: saleCustomer?.id ?? undefined,
        note: note.trim() || undefined,
        clientRequestId,
        delivery: shipping
          ? {
              address: saleCustomer?.address ?? "",
              phone: saleCustomer?.phone ?? null,
              courierId: saleCourier && saleCourier !== POSTAL_COURIER.id ? saleCourier : null,
            }
          : undefined,
      };
      const created = await api<{
        invoice?: { orderNumber?: number; orderId?: string };
        error?: string;
      }>("/api/sales/invoices", { method: "POST", body: JSON.stringify(body) });
      if (!created.ok) {
        setError(friendlyError(created.data.error));
        // A 4xx means nothing committed, so the key may be dropped; a 409 or
        // 5xx/network cut leaves the outcome unknown and keeps it for a safe
        // retry that finds the committed invoice instead of settling twice.
        if (created.status >= 400 && created.status < 500 && created.status !== 409) {
          clientRequestIdRef.current = null;
        }
        return;
      }
      setSaleResult({
        number: created.data.invoice?.orderNumber ?? null,
        url: "/accounting/orders",
      });
      if (created.data.invoice?.orderId) printReceipt(created.data.invoice.orderId, "فاکتور");
      notify("فاکتور ثبت و تسویه شد.");
      resetSale();
    } catch {
      setError("ارتباط هنگام ثبت فاکتور قطع شد. وضعیت را از سفارش‌ها بررسی کنید.");
    } finally {
      setBusy(false);
    }
  }

  function printReceipt(orderId: string, label: string) {
    const requestId = `receipt:${orderId}`;
    const opensDrawer =
      paymentMode === "single"
        ? Boolean(selectedMethod?.opensDrawer)
        : methods.some((method) => {
            const input = splitInputs[method.id];
            return Boolean(method.opensDrawer && input && rial(input) > 0);
          });
    void printSaleReceipt(null, orderId, { requestId, automatic: true }).then((result) => {
      if (
        !result.ok &&
        !result.skipped &&
        !result.notificationsMuted &&
        result.error !== "printer_not_configured"
      ) {
        notify(`چاپ رسید ${label} انجام نشد؛ سند با موفقیت ثبت شده است.`, "err");
      }
      if (opensDrawer) {
        if (result.skipped) void kickDrawer(null);
        else if (result.supportsDrawer && result.printerId) void kickDrawer(result.printerId);
      }
    });
  }

  function buildRetailLines(lines: CartLine[], orderDiscountRial: number): Record<string, unknown>[] {
    const discounted = lines.filter((line) => line.product.kind !== "gold" && !line.meta.sizePackId);
    const bases = discounted.map((line) => lineTotals({
      unitPrice: line.unitPrice,
      quantity: line.quantity,
      discount: line.discount,
      vatPercent: line.vatPercent,
    }).net);
    const baseSum = bases.reduce((sum, value) => sum + value, 0);
    const safeOrderDiscount = Number.isFinite(orderDiscountRial) ? Math.max(0, Math.trunc(orderDiscountRial)) : 0;
    const cappedOrderDiscount = Math.min(baseSum, safeOrderDiscount);
    let allocated = 0;
    return lines.map((line) => {
      let extraDiscount = 0;
      if (line.product.kind !== "gold" && !line.meta.sizePackId && baseSum > 0 && cappedOrderDiscount > 0) {
        const index = discounted.indexOf(line);
        extraDiscount =
          index === discounted.length - 1
            ? cappedOrderDiscount - allocated
            : Math.round((cappedOrderDiscount * bases[index]) / baseSum);
        allocated += extraDiscount;
      }
      const discount = line.discount + Math.max(0, extraDiscount);
      if (line.meta.sizePackId) {
        return {
          kind: "size_pack",
          packId: line.meta.sizePackId,
          quantity: Number(line.meta.packQuantity ?? 1),
          vatPercent: line.vatPercent,
        };
      }
      switch (line.product.kind) {
        case "gold":
          return {
            kind: "gold",
            itemId: line.product.id,
            makingChargeType: (line.meta.makingChargeType as string) ?? "percent",
            makingChargeValue: Number(line.meta.makingChargeValue ?? 0),
            profitPercent: Number(line.meta.profitPercent ?? 0),
            vatPercent: line.vatPercent,
          };
        case "watch":
          return {
            kind: "watch",
            serialId: line.product.id,
            price: line.unitPrice,
            discount,
            vatPercent: line.vatPercent,
            warrantyMonths: Number(line.meta.warrantyMonths ?? 0),
          };
        case "vehicle":
          return {
            kind: "vehicle",
            serialId: line.product.id,
            price: line.unitPrice,
            discount,
            vatPercent: line.vatPercent,
          };
        case "cosmetic":
          return {
            kind: "cosmetic",
            itemId: line.product.id,
            quantity: String(line.quantity),
            unitPrice: line.unitPrice,
            discount,
            vatPercent: line.vatPercent,
          };
        case "accessory":
          return {
            kind: "accessory",
            itemId: line.product.id,
            quantity: String(line.quantity),
            unitPrice: line.unitPrice,
            discount,
            vatPercent: line.vatPercent,
          };
        case "service":
          return {
            kind: "service",
            description: line.name,
            quantity: String(line.quantity),
            unitPrice: line.unitPrice,
            discount,
            vatPercent: line.vatPercent,
          };
        default:
          return {
            kind: "stocked",
            itemId: line.product.id,
            quantity: String(line.quantity),
            unitPrice: line.unitPrice,
            discount,
            vatPercent: line.vatPercent,
          };
      }
    });
  }

  function tenderBody(kind: "order" | "retail"): Record<string, unknown>[] {
    const activeMethods = methods.filter((method) => method.isActive !== false);
    if (paymentMode === "single") {
      const method = selectedMethod ?? activeMethods[0];
      if (!method) return [];
      if (kind === "order") {
        return [{ methodId: method.id, reference: paymentReference.trim() || undefined }];
      }
      const settlement = method.settlement === "cash" ? "cash" : method.settlement === "credit" ? "credit" : "bank";
      return [
        {
          method: settlement,
          paymentMethodId: method.id,
          reference: paymentReference.trim() || undefined,
        },
      ];
    }
    const rows: Record<string, unknown>[] = [];
    for (const method of activeMethods) {
      const input = splitInputs[method.id];
      if (!input || rial(input) <= 0) continue;
      const amount = money.fromInput(Number(rial(input)));
      if (kind === "order") {
        rows.push({ methodId: method.id, amount, reference: paymentReference.trim() || undefined });
      } else {
        const settlement = method.settlement === "cash" ? "cash" : method.settlement === "credit" ? "credit" : "bank";
        rows.push({
          method: settlement,
          paymentMethodId: method.id,
          amount,
          reference: paymentReference.trim() || undefined,
        });
      }
    }
    return rows;
  }

  async function quickCreateCustomer() {
    const name = quickName.trim();
    if (!name) {
      setError("نام مشتری را بنویسید.");
      return;
    }
    setQuickBusy(true);
    setError("");
    try {
      const { ok, data } = await api<{ customer?: Record<string, unknown>; error?: string }>("/api/parties", {
        method: "POST",
        body: JSON.stringify({
          name,
          phone: quickPhone.trim() || undefined,
          address: quickAddress.trim() || undefined,
        }),
      });
      if (!ok || !data.customer) {
        setError(friendlyError(data.error));
        return;
      }
      const created = parseCustomer(data.customer);
      setQuickName("");
      setQuickPhone("");
      setQuickAddress("");
      continueAfterCustomer(created);
    } catch {
      setError("ثبت مشتری جدید انجام نشد.");
    } finally {
      setQuickBusy(false);
    }
  }

  async function saveAddress() {
    if (!customer || !addressDraft.trim()) return;
    setAddressBusy(true);
    try {
      const { ok } = await api(`/api/parties/${customer.id}`, {
        method: "PUT",
        body: JSON.stringify({ address: addressDraft.trim() }),
      });
      if (!ok) {
        setError("ثبت نشانی مشتری انجام نشد.");
        return;
      }
      const updated = { ...customer, address: addressDraft.trim() };
      setAddressDraft("");
      continueAfterCustomer(updated);
    } catch {
      setError("ثبت نشانی مشتری انجام نشد.");
    } finally {
      setAddressBusy(false);
    }
  }

  function openCart() {
    if (cartAsDrawer) setCartDrawerOpen(true);
  }

  const businessLabel = business.name || "شعبه مرکزی";
  const today = formatJalali(new Date());

  return (
    <div className="v18-surface-root">
      <div
        className={`v18-page-content ${styles.page} ${fullscreen ? styles.pageFullscreen : ""}`}
        data-cart-open={fullscreen && cartDrawerOpen ? "true" : undefined}
      >
      {fullscreen ? (
        <div className={styles.fullscreenBar}>
          <V18Button size="sm" icon={Minimize2Icon} onClick={() => setFullscreen(false)}>
            خروج از تمام‌صفحه
          </V18Button>
          <span className={styles.fullscreenBrand}>
            <span className={styles.liveDot} aria-hidden="true" />
            {businessLabel}
          </span>
          <V18Button variant="primary" size="sm" icon={ShoppingCartIcon} onClick={() => setCartDrawerOpen(true)}>
            سبد سفارش ({toPersianDigits(totals.count)} قلم · <PosMoney amount={totals.total} />)
          </V18Button>
        </div>
      ) : null}

      <header className={styles.command}>
        <div className={styles.commandTop}>
          <div className={styles.commandTitle}>
            <h1>صندوق فروش</h1>
            <span className={styles.syncPill}>
              <span className={styles.liveDot} aria-hidden="true" />
              همگام · {businessLabel}
            </span>
          </div>
          <div className={styles.commandActions}>
            <V18Button size="sm" icon={fullscreen ? Minimize2Icon : Maximize2Icon} onClick={() => setFullscreen((value) => !value)}>
              {fullscreen ? "بازگشت به نمای عادی" : "تمام‌صفحه لمسی"}
            </V18Button>
            <Link className="v18-btn is-sm" href="/accounting/orders">
              <ReceiptTextIcon size={14} aria-hidden="true" />
              سفارش‌ها
            </Link>
            <V18Button size="sm" icon={RefreshCwIcon} busy={loading} onClick={() => void load()}>
              به‌روزرسانی
            </V18Button>
            <Link className="v18-btn is-sm" href="/knowledge">
              <BookOpenIcon size={14} aria-hidden="true" />
              آموزش
            </Link>
          </div>
        </div>

        <div className={styles.commandBottom}>
          <div className={styles.modeBar}>
            <span className={styles.modeLabel}>حالت نمایش:</span>
            <div className={styles.segControl} role="group" aria-label="انتخاب حالت نمایش صندوق" data-tour-id="pos.invoice-mode">
              <button
                type="button"
                className={`${styles.segBtn} ${mode === "easy" ? styles.segActive : ""}`}
                aria-pressed={mode === "easy"}
                onClick={() => setMode("easy")}
              >
                <Grid2X2Icon size={13} aria-hidden="true" />
                ساده (کارت محصول)
              </button>
              <button
                type="button"
                className={`${styles.segBtn} ${mode === "normal" ? styles.segActive : ""}`}
                aria-pressed={mode === "normal"}
                onClick={() => setMode("normal")}
              >
                <ClipboardListIcon size={13} aria-hidden="true" />
                عادی (فرم فاکتور)
              </button>
            </div>
          </div>
          <div className={styles.readouts}>
            <V18Pill>{today}</V18Pill>
            <V18Pill>واحد: {money.unitLabel}</V18Pill>
          </div>
        </div>
      </header>

      {loadError ? <V18Alert tone="danger" title="فهرست فروش خوانده نشد" action={<V18Button size="sm" onClick={() => void load()}>تلاش دوباره</V18Button>}>{loadError}</V18Alert> : null}
      {saleResult ? (
        <div className={styles.resultBanner}>
          <CheckIcon size={16} aria-hidden="true" />
          <span>
            فاکتور {saleResult.number ? `#${toPersianDigits(saleResult.number)}` : ""} با موفقیت ثبت شد.
          </span>
          <Link className="v18-btn is-sm" href={saleResult.url}>
            دیدن در سفارش‌ها
          </Link>
          <V18Button size="sm" variant="ghost" onClick={() => setSaleResult(null)}>
            بستن
          </V18Button>
        </div>
      ) : null}
      {error ? <V18Alert tone="danger" title="ثبت فاکتور انجام نشد">{error}</V18Alert> : null}
      {notice ? <V18Alert tone="positive" title={notice} /> : null}
      {payment.error ? <V18Alert tone="warn" title="روش‌های دریافت وجه خوانده نشد">{payment.error.message}</V18Alert> : null}

      <div className={`${styles.workspace} ${cartAsDrawer ? styles.workspaceDrawer : ""}`}>
        <div className={styles.posMain}>
          {mode === "easy" ? (
            <section className={styles.easy} aria-label="حالت کارت محصول">
              <div className={styles.catalogToolbar}>
                <div className={styles.searchWrap}>
                  <SearchIcon size={14} aria-hidden="true" />
                  <input
                    ref={searchRef}
                    data-tour-id="pos.search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="جستجوی سریع نام کالا یا کد..."
                    aria-label="جستجوی محصول"
                    autoComplete="off"
                  />
                  <kbd className="v18-kbd">/</kbd>
                </div>
                <div className={styles.catPills} role="tablist" aria-label="دسته‌بندی محصولات" data-tour-id="pos.categories">
                  {["همه", ...(catalog?.categories ?? [])].map((name) => (
                    <button
                      key={name}
                      type="button"
                      role="tab"
                      aria-selected={category === name}
                      className={`${styles.catPill} ${category === name ? styles.catActive : ""}`}
                      onClick={() => setCategory(name)}
                    >
                      {name}
                    </button>
                  ))}
                </div>
              </div>

              {loading ? (
                <div className={styles.skeletonGrid} aria-label="در حال خواندن محصولات">
                  {[0, 1, 2, 3, 4, 5].map((row) => (
                    <div key={row} className={styles.skeletonCard} />
                  ))}
                </div>
              ) : filtered.length === 0 ? (
                <div className={styles.emptyPanel}>
                  <PackageIcon size={22} aria-hidden="true" />
                  <strong>
                    {isServiceTrade
                      ? "این کسب‌وکار کالای انبارش ندارد"
                      : unavailableMatch?.reason === "no_serial_unit"
                        ? "این مدل هنوز دستگاه سریال‌دار آمادهٔ فروش ندارد"
                        : unavailableMatch?.reason === "out_of_stock"
                          ? "این کالا در انبار موجود نیست"
                          : "کالایی با این جستجو پیدا نشد"}
                  </strong>
                  <span>
                    {isServiceTrade ? (
                      "از حالت «عادی (فرم فاکتور)» صورتحساب خدمت را ثبت کنید."
                    ) : unavailableMatch ? (
                      <>
                        {unavailableMatch.reason === "no_serial_unit"
                          ? "برای فروش، ابتدا دستگاه سریال‌دار مدل را در عملیات ساعت ثبت کنید."
                          : "پس از ورود موجودی به انبار، این کالا در صندوق قابل فروش می‌شود."}{" "}
                        <Link href="/accounting/watch" className={styles.priceFieldLink}>
                          عملیات ساعت · ثبت دستگاه
                        </Link>
                      </>
                    ) : (
                      "عبارت جستجو یا دسته‌بندی را تغییر دهید."
                    )}
                  </span>
                </div>
              ) : (
                <div className={styles.productGrid} aria-label="فهرست محصولات" data-tour-id="pos.products">
                  {filtered.map((product) => (
                    <ProductCard
                      key={product.key}
                      product={product}
                      quantity={cartQtyByProduct.get(product.key) ?? 0}
                      money={money}
                      disabled={product.quantity !== null && Number(product.quantity) <= 0}
                      onPick={() => handleProduct(product)}
                    />
                  ))}
                </div>
              )}
            </section>
          ) : (
            <section className={styles.normal} aria-label="حالت فرم فاکتور">
              <div className={styles.panel}>
                <div className={styles.panelHead}>
                  <div>
                    <h2>افزودن قلم به فاکتور</h2>
                    <p>ثبت ساختاری با بارکدخوان، انتخاب کالا و ویژگی‌های تخصصی صنف</p>
                  </div>
                  {industry === "jewelry" && catalog?.goldPricePerGram ? (
                    <V18Pill tone="warn">نرخ هر گرم ۱۸ عیار: <PosMoney amount={catalog.goldPricePerGram} /></V18Pill>
                  ) : null}
                </div>

                <div className={styles.barcodeStrip} data-tour-id="pos.invoice-barcode">
                  <div className={styles.barcodeWrap}>
                    <BarcodeIcon size={16} aria-hidden="true" />
                    <input
                      ref={barcodeRef}
                      value={barcode}
                      onChange={(event) => setBarcode(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void lookupBarcode(barcode);
                        }
                      }}
                      placeholder="اسکن بارکد یا وارد کردن کد کالا..."
                      aria-label="بارکد کالا"
                      autoComplete="off"
                    />
                  </div>
                  <V18Button size="sm" variant="soft" busy={barcodeBusy} onClick={() => void lookupBarcode(barcode)}>
                    ثبت بارکد
                  </V18Button>
                  <V18Button size="sm" icon={CameraIcon} onClick={() => setScannerOpen(true)}>
                    دوربین
                  </V18Button>
                </div>

                <div className={styles.normalBody}>
                  {isServiceTrade ? (
                    <>
                      <V18Field label="شرح خدمت" htmlFor="p19-service-description">
                        <input
                          id="p19-service-description"
                          className="v18-input"
                          value={serviceDescription}
                          onChange={(event) => setServiceDescription(event.target.value)}
                          placeholder="مثلاً: طراحی پلان طبقه همکف یا مدیریت کمپین شهریور"
                        />
                      </V18Field>
                      <div className={styles.formGrid3}>
                        <V18Field label="تعداد" htmlFor="p19-service-qty">
                          <PosQtyStepper id="p19-service-qty" value={serviceQty} max={999} onChange={setServiceQty} />
                        </V18Field>
                        <V18Field label={`مبلغ واحد (${money.unitLabel})`} htmlFor="p19-service-price">
                          <PersianNumberInput id="p19-service-price" className="v18-input" inputMode="numeric" value={servicePrice} onChange={(event) => setServicePrice(event.target.value)} />
                        </V18Field>
                        <V18Field label={`تخفیف ردیف (${money.unitLabel})`} htmlFor="p19-service-discount">
                          <PersianNumberInput id="p19-service-discount" className="v18-input" inputMode="numeric" value={canDiscount ? normalDiscount : ""} disabled={!canDiscount} onChange={(event) => { if (canDiscount) setNormalDiscount(event.target.value); }} />
                        </V18Field>
                      </div>
                      <V18Field label="توضیح ردیف (اختیاری)" htmlFor="p19-service-note">
                        <input id="p19-service-note" className="v18-input" value={normalNote} onChange={(event) => setNormalNote(event.target.value)} />
                      </V18Field>
                    </>
                  ) : (
                    <>
                      {(() => {
                        const isUniqueUnit =
                          normalProduct?.kind === "gold" ||
                          normalProduct?.kind === "watch" ||
                          normalProduct?.kind === "vehicle";
                        const normalMaxQty = isUniqueUnit
                          ? 1
                          : normalProduct?.quantity !== null && normalProduct?.quantity !== undefined && Number(normalProduct.quantity) > 0
                            ? Math.min(999, Math.floor(Number(normalProduct.quantity)))
                            : 999;
                        const isPriceLocked =
                          normalProduct?.kind === "menu" ||
                          normalProduct?.kind === "gold" ||
                          normalProduct?.kind === "watch" ||
                          normalProduct?.kind === "vehicle";
                        const canOpenPriceList = !isCafe && !isServiceTrade;
                        return (
                      <div className={styles.formGrid4}>
                        <div className={styles.span2}>
                          <V18Field label="جستجو و انتخاب کالا" htmlFor="p19-normal-product">
                            <div data-tour-id="pos.invoice-items">
                            <SearchableSelect
                              id="p19-normal-product"
                              className={styles.productPickerTrigger}
                              contentClassName={`v18-popover ${styles.productPickerPopover}`}
                              value={normalProductKey}
                              onChange={(value) => {
                                setNormalProductKey(value);
                                setNormalQty("1");
                                const selected = catalog?.products.find((product) => product.key === value);
                                setNormalPrice(selected?.price ? String(money.toInput(selected.price)) : "");
                                setNormalTax(selected ? String(selected.vatPercent) : "");
                              }}
                              options={productOptions}
                              placeholder="یک کالا انتخاب کنید…"
                              searchPlaceholder="نام، کد یا بارکد…"
                              emptyText={unavailableEmptyText}
                              onQueryChange={setPickerQuery}
                              ariaLabel={normalPickerAria}
                            />
                            </div>
                          </V18Field>
                        </div>
                        <V18Field label="تعداد" htmlFor="p19-normal-qty">
                          <PosQtyStepper
                            id="p19-normal-qty"
                            value={isUniqueUnit ? "1" : normalQty}
                            max={normalMaxQty}
                            disabled={isUniqueUnit}
                            onChange={setNormalQty}
                          />
                        </V18Field>
                        <V18Field
                          label={
                            isPriceLocked
                              ? `قیمت واحد (${money.unitLabel})`
                              : `قیمت این فروش (${money.unitLabel})`
                          }
                          htmlFor="p19-normal-price"
                        >
                          <div className={styles.priceInputWrap}>
                            <PersianNumberInput
                              id="p19-normal-price"
                              className={isPriceLocked ? `v18-input ${styles.inputReadOnly}` : "v18-input"}
                              inputMode="numeric"
                              value={normalPrice}
                              readOnly={isPriceLocked}
                              aria-describedby="p19-normal-price-hint"
                              placeholder={
                                normalProduct?.kind === "gold"
                                  ? "محاسبهٔ لحظه‌ای"
                                  : normalProduct?.kind === "watch" && !normalProduct.price
                                    ? "در پنجرهٔ افزودن"
                                    : "۰"
                              }
                              onChange={(event) => {
                                if (!isPriceLocked) setNormalPrice(event.target.value);
                              }}
                            />
                            {isPriceLocked ? (
                              <LockIcon size={14} className={styles.priceLockIcon} aria-hidden="true" />
                            ) : null}
                          </div>
                          <span id="p19-normal-price-hint" className={styles.priceFieldHint}>
                            {normalProduct?.kind === "menu" ? (
                              "قیمت منو ثابت است و از بخش منو تغییر می‌کند."
                            ) : normalProduct?.kind === "gold" ? (
                              "قیمت طلا لحظه‌ای بر اساس وزن، عیار و نرخ روز محاسبه می‌شود."
                            ) : normalProduct?.kind === "watch" ? (
                              <>
                                {normalProduct.price > 0
                                  ? "قیمت مدل ثبت شده؛ امکان تغییر برای همین فروش در پنجرهٔ افزودن هست."
                                  : "قیمت ثبت‌نشده؛ هنگام افزودن وارد کنید یا در لیست قیمت ثبت کنید."}
                                {canOpenPriceList ? (
                                  <Link href={accountingProductsHref("prices")} className={styles.priceFieldLink}>
                                    لیست قیمت
                                  </Link>
                                ) : null}
                              </>
                            ) : normalProduct?.kind === "vehicle" ? (
                              "قیمت خودرو از بخش قیمت خودروها تنظیم می‌شود."
                            ) : normalProduct ? (
                              <>
                                {normalProduct.price > 0
                                  ? `قیمت ثبت‌شده: ${money.format(normalProduct.price)} · تغییر اینجا فقط برای همین فروش است.`
                                  : "قیمت ثبت‌نشده؛ برای همین فروش وارد کنید."}
                                {canOpenPriceList ? (
                                  <Link href={accountingProductsHref("prices")} className={styles.priceFieldLink}>
                                    تغییر در لیست قیمت
                                  </Link>
                                ) : null}
                              </>
                            ) : (
                              "با انتخاب کالا، قیمت ثبت‌شده نمایش داده می‌شود."
                            )}
                          </span>
                        </V18Field>
                      </div>
                        );
                      })()}
                      <div className={styles.formGrid3}>
                        <V18Field label={`تخفیف ردیف (${money.unitLabel})`} htmlFor="p19-normal-discount">
                          <PersianNumberInput id="p19-normal-discount" className="v18-input" inputMode="numeric" value={canDiscount ? normalDiscount : ""} disabled={isCafe || !canDiscount} onChange={(event) => setNormalDiscount(event.target.value)} />
                        </V18Field>
                        <V18Field label="درصد مالیات" htmlFor="p19-normal-tax">
                          <PersianNumberInput id="p19-normal-tax" className="v18-input" inputMode="numeric" value={normalTax} readOnly={normalProduct?.kind === "menu"} onChange={(event) => setNormalTax(event.target.value)} />
                        </V18Field>
                        <V18Field label="توضیح ردیف (اختیاری)" htmlFor="p19-normal-note">
                          <input id="p19-normal-note" className="v18-input" value={normalNote} onChange={(event) => setNormalNote(event.target.value)} placeholder="بسته‌بندی هدیه یا یادداشت فنی" />
                        </V18Field>
                      </div>

                      {normalProduct?.kind === "gold" ? (
                        <div className={styles.extGold}>
                          <strong>محاسبه‌گر تخصصی طلا و جواهر</strong>
                          <span>
                            وزن {toPersianDigits(normalProduct.weight?.netWeight ?? "۰")} گرم · عیار{" "}
                            {toPersianDigits(normalProduct.weight?.purity ?? "۱۸")} · قیمت لحظه‌ای سرور پس از ثبت اعمال می‌شود.
                          </span>
                        </div>
                      ) : null}
                      {normalProduct?.kind === "cosmetic" && normalProduct.batches.length ? (
                        <div className={styles.extBox}>
                          <strong>بچ و تاریخ انقضای شمسی</strong>
                          <div className={styles.batchList}>
                            {normalProduct.batches.map((batch) => (
                              <span key={batch.id} className={styles.batchItem}>
                                <bdi dir="ltr">{toPersianDigits(batch.batchNumber)}</bdi>
                                <span>{batch.expiryDate ? formatJalali(batch.expiryDate, { withMonthName: true }) : "بدون تاریخ"}</span>
                                <span>موجودی {toPersianDigits(batch.quantity)}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {normalProduct?.kind === "watch" ? (
                        <div className={styles.extBox}>
                          <strong>شماره سریال و گارانتی اصالت</strong>
                          <span>
                            سریال <bdi dir="ltr">{toPersianDigits(normalProduct.sku ?? "")}</bdi> · گارانتی{" "}
                            {toPersianDigits(normalProduct.warrantyMonths ?? 0)} ماهه
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}

                  <div className={styles.normalActions}>
                    <span className={styles.previewTotal}>
                      مبلغ نهایی ردیف:{" "}
                      <strong>
                        <PosMoney
                          amount={
                            lineTotals({
                              unitPrice: isServiceTrade
                                ? money.fromInput(Number(rial(servicePrice)))
                                : normalPrice.trim()
                                  ? money.fromInput(Number(rial(normalPrice)))
                                  : normalProduct?.price ?? 0,
                              quantity: Math.max(1, Number(rial(isServiceTrade ? serviceQty : normalQty)) || 1),
                              discount: canDiscount ? money.fromInput(Number(rial(normalDiscount))) : 0,
                              vatPercent: isServiceTrade
                                ? defaultVatPercent
                                : Number(rial(normalTax)) || normalProduct?.vatPercent || 0,
                            }).total
                          }
                        />
                      </strong>
                    </span>
                    <V18Button variant="primary" icon={PlusIcon} onClick={addFromNormalForm}>
                      {isServiceTrade ? "افزودن خدمت به فاکتور" : "افزودن به فاکتور"}
                    </V18Button>
                  </div>
                </div>
              </div>

              {industry === "fashion_apparel" && packs.length > 0 ? (
                <div className={styles.panel}>
                  <div className={styles.panelHead}>
                    <div>
                      <h2>فروش بستهٔ سایزی</h2>
                      <p>هر بسته همان تنوع‌ها را از انبار کم می‌کند؛ قیمت، قیمت عمدهٔ ثبت‌شدهٔ بسته است.</p>
                    </div>
                    <V18Pill>{toPersianDigits(packs.length)} بسته فعال</V18Pill>
                  </div>
                  <div className={styles.normalBody}>
                    <div className={styles.formGrid2}>
                      <V18Field label="بسته" htmlFor="p19-pack-select">
                        <SearchableSelect
                          value={packId}
                          onChange={setPackId}
                          ariaLabel={packPickerAria}
                          options={packOptions}
                          placeholder="یک بسته انتخاب کنید…"
                        />
                      </V18Field>
                      <V18Field label="تعداد بسته" htmlFor="p19-pack-qty">
                        <PersianNumberInput
                          id="p19-pack-qty"
                          className="v18-input"
                          inputMode="numeric"
                          value={packQty}
                          onChange={(event) => setPackQty(event.target.value)}
                          disabled={!selectedPack}
                        />
                      </V18Field>
                    </div>
                    {selectedPack && (packConsignedMessage || !packPreview) ? (
                      <p className={styles.warnBanner} role="alert">
                        {packConsignedMessage ??
                          (selectedPack.available < 1
                            ? `موجودی برای بستهٔ «${selectedPack.name}» کافی نیست.`
                            : `حداکثر ${toPersianDigits(String(selectedPack.available))} بسته قابل فروش است.`)}
                      </p>
                    ) : null}
                    {packPreview ? (
                      <p className={styles.mutedLine}>
                        خالص {money.format(packPreview.net)} · مالیات {money.format(packPreview.vat)} —{" "}
                        <strong><PosMoney amount={packPreview.total} /></strong>
                      </p>
                    ) : null}
                    <div className={styles.normalActions}>
                      <span className={styles.mutedLine}>بسته‌های دارای کالای امانی قابل فروش نیستند.</span>
                      <V18Button
                        variant="primary"
                        icon={PlusIcon}
                        disabled={!packPreview || Boolean(packConsignedMessage)}
                        onClick={addPackToCart}
                      >
                        افزودن بسته به فاکتور
                      </V18Button>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className={styles.panel} data-tour-id="pos.invoice-lines">
                <div className={styles.panelHead}>
                  <div>
                    <h2>اقلام ثبت‌شده در فاکتور جاری</h2>
                    <p>هر تغییر در تعداد یا ویژگی‌ها بلافاصله در پنل سفارش همگام می‌شود</p>
                  </div>
                  <V18Pill>{toPersianDigits(cart.length)} ردیف</V18Pill>
                </div>
                <CartLineTable lines={cart} money={money} onChangeQuantity={changeQuantity} onRemove={removeLine} />
              </div>
            </section>
          )}
        </div>

        <CartPanel
          cartAsDrawer={cartAsDrawer}
          open={cartDrawerOpen}
          onClose={() => setCartDrawerOpen(false)}
          isCafe={isCafe}
          allowDineIn={allowDineIn}
          allowDelivery={allowDelivery}
          orderType={orderType}
          setOrderType={setOrderType}
          deliveryMode={deliveryMode}
          setDeliveryMode={setDeliveryMode}
          customer={customer}
          address={customer?.address ?? null}
          openCustomer={() => {
            setFlow(null);
            setDrawer("customer");
          }}
          shipping={shipping}
          courier={selectedCourier}
          openCourier={() => {
            setFlow(null);
            setDrawer("courier");
          }}
          canManageDelivery={canManageDelivery}
          selectedTable={selectedTable}
          openTable={() => {
            setFlow(null);
            setDrawer("table");
          }}
          guests={guests}
          setGuests={setGuests}
          cart={cart}
          totals={totals}
          orderDiscount={orderDiscount}
          setOrderDiscount={discountAllowed ? setOrderDiscount : () => undefined}
          manualOpen={manualDiscountOpen}
          setManualOpen={setManualDiscountOpen}
          manualKind={manualDiscountKind}
          setManualKind={setManualDiscountKind}
          manualText={manualDiscountText}
          setManualText={setManualDiscountText}
          canDiscount={discountAllowed}
          discountPresets={discountPresets}
          onChangeQuantity={changeQuantity}
          onRemove={removeLine}
          onClear={() => {
            setCart([]);
            setOrderDiscount({ type: "percent", value: 0 });
            setManualDiscountOpen(false);
            setManualDiscountText("");
          }}
          paymentMode={paymentMode}
          setPaymentMode={(next) => {
            if (next === "split") {
              setSplitInputs({});
              setDrawer("split");
              return;
            }
            setPaymentMode("single");
          }}
          quickMethods={quickMethods}
          selectedMethodId={selectedMethodId}
          setSelectedMethodId={(id) => {
            setSelectedMethodId(id);
            setPaymentMode("single");
          }}
          reference={paymentReference}
          setReference={setPaymentReference}
          methodNeedsReference={Boolean(selectedMethod?.requiresReference) || splitNeedsReference}
          busy={busy}
          onCheckout={() => beginCheckout("settle")}
          onOpenOrder={() => beginCheckout("open")}
          canOpenOrder={isCafe}
          money={money}
        />
      </div>

      {cartAsDrawer && cart.length > 0 ? (
        <button type="button" className={styles.mobileCartBar} onClick={openCart}>
          <span className={styles.mobileCartIcon}>
            <ShoppingCartIcon size={17} aria-hidden="true" />
            <b>{toPersianDigits(totals.count)}</b>
          </span>
          <span>سبد سفارش</span>
          <strong>
            <PosMoney amount={totals.total} />
          </strong>
          <ChevronLeftIcon size={16} aria-hidden="true" />
        </button>
      ) : null}

      {cartAsDrawer && cartDrawerOpen ? (
        <div className={styles.cartBackdrop} onMouseDown={() => setCartDrawerOpen(false)} aria-hidden="true" />
      ) : null}

      <V18SlideOver
        open={drawer === "customer"}
        onClose={() => {
          setDrawer(null);
          setFlow(null);
        }}
        title="مشتری سفارش"
        eyebrow="جستجو در مشتریان یا ثبت سریع"
        footer={
          <>
            <V18Button
              variant="soft"
              disabled={shipping}
              onClick={() => continueAfterCustomer(null)}
              title={shipping ? "برای ارسال، مشتری دارای نشانی الزامی است." : undefined}
            >
              ادامه با مشتری مهمان
            </V18Button>
            <div className={styles.drawerFootGroup}>
              {flow?.stage === "customer" ? (
                <V18Pill tone="positive">مرحله ۱ از ۲</V18Pill>
              ) : null}
              <V18Button variant="ghost" onClick={() => { setDrawer(null); setFlow(null); }}>
                انصراف
              </V18Button>
            </div>
          </>
        }
      >
        {flow?.stage === "customer" ? (
          <div className={styles.flowBar}>
            <div className={styles.flowHead}>
              <span>{shipping ? "مرحله ۱ از ۲ · انتخاب مشتری و نشانی" : "مرحله ۱ از ۲ · انتخاب مشتری"}</span>
              <span>{shipping ? "گام بعد: انتخاب پیک" : isCafe && orderType === "dine_in" ? "گام بعد: انتخاب میز" : "ادامه به ثبت نهایی"}</span>
            </div>
            <div className={styles.flowTrack}>
              <span style={{ width: "50%" }} />
            </div>
          </div>
        ) : null}
        {shipping ? (
          <div className={styles.warnBanner}>برای سفارش ارسالی، انتخاب مشتری دارای نشانی یا ثبت مشتری جدید الزامی است.</div>
        ) : null}

        <div className={styles.quickCustomer}>
          <h3>ثبت سریع مشتری جدید</h3>
          <div className={styles.formGrid2}>
            <V18Field label="نام مشتری" htmlFor="p19-quick-name">
              <input id="p19-quick-name" className="v18-input" value={quickName} onChange={(event) => setQuickName(event.target.value)} />
            </V18Field>
            <V18Field label="شماره تماس" htmlFor="p19-quick-phone">
              <input id="p19-quick-phone" className="v18-input" value={quickPhone} onChange={(event) => setQuickPhone(event.target.value)} inputMode="tel" />
            </V18Field>
          </div>
          <V18Field label="نشانی تحویل" htmlFor="p19-quick-address">
            <input id="p19-quick-address" className="v18-input" value={quickAddress} onChange={(event) => setQuickAddress(event.target.value)} placeholder="مثلاً: تهران، ولیعصر، کوچه نیلوفر، پلاک ۲۴" />
          </V18Field>
          <V18Button variant="primary" size="sm" icon={PlusIcon} busy={quickBusy} onClick={() => void quickCreateCustomer()}>
            ثبت و انتخاب روی سفارش
          </V18Button>
        </div>

        <div className={styles.searchWrap}>
          <SearchIcon size={14} aria-hidden="true" />
          <input
            value={customerQuery}
            onChange={(event) => setCustomerQuery(event.target.value)}
            placeholder="جستجو بر اساس نام یا شماره تماس..."
            aria-label="جستجوی مشتری"
            autoComplete="off"
          />
        </div>

        <div className={styles.customerList}>
          {customerLoading ? (
            <div style={{ display: "grid", gap: 6 }} aria-label="در حال خواندن مشتریان">
              {[0, 1, 2].map((row) => (
                <V18Skeleton key={row} style={{ height: 54 }} />
              ))}
            </div>
          ) : null}
          {!customerLoading && customerResults.length === 0 ? (
            <div className={styles.mutedLine}>مشتری‌ای با این جستجو پیدا نشد.</div>
          ) : null}
          {customerResults.map((result) => (
            <button
              key={result.id}
              type="button"
              className={`${styles.customerItem} ${customer?.id === result.id ? styles.customerActive : ""}`}
              onClick={() => continueAfterCustomer(result)}
            >
              <span className={styles.customerAvatar} aria-hidden="true">
                <UserIcon size={15} />
              </span>
              <span className={styles.customerCopy}>
                <strong>{result.name}</strong>
                <small dir="ltr">{toPersianDigits(result.phone ?? "—")}</small>
                <span>{result.address ?? "نشانی ثبت نشده"}</span>
              </span>
              {result.balance ? (
                <span className={styles.customerBadge}>بدهی {money.format(result.balance)}</span>
              ) : result.storeCredit ? (
                <span className={styles.customerBadge}>اعتبار {money.format(result.storeCredit)}</span>
              ) : null}
            </button>
          ))}
        </div>

        {customer ? (
          <div className={styles.selectedCustomer}>
            <div>
              <small>مشتری انتخاب‌شده</small>
              <strong>{customer.name}</strong>
              <span>{customer.address ?? "نشانی ثبت نشده"}</span>
            </div>
            {!customer.address ? (
              <div className={styles.addressFix}>
                <input
                  className="v18-input"
                  value={addressDraft}
                  onChange={(event) => setAddressDraft(event.target.value)}
                  placeholder="نشانی تحویل"
                  disabled={!canManageCustomers}
                />
                <V18Button size="sm" busy={addressBusy} disabled={!canManageCustomers || !addressDraft.trim()} onClick={() => void saveAddress().catch(() => undefined)}>
                  ثبت نشانی
                </V18Button>
                {!canManageCustomers ? <small>برای ثبت نشانی، مجوز مدیریت اشخاص لازم است.</small> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </V18SlideOver>

      <V18SlideOver
        open={drawer === "table"}
        onClose={() => { setDrawer(null); setFlow(null); }}
        title="انتخاب میز"
        eyebrow="وضعیت لحظه‌ای میزهای سالن"
        footer={
          <>
            <V18Button variant="ghost" disabled={!tableId} onClick={() => { setTableId(""); setDrawer(null); setFlow(null); }}>
              بدون میز
            </V18Button>
            <V18Button variant="primary" onClick={() => continueAfterTable(tableId)} disabled={!tableId}>
              تأیید میز انتخاب‌شده
            </V18Button>
          </>
        }
      >
        {flow?.stage === "table" ? (
          <div className={styles.flowBar}>
            <div className={styles.flowHead}>
              <span>مرحله ۲ از ۲ · انتخاب میز</span>
              <span>ادامه به ثبت نهایی</span>
            </div>
            <div className={styles.flowTrack}><span style={{ width: "100%" }} /></div>
          </div>
        ) : null}
        <div className={styles.searchWrap}>
          <SearchIcon size={14} aria-hidden="true" />
          <input value={tableSearch} onChange={(event) => setTableSearch(event.target.value)} placeholder="جستجوی میز..." aria-label="جستجوی میز" />
        </div>
        {tableChoices.length === 0 ? (
          <div className={styles.mutedLine}>میز فعالی برای این شعبه ثبت نشده است.</div>
        ) : (
          <div className={styles.tableGrid}>
            {tableChoices.map((choice) => (
              <button
                key={choice.id}
                type="button"
                disabled={choice.unavailable}
                className={`${styles.tableTile} ${tableId === choice.id ? styles.tableSelected : ""}`}
                onClick={() => setTableId(choice.id)}
              >
                <span className={styles.tableTop}>
                  <strong>{choice.name}</strong>
                  <span className={styles.tableStatus}>{choice.occupied ? "نشسته" : TABLE_STATUS_LABELS[choice.status ?? "free"] ?? "آزاد"}</span>
                </span>
                <small>ظرفیت {toPersianDigits(choice.capacity)} نفر</small>
              </button>
            ))}
          </div>
        )}
      </V18SlideOver>

      <V18SlideOver
        open={drawer === "courier"}
        onClose={() => { setDrawer(null); setFlow(null); }}
        title="انتخاب پیک و روش ارسال"
        eyebrow="پیک داخلی را برای این سفارش انتخاب کنید"
        footer={
          <>
            <V18Button variant="ghost" disabled={!courierId} onClick={() => setCourierId("")}>
              حذف انتخاب پیک
            </V18Button>
            <V18Button variant="primary" disabled={!courierId} onClick={() => continueAfterCourier(courierId)}>
              تأیید پیک
            </V18Button>
          </>
        }
      >
        {flow?.stage === "courier" ? (
          <div className={styles.flowBar}>
            <div className={styles.flowHead}>
              <span>مرحله ۲ از ۲ · انتخاب پیک</span>
              <span>ادامه به ثبت نهایی</span>
            </div>
            <div className={styles.flowTrack}><span style={{ width: "100%" }} /></div>
          </div>
        ) : null}
        <div className={styles.courierList}>
          {canManageDelivery
            ? couriers.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.courierItem} ${courierId === item.id ? styles.courierActive : ""}`}
                  onClick={() => setCourierId(item.id)}
                >
                  <TruckIcon size={17} aria-hidden="true" />
                  <span>
                    <strong>{item.name}</strong>
                    <small dir="ltr">{toPersianDigits(item.phone ?? "—")}</small>
                  </span>
                  {courierId === item.id ? <CheckIcon size={16} aria-hidden="true" /> : null}
                </button>
              ))
            : null}
          <button
            type="button"
            className={`${styles.courierItem} ${courierId === POSTAL_COURIER.id ? styles.courierActive : ""}`}
            onClick={() => setCourierId(POSTAL_COURIER.id)}
          >
            <TruckIcon size={17} aria-hidden="true" />
            <span>
              <strong>{POSTAL_COURIER.name}</strong>
              <small>ارسال با بارنامه و کد رهگیری؛ نیازی به پیک داخلی نیست.</small>
            </span>
            {courierId === POSTAL_COURIER.id ? <CheckIcon size={16} aria-hidden="true" /> : null}
          </button>
          {canManageDelivery && couriers.length === 0 ? (
            <span className={styles.mutedLine}>پیک داخلی ثبت نشده؛ ارسال پستی همچنان در دسترس است.</span>
          ) : null}
        </div>
      </V18SlideOver>

      <V18SlideOver
        open={drawer === "option"}
        onClose={() => { setDrawer(null); setOption(null); }}
        title={option?.product.name ?? "انتخاب ویژگی"}
        eyebrow={option ? `${option.product.sku ? `کد ${option.product.sku} · ` : ""}قیمت پایه ${money.format(option.product.price)}` : undefined}
        footer={
          <>
            {option && option.product.kind !== "gold" && option.product.kind !== "watch" && option.product.kind !== "vehicle" ? (
              <div className={styles.stepper}>
                <button type="button" aria-label="کاهش تعداد" onClick={() => setOption((current) => current ? { ...current, quantity: Math.max(1, current.quantity - 1) } : current)}>
                  <MinusIcon size={13} aria-hidden="true" />
                </button>
                <span>{toPersianDigits(option?.quantity ?? 1)}</span>
                <button type="button" aria-label="افزایش تعداد" onClick={() => setOption((current) => current ? { ...current, quantity: current.quantity + 1 } : current)}>
                  <PlusIcon size={13} aria-hidden="true" />
                </button>
              </div>
            ) : null}
            <V18Button variant="primary" icon={CheckIcon} onClick={confirmOption}>
              افزودن به سبد
              {optionTotals ? ` · ${money.format(optionTotals.totals.total)}` : ""}
            </V18Button>
          </>
        }
      >
        {option ? (
          <OptionBody
            option={option}
            setOption={setOption}
            catalog={catalog}
            money={money}
            isCafe={isCafe}
            canDiscount={canDiscount}
            goldDefaults={goldDefaults}
          />
        ) : null}
      </V18SlideOver>

      <V18SlideOver
        open={drawer === "split"}
        onClose={() => setDrawer(null)}
        title="تقسیم بین چند روش پرداخت"
        eyebrow={`مبلغ کل فاکتور: ${money.format(totals.total)}`}
        footer={
          <>
            <V18Button variant="ghost" onClick={() => setDrawer(null)}>انصراف</V18Button>
            <V18Button
              variant="primary"
              icon={SplitIcon}
              onClick={() => {
                const sum = Object.values(splitInputs).reduce((total, value) => total + money.fromInput(Number(rial(value))), 0);
                if (sum !== totals.total) {
                  setError("مجموع مبالغ روش‌های پرداخت باید دقیقاً برابر مبلغ فاکتور باشد.");
                  return;
                }
                setPaymentMode("split");
                setDrawer(null);
                setError("");
              }}
            >
              تأیید تقسیم پرداخت
            </V18Button>
          </>
        }
      >
        <div className={styles.splitMeta}>
          <div>
            <small>مبلغ قابل پرداخت</small>
            <strong><PosMoney amount={totals.total} /></strong>
          </div>
          <div>
            <small>مانده پرداخت‌نشده</small>
            <strong>
              <PosMoney
                amount={Math.max(
                  0,
                  totals.total -
                    Object.values(splitInputs).reduce(
                      (total, value) => total + money.fromInput(Number(rial(value))),
                      0,
                    ),
                )}
              />
            </strong>
          </div>
        </div>
        {methods.map((method) => (
          <div key={method.id} className={styles.splitRow}>
            <label htmlFor={`p19-split-${method.id}`}>{method.name}</label>
            <PersianNumberInput
              id={`p19-split-${method.id}`}
              inputMode="numeric"
              value={splitInputs[method.id] ?? ""}
              onChange={(event) => setSplitInputs((current) => ({ ...current, [method.id]: event.target.value }))}
            />
            <V18Button
              size="sm"
              onClick={() => {
                const other = Object.entries(splitInputs)
                  .filter(([id]) => id !== method.id)
                  .reduce((total, [, value]) => total + money.fromInput(Number(rial(value))), 0);
                setSplitInputs((current) => ({
                  ...current,
                  [method.id]: String(money.toInput(Math.max(0, totals.total - other))),
                }));
              }}
            >
              مانده
            </V18Button>
          </div>
        ))}
      </V18SlideOver>

      <CameraBarcodeScanner
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onScan={(code) => void lookupBarcode(code)}
        title="اسکن بارکد کالا"
      />

      {toast ? (
        <div className={`${styles.toast} ${toast.tone === "err" ? styles.toastErr : ""}`} role="status" aria-live="polite">
          {toast.tone === "err" ? <AlertTriangleIcon size={15} aria-hidden="true" /> : <CheckIcon size={15} aria-hidden="true" />}
          {toast.text}
        </div>
      ) : null}
      </div>
    </div>
  );
}

function ProductCard({
  product,
  quantity,
  money,
  disabled,
  onPick,
}: {
  product: PosProduct;
  quantity: number;
  money: ReturnType<typeof useMoney>;
  disabled: boolean;
  onPick: () => void;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const src = product.imageMediaId
    ? `/api/media/${product.imageMediaId}/file`
    : product.imageUrl;
  const showImage = Boolean(src) && !imageFailed;
  const priceLabel =
    product.price > 0
      ? money.format(product.price)
      : product.quantity && Number(product.quantity) <= 0
        ? "ناموجود"
        : "قیمت توافقی";

  return (
    <button
      type="button"
      className={`${styles.productCard} ${quantity > 0 ? styles.inCart : ""}`}
      onClick={onPick}
      disabled={disabled}
      aria-label={disabled ? `${product.name} ناموجود` : `افزودن ${product.name}`}
    >
      {quantity > 0 ? <span className={styles.qtyBadge}>×{toPersianDigits(quantity)}</span> : null}
      {showImage ? (
        <img
          className={styles.productThumb}
          src={src ?? ""}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImageFailed(true)}
        />
      ) : null}
      <span className={styles.productBody}>
        <span className={styles.productTop}>
          <strong>{product.name}</strong>
          {product.hasOptions ? <span className={styles.optionBadge}>ویژگی</span> : null}
        </span>
        <span className={styles.productBottom}>
          <small>
            {product.sku ? `کد ${toPersianDigits(product.sku)}` : product.category}
          </small>
          <span className={styles.productPrice}>{priceLabel}</span>
        </span>
      </span>
    </button>
  );
}

function CartLineTable({
  lines,
  money,
  onChangeQuantity,
  onRemove,
}: {
  lines: CartLine[];
  money: ReturnType<typeof useMoney>;
  onChangeQuantity: (key: string, delta: number) => void;
  onRemove: (key: string) => void;
}) {
  if (lines.length === 0) {
    return <div className={styles.emptyPanel}>هنوز قلمی به فاکتور اضافه نشده است.</div>;
  }
  return (
    <DataTable caption="اقلام فاکتور جاری" frame={false} className={styles.lineTableWrap} tableClassName={styles.lineTable}>
      <DataTableHead>
        <Th>قلم</Th>
        <Th>تعداد</Th>
        <Th>مبلغ</Th>
        <Th aria-label="عملیات" />
      </DataTableHead>
      <DataTableBody>
        {lines.map((line) => {
          const totals = lineTotals({
            unitPrice: line.unitPrice,
            quantity: line.quantity,
            discount: line.discount,
            vatPercent: line.vatPercent,
          });
          return (
            <DataTableRow key={line.key}>
              <Td>
                <strong>{line.name}</strong>
                {line.tags.length ? <small>{line.tags.join(" · ")}</small> : null}
                {line.note ? <small>{line.note}</small> : null}
              </Td>
              <Td>
                <span className={styles.inlineStepper}>
                  <button type="button" aria-label="کاهش" onClick={() => onChangeQuantity(line.key, -1)}>
                    <MinusIcon size={12} aria-hidden="true" />
                  </button>
                  <span>{toPersianDigits(line.quantity)}</span>
                  <button type="button" aria-label="افزایش" onClick={() => onChangeQuantity(line.key, 1)}>
                    <PlusIcon size={12} aria-hidden="true" />
                  </button>
                </span>
              </Td>
              <Td>
                <PosMoney amount={totals.total} />
              </Td>
              <Td>
                <V18IconButton label="حذف ردیف" icon={Trash2Icon} onClick={() => onRemove(line.key)} />
              </Td>
            </DataTableRow>
          );
        })}
      </DataTableBody>
    </DataTable>
  );
}

function CartPanel(props: {
  cartAsDrawer: boolean;
  open: boolean;
  onClose: () => void;
  isCafe: boolean;
  allowDineIn: boolean;
  allowDelivery: boolean;
  orderType: "dine_in" | "takeaway" | "delivery";
  setOrderType: (value: "dine_in" | "takeaway" | "delivery") => void;
  deliveryMode: "pickup" | "shipping";
  setDeliveryMode: (value: "pickup" | "shipping") => void;
  customer: Customer | null;
  address: string | null;
  openCustomer: () => void;
  shipping: boolean;
  courier: Courier | null;
  openCourier: () => void;
  canManageDelivery: boolean;
  selectedTable: PosTable | null;
  openTable: () => void;
  guests: number;
  setGuests: (value: number) => void;
  cart: CartLine[];
  totals: ReturnType<typeof cartTotals>;
  orderDiscount: PosOrderDiscount;
  setOrderDiscount: (value: PosOrderDiscount) => void;
  manualOpen: boolean;
  setManualOpen: Dispatch<SetStateAction<boolean>>;
  manualKind: "percent" | "amount";
  setManualKind: Dispatch<SetStateAction<"percent" | "amount">>;
  manualText: string;
  setManualText: Dispatch<SetStateAction<string>>;
  canDiscount: boolean;
  discountPresets: readonly PosDiscountPreset[];
  onChangeQuantity: (key: string, delta: number) => void;
  onRemove: (key: string) => void;
  onClear: () => void;
  paymentMode: PaymentMode;
  setPaymentMode: (value: PaymentMode) => void;
  quickMethods: { settlement: string; label: string; method: PaymentMethodView | null }[];
  selectedMethodId: string;
  setSelectedMethodId: (id: string) => void;
  reference: string;
  setReference: (value: string) => void;
  methodNeedsReference: boolean;
  busy: boolean;
  onCheckout: () => void;
  onOpenOrder: () => void;
  canOpenOrder: boolean;
  money: ReturnType<typeof useMoney>;
}) {
  const {
    cartAsDrawer,
    open,
    onClose,
    isCafe,
    allowDineIn,
    allowDelivery,
    orderType,
    setOrderType,
    deliveryMode,
    setDeliveryMode,
    customer,
    address,
    openCustomer,
    shipping,
    courier,
    openCourier,
    canManageDelivery,
    selectedTable,
    openTable,
    guests,
    setGuests,
    cart,
    totals,
    orderDiscount,
    setOrderDiscount,
    manualOpen,
    setManualOpen,
    manualKind,
    setManualKind,
    manualText,
    setManualText,
    canDiscount,
    discountPresets,
    onChangeQuantity,
    onRemove,
    onClear,
    paymentMode,
    setPaymentMode,
    quickMethods,
    selectedMethodId,
    setSelectedMethodId,
    reference,
    setReference,
    methodNeedsReference,
    busy,
    onCheckout,
    onOpenOrder,
    canOpenOrder,
    money,
  } = props;



  const applyManualDiscount = (nextKind: "percent" | "amount", rawText: string) => {
    setManualKind(nextKind);
    setManualText(rawText);
    const cleaned = toLatinDigits(rawText).replace(/[٬,\s]/g, "").trim();
    if (!cleaned) {
      setOrderDiscount({ type: nextKind, value: 0 });
      return;
    }
    if (nextKind === "percent") {
      const num = Number(cleaned);
      const clamped = Number.isFinite(num) ? Math.min(100, Math.max(0, Math.round(num * 100) / 100)) : 0;
      setOrderDiscount({ type: "percent", value: clamped });
    } else {
      const parsed = money.tryParse(rawText);
      const valueRial = parsed.ok && parsed.rial > 0 ? parsed.rial : 0;
      setOrderDiscount({ type: "amount", value: valueRial });
    }
  };

  const hidden = cartAsDrawer && !open;

  return (
    <aside
      className={`${styles.cartPanel} ${cartAsDrawer ? styles.cartDrawer : ""} ${open ? styles.cartOpen : ""}`}
      aria-label="پنل سفارش و فاکتور جاری"
      aria-hidden={hidden}
      inert={hidden}
      data-tour-id="pos.cart"
    >
      <div className={styles.cartHead}>
        <div className={styles.cartHeadTitle}>
          <h2>فاکتور جاری</h2>
          <V18Pill tone="positive">{toPersianDigits(totals.count)} قلم</V18Pill>
        </div>
        <div className={styles.cartHeadActions}>
          <V18Button variant="ghost" size="sm" onClick={onClear} disabled={cart.length === 0}>
            پاک کردن
          </V18Button>
          {cartAsDrawer ? <V18IconButton label="بستن سبد سفارش" icon={XIcon} onClick={onClose} /> : null}
        </div>
      </div>

      <div className={styles.cartContext}>
        <div className={styles.fulfillment}>
          {isCafe ? (
            <div className={styles.orderTypeSeg} role="group" aria-label="نوع سفارش">
              {(["dine_in", "takeaway", "delivery"] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  aria-pressed={orderType === type}
                  disabled={(type === "dine_in" && !allowDineIn) || (type === "delivery" && !allowDelivery)}
                  className={orderType === type ? styles.orderTypeActive : ""}
                  onClick={() => setOrderType(type)}
                >
                  {ORDER_TYPE_LABELS[type]}
                </button>
              ))}
            </div>
          ) : (
            <div className={`${styles.orderTypeSeg} ${styles.orderTypeTwo}`} role="group" aria-label="روش تحویل">
              <button
                type="button"
                aria-pressed={deliveryMode === "pickup"}
                className={deliveryMode === "pickup" ? styles.orderTypeActive : ""}
                onClick={() => setDeliveryMode("pickup")}
              >
                تحویل حضوری
              </button>
              <button
                type="button"
                aria-pressed={deliveryMode === "shipping"}
                className={deliveryMode === "shipping" ? styles.orderTypeActive : ""}
                onClick={() => setDeliveryMode("shipping")}
              >
                ارسال (پیک / پست)
              </button>
            </div>
          )}
        </div>

        <button type="button" className={styles.kvRow} onClick={openCustomer} data-tour-id="pos.invoice-customer">
          <span className={styles.kvKey}>
            <UserIcon size={14} aria-hidden="true" />
            مشتری
          </span>
          <span className={styles.kvValue}>
            {customer?.name ?? "مهمان"}
            <ChevronLeftIcon size={14} aria-hidden="true" />
          </span>
        </button>

        {shipping ? (
          <>
            <button type="button" className={styles.kvRow} onClick={openCourier}>
              <span className={styles.kvKey}>
                <TruckIcon size={14} aria-hidden="true" />
                پیک
              </span>
              <span className={`${styles.kvValue} ${courier ? "" : styles.kvWarn}`}>
                {!courier ? <span className={styles.warnDot} aria-hidden="true" /> : null}
                {courier?.name ?? "انتخاب پیک"}
                <ChevronLeftIcon size={14} aria-hidden="true" />
              </span>
            </button>
            <button type="button" className={styles.kvRow} onClick={openCustomer}>
              <span className={styles.kvKey}>
                <MapPinIcon size={14} aria-hidden="true" />
                نشانی
              </span>
              <span className={`${styles.kvValue} ${address ? "" : styles.kvWarn}`}>
                {!address ? <span className={styles.warnDot} aria-hidden="true" /> : null}
                <span className={styles.kvAddress}>{address ?? "انتخاب مشتری و نشانی"}</span>
                <ChevronLeftIcon size={14} aria-hidden="true" />
              </span>
            </button>
          </>
        ) : null}

        {isCafe && orderType === "dine_in" ? (
          <>
            <button type="button" className={styles.kvRow} onClick={openTable}>
              <span className={styles.kvKey}>
                <UtensilsIcon size={14} aria-hidden="true" />
                میز
              </span>
              <span className={`${styles.kvValue} ${selectedTable ? "" : styles.kvWarn}`}>
                {!selectedTable ? <span className={styles.warnDot} aria-hidden="true" /> : null}
                {selectedTable?.name ?? "انتخاب میز"}
                <ChevronLeftIcon size={14} aria-hidden="true" />
              </span>
            </button>
            <div className={`${styles.kvRow} ${styles.kvStatic}`}>
              <span className={styles.kvKey}>تعداد مهمان</span>
              <span className={styles.guestStepper}>
                <button type="button" aria-label="کاهش مهمان" onClick={() => setGuests(Math.max(1, guests - 1))}>
                  <MinusIcon size={12} aria-hidden="true" />
                </button>
                <strong>{toPersianDigits(guests)}</strong>
                <button type="button" aria-label="افزایش مهمان" onClick={() => setGuests(guests + 1)}>
                  <PlusIcon size={12} aria-hidden="true" />
                </button>
              </span>
            </div>
          </>
        ) : null}
      </div>

      <div className={styles.cartLines}>
        {cart.length === 0 ? (
          <div className={styles.cartEmpty}>
            <ShoppingCartIcon size={20} aria-hidden="true" />
            <span>فاکتور هنوز خالی است.</span>
          </div>
        ) : (
          cart.map((line) => {
            const linePrice = lineTotals({
              unitPrice: line.unitPrice,
              quantity: line.quantity,
              discount: line.discount,
              vatPercent: line.vatPercent,
            });
            return (
              <div key={line.key} className={styles.cartLine}>
                <div className={styles.cartLineTop}>
                  <strong>{line.name}</strong>
                  <PosMoney amount={linePrice.total} className={styles.cartLinePrice} />
                </div>
                <div className={styles.cartLineBottom}>
                  <span className={styles.cartLineSub}>
                    {line.tags.map((tag) => (
                      <span key={tag} className={styles.modTag}>{tag}</span>
                    ))}
                    {line.note ? <span>{line.note}</span> : null}
                  </span>
                  <span className={styles.lineControls}>
                    <span className={styles.stepperSmall}>
                      <button type="button" aria-label="کاهش تعداد" onClick={() => onChangeQuantity(line.key, -1)}>
                        <MinusIcon size={11} aria-hidden="true" />
                      </button>
                      <span>{toPersianDigits(line.quantity)}</span>
                      <button type="button" aria-label="افزایش تعداد" onClick={() => onChangeQuantity(line.key, 1)}>
                        <PlusIcon size={11} aria-hidden="true" />
                      </button>
                    </span>
                    <button type="button" className={styles.removeLine} aria-label="حذف ردیف" onClick={() => onRemove(line.key)}>
                      <Trash2Icon size={13} aria-hidden="true" />
                    </button>
                  </span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className={styles.cartSummary}>
        <div className={styles.sumRow}>
          <span>جمع اقلام</span>
          <PosMoney amount={totals.subtotal} />
        </div>
        <div className={styles.sumRow}>
          <span>تخفیف</span>
          {canDiscount ? (
            <div className={styles.discountControls}>
              <span className={styles.discountPills}>
                {discountPresets.map((preset) => {
                  const active =
                    !manualOpen &&
                    orderDiscount.type === preset.kind &&
                    orderDiscount.value === preset.value;
                  const label =
                    preset.kind === "percent"
                      ? `${toPersianDigits(preset.value)}٪`
                      : money.format(preset.value);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      aria-pressed={active}
                      className={active ? styles.discountActive : ""}
                      onClick={() => {
                        setManualOpen(false);
                        setManualText("");
                        setOrderDiscount({ type: preset.kind, value: preset.value });
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-pressed={manualOpen || discountPresets.length === 0}
                  className={manualOpen || (orderDiscount.value > 0 && !discountPresets.some((p) => p.kind === orderDiscount.type && p.value === orderDiscount.value)) ? styles.discountActive : ""}
                  onClick={() => {
                    setManualOpen((open) => {
                      const next = !open;
                      if (!next) {
                        setManualText("");
                        setOrderDiscount({ type: "percent", value: 0 });
                      }
                      return next;
                    });
                  }}
                >
                  دستی
                </button>
              </span>
              {manualOpen || discountPresets.length === 0 ? (
                <div className={styles.manualDiscountRow}>
                  <span className={styles.manualDiscountKind} role="group" aria-label="نوع تخفیف دستی">
                    <button
                      type="button"
                      aria-pressed={manualKind === "percent"}
                      className={manualKind === "percent" ? styles.manualDiscountKindActive : ""}
                      onClick={() => applyManualDiscount("percent", "")}
                    >
                      ٪
                    </button>
                    <button
                      type="button"
                      aria-pressed={manualKind === "amount"}
                      className={manualKind === "amount" ? styles.manualDiscountKindActive : ""}
                      onClick={() => applyManualDiscount("amount", "")}
                    >
                      {money.unitLabel}
                    </button>
                  </span>
                  <PersianNumberInput
                    className={styles.manualDiscountInput}
                    inputMode={manualKind === "percent" ? "decimal" : "numeric"}
                    allowDecimal={manualKind === "percent"}
                    allowNegative={false}
                    grouping={manualKind === "amount"}
                    value={manualText}
                    aria-label={manualKind === "percent" ? "درصد تخفیف دستی" : `مبلغ تخفیف دستی (${money.unitLabel})`}
                    placeholder={manualKind === "percent" ? "درصد…" : `مبلغ (${money.unitLabel})…`}
                    onChange={(event) => applyManualDiscount(manualKind, event.target.value)}
                  />
                  {orderDiscount.value > 0 || manualText ? (
                    <button
                      type="button"
                      className={styles.manualDiscountClear}
                      aria-label="حذف تخفیف دستی"
                      onClick={() => {
                        setManualText("");
                        setOrderDiscount({ type: manualKind, value: 0 });
                      }}
                    >
                      پاک
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <PosMoney amount={totals.orderDiscount} />
          )}
        </div>
        {totals.orderDiscount > 0 ? (
          <div className={styles.sumRow}>
            <span>مبلغ تخفیف</span>
            <PosMoney amount={totals.orderDiscount} className={styles.dangerText} />
          </div>
        ) : null}
        <div className={`${styles.sumRow} ${styles.sumTotal}`}>
          <span>قابل پرداخت</span>
          <PosMoney amount={totals.total} />
        </div>
      </div>

      <div className={styles.cartPayBox} data-tour-id="pos.checkout-pay">
        <div className={styles.payMethods} role="group" aria-label="روش پرداخت" data-tour-id="pos.invoice-payment">
          {quickMethods.map((entry) => {
            const isSelected = paymentMode === "single" && Boolean(entry.method) && selectedMethodId === entry.method?.id;
            return (
              <button
                key={entry.settlement}
                type="button"
                disabled={!entry.method}
                aria-pressed={isSelected}
                className={isSelected ? styles.payActive : ""}
                onClick={() => {
                  if (entry.method) {
                    setPaymentMode("single");
                    setSelectedMethodId(entry.method.id);
                  }
                }}
                title={!entry.method ? "این روش در تنظیمات دریافت وجه فعال نیست." : undefined}
              >
                {isSelected ? <CheckIcon size={13} aria-hidden="true" /> : null}
                <span>{entry.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            aria-pressed={paymentMode === "split"}
            className={paymentMode === "split" ? styles.payActive : ""}
            onClick={() => setPaymentMode("split")}
          >
            {paymentMode === "split" ? <CheckIcon size={13} aria-hidden="true" /> : null}
            <span>تقسیم روش</span>
          </button>
        </div>

        {methodNeedsReference ? (
          <input
            className={styles.referenceInput}
            value={reference}
            onChange={(event) => setReference(event.target.value)}
            placeholder="شماره پیگیری این روش پرداخت"
            aria-label="شماره پیگیری پرداخت"
          />
        ) : null}

        {paymentMode === "split" ? (
          <div className={styles.splitBadge}>پرداخت ترکیبی فعال است · برای ویرایش دوباره «تقسیم روش» را بزنید.</div>
        ) : null}

        <div className={styles.cartCta}>
          <V18Button variant="primary" icon={CheckIcon} busy={busy} busyLabel="در حال ثبت…" onClick={onCheckout} disabled={cart.length === 0} data-tour-id="pos.invoice-submit">
            ثبت و تسویه
          </V18Button>
          {canOpenOrder ? (
            <V18Button icon={ReceiptTextIcon} onClick={onOpenOrder} disabled={cart.length === 0 || busy} data-tour-id="pos.checkout-open">
              سفارش باز
            </V18Button>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function OptionBody({
  option,
  setOption,
  catalog,
  money,
  isCafe,
  canDiscount,
  goldDefaults,
}: {
  option: OptionDraft;
  setOption: Dispatch<SetStateAction<OptionDraft | null>>;
  catalog: PosCatalog | null;
  money: ReturnType<typeof useMoney>;
  isCafe: boolean;
  canDiscount: boolean;
  goldDefaults: { wage: number; profit: number };
}) {
  const product = option.product;
  const quote = useMemo(
    () =>
      product.kind === "gold"
        ? goldQuote({
            netWeight: option.weight,
            purity: option.purity,
            pricePerGram: catalog?.goldPricePerGram ?? 0,
            makingChargeType: option.makingChargeType,
            makingChargeValue: option.makingChargeValue,
            profitPercent: option.profitPercent,
            vatPercent: product.vatPercent,
          })
        : null,
    [catalog?.goldPricePerGram, option, product.kind, product.vatPercent],
  );

  function toggleGroup(group: PosOptionGroup, choiceId: string) {
    setOption((current) => {
      if (!current) return current;
      const next = new Set(current.modifierIds);
      const selectedInGroup = group.options.filter((choice) => next.has(choice.id));
      if (next.has(choiceId)) next.delete(choiceId);
      else {
        if (group.maxSelect === 1) selectedInGroup.forEach((choice) => next.delete(choice.id));
        else if (selectedInGroup.length >= group.maxSelect && group.maxSelect > 0) return current;
        next.add(choiceId);
      }
      return { ...current, modifierIds: next };
    });
  }

  return (
    <div className={styles.optionBody}>
      {product.kind === "menu" && product.modifierGroups.length > 0 ? (
        product.modifierGroups.map((group) => (
          <div key={group.id}>
            <div className={styles.optLabel}>
              {group.name}
              <small>
                {group.minSelect ? `حداقل ${toPersianDigits(group.minSelect)}` : "اختیاری"}
                {group.maxSelect > 1 ? ` · حداکثر ${toPersianDigits(group.maxSelect)}` : ""}
              </small>
            </div>
            <div className={styles.modGrid}>
              {group.options.map((choice) => {
                const active = option.modifierIds.has(choice.id);
                return (
                  <button
                    key={choice.id}
                    type="button"
                    aria-pressed={active}
                    className={`${styles.modChoice} ${active ? styles.modActive : ""}`}
                    onClick={() => toggleGroup(group, choice.id)}
                  >
                    <span>{choice.name}</span>
                    <span>{choice.priceDelta ? `${choice.priceDelta > 0 ? "+" : ""}${money.format(choice.priceDelta)}` : "رایگان"}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))
      ) : null}

      {product.kind === "gold" ? (
        <div className={styles.goldBox}>
          <div className={styles.goldHead}>
            <strong>محاسبه لحظه‌ای قیمت طلا</strong>
            <V18Pill tone="warn">نرخ ۱۸ عیار: {catalog?.goldPricePerGram ? money.format(catalog.goldPricePerGram) : "خوانده نشد"}</V18Pill>
          </div>
          <div className={styles.formGrid2}>
            <V18Field label="وزن خالص (گرم)" htmlFor="p19-gold-weight">
              <PersianNumberInput
                id="p19-gold-weight"
                className="v18-input"
                inputMode="decimal"
                value={String(option.weight)}
                onChange={(event) => setOption((current) => current ? { ...current, weight: decimalInput(event.target.value) } : current)}
              />
            </V18Field>
            <V18Field label="عیار" htmlFor="p19-gold-purity">
              <select
                id="p19-gold-purity"
                className="v18-select"
                value={option.purity}
                onChange={(event) => setOption((current) => current ? { ...current, purity: event.target.value } : current)}
              >
                <option value="18">۱۸ عیار</option>
                <option value="21">۲۱ عیار</option>
                <option value="24">۲۴ عیار</option>
              </select>
            </V18Field>
            <V18Field label="نوع اجرت" htmlFor="p19-gold-wage-type">
              <select
                id="p19-gold-wage-type"
                className="v18-select"
                value={option.makingChargeType}
                onChange={(event) => setOption((current) => current ? { ...current, makingChargeType: event.target.value as "percent" | "fixed" } : current)}
              >
                <option value="percent">درصدی</option>
                <option value="fixed">تومانی به ازای هر گرم</option>
              </select>
            </V18Field>
            <V18Field label="مقدار اجرت" htmlFor="p19-gold-wage">
              <PersianNumberInput
                id="p19-gold-wage"
                className="v18-input"
                inputMode="decimal"
                value={String(option.makingChargeValue)}
                onChange={(event) => setOption((current) => current ? { ...current, makingChargeValue: decimalInput(event.target.value) } : current)}
              />
            </V18Field>
            <V18Field label="درصد سود" htmlFor="p19-gold-profit">
              <PersianNumberInput
                id="p19-gold-profit"
                className="v18-input"
                inputMode="decimal"
                value={String(option.profitPercent)}
                onChange={(event) => setOption((current) => current ? { ...current, profitPercent: decimalInput(event.target.value) } : current)}
              />
            </V18Field>
            <V18Field label="درصد مالیات" htmlFor="p19-gold-tax">
              <PersianNumberInput id="p19-gold-tax" className="v18-input" inputMode="decimal" value={String(product.vatPercent)} readOnly />
            </V18Field>
          </div>
          <div className={styles.goldStrip}>
            <span>
              طلا {money.format(quote?.metal ?? 0)} + اجرت {money.format(quote?.wage ?? 0)} + سود {money.format(quote?.profit ?? 0)} + مالیات {money.format(quote?.tax ?? 0)}
            </span>
            <strong><PosMoney amount={quote?.total ?? 0} /></strong>
          </div>
          <span className={styles.mutedLine}>پیش‌فرض اجرت {toPersianDigits(goldDefaults.wage)}٪ و سود {toPersianDigits(goldDefaults.profit)}٪ است.</span>
        </div>
      ) : null}

      {product.kind === "watch" ? (
        <>
          <div className={styles.extBox}>
            <strong>شماره سریال و گارانتی اصالت</strong>
            <span>سریال <bdi dir="ltr">{toPersianDigits(product.sku ?? "")}</bdi></span>
          </div>
          <div className={styles.formGrid2}>
            <V18Field label={`قیمت فروش (${money.unitLabel})`} htmlFor="p19-watch-price">
              <PersianNumberInput
                id="p19-watch-price"
                className="v18-input"
                inputMode="numeric"
                value={option.unitPrice ? String(money.toInput(option.unitPrice)) : ""}
                onChange={(event) => setOption((current) => current ? { ...current, unitPrice: money.fromInput(Number(rial(event.target.value))) } : current)}
              />
              <span className={styles.priceFieldHint}>
                {product.price > 0 ? (
                  <>
                    قیمت ثبت‌شدهٔ مدل: {money.format(product.price)} · تغییر اینجا فقط برای همین فروش است.
                  </>
                ) : (
                  <>
                    قیمت ثبت‌نشده؛ برای ثبت دائمی به{" "}
                    <Link href={accountingProductsHref("prices")} className={styles.priceFieldLink}>
                      لیست قیمت
                    </Link>{" "}
                    بروید.
                  </>
                )}
              </span>
            </V18Field>
            <V18Field label="گارانتی (ماه)" htmlFor="p19-watch-warranty">
              <PersianNumberInput
                id="p19-watch-warranty"
                className="v18-input"
                inputMode="numeric"
                value={String(option.warrantyMonths)}
                onChange={(event) => setOption((current) => current ? { ...current, warrantyMonths: Number(rial(event.target.value)) } : current)}
              />
            </V18Field>
          </div>
        </>
      ) : null}

      {product.kind === "vehicle" ? (
        <div className={styles.extBox}>
          <strong>مشخصات خودرو</strong>
          <span>کد موجودی {toPersianDigits(product.stockNumber ?? "")}</span>
          <span>قیمت <PosMoney amount={product.price} /></span>
          <span className={styles.mutedLine}>فروش خودرو از مسیر خودروها با قواعد رزرو و حداقل قیمت ثبت می‌شود.</span>
        </div>
      ) : null}

      {product.kind === "cosmetic" ? (
        <div className={styles.extBox}>
          <strong>بچ و تاریخ انقضای شمسی</strong>
          {product.batches.length === 0 ? (
            <span className={styles.mutedLine}>بچی برای این کالا ثبت نشده است.</span>
          ) : (
            <div className={styles.batchList}>
              {product.batches.map((batch) => (
                <span key={batch.id} className={styles.batchItem}>
                  <bdi dir="ltr">{toPersianDigits(batch.batchNumber)}</bdi>
                  <span>{batch.expiryDate ? formatJalali(batch.expiryDate, { withMonthName: true }) : "بدون تاریخ"}</span>
                  <span>موجودی {toPersianDigits(batch.quantity)}</span>
                </span>
              ))}
            </div>
          )}
          <span className={styles.mutedLine}>فروش به ترتیب نزدیک‌ترین تاریخ انقضا انجام می‌شود.</span>
        </div>
      ) : null}

      {["accessory", "stocked"].includes(product.kind) ? (
        <>
          {product.attributes.length ? (
            <div className={styles.extBox}>
              <strong>ویژگی‌های این تنوع</strong>
              <div className={styles.attributeList}>
                {product.attributes.map((attribute) => (
                  <span key={`${attribute.name}-${attribute.value}`}>{attribute.name}: {attribute.value}</span>
                ))}
              </div>
            </div>
          ) : null}
          {product.conversionFactor && product.conversionFactor > 1 ? (
            <div className={styles.formGrid2}>
              <V18Field label="واحد فروش" htmlFor="p19-pack">
                <select
                  id="p19-pack"
                  className="v18-select"
                  value={option.pack ? "pack" : "base"}
                  onChange={(event) => setOption((current) => current ? { ...current, pack: event.target.value === "pack" } : current)}
                >
                  <option value="base">تکی / عددی</option>
                  <option value="pack">بسته {toPersianDigits(product.conversionFactor)} عددی</option>
                </select>
              </V18Field>
              <V18Field label={`قیمت واحد (${money.unitLabel})`} htmlFor="p19-variant-price">
                <PersianNumberInput
                  id="p19-variant-price"
                  className="v18-input"
                  inputMode="numeric"
                  value={option.unitPrice ? String(money.toInput(option.unitPrice)) : ""}
                  onChange={(event) => setOption((current) => current ? { ...current, unitPrice: money.fromInput(Number(rial(event.target.value))) } : current)}
                />
              </V18Field>
            </div>
          ) : (
            <V18Field label={`قیمت فروش (${money.unitLabel})`} htmlFor="p19-variant-price">
              <PersianNumberInput
                id="p19-variant-price"
                className="v18-input"
                inputMode="numeric"
                value={option.unitPrice ? String(money.toInput(option.unitPrice)) : ""}
                onChange={(event) => setOption((current) => current ? { ...current, unitPrice: money.fromInput(Number(rial(event.target.value))) } : current)}
              />
            </V18Field>
          )}
        </>
      ) : null}

      {!isCafe && canDiscount && product.kind !== "gold" ? (
        <V18Field label={`تخفیف ردیف (${money.unitLabel})`} htmlFor="p19-option-discount">
          <PersianNumberInput
            id="p19-option-discount"
            className="v18-input"
            inputMode="numeric"
            value={option.discount ? String(money.toInput(option.discount)) : ""}
            onChange={(event) => setOption((current) => current ? { ...current, discount: money.fromInput(Number(rial(event.target.value))) } : current)}
          />
        </V18Field>
      ) : null}

      <V18Field label="توضیح ردیف (اختیاری)" htmlFor="p19-option-note">
        <input
          id="p19-option-note"
          className="v18-input"
          value={option.note}
          onChange={(event) => setOption((current) => current ? { ...current, note: event.target.value } : current)}
        />
      </V18Field>
    </div>
  );
}
