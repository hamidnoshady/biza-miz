"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  BarChart3Icon,
  BellIcon,
  BookmarkIcon,
  PlusIcon,
  RotateCcwIcon,
  UploadIcon,
  WatchIcon,
  WrenchIcon,
} from "lucide-react";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import { useMoney } from "@/components/money/money-context";
import { formatPersianNumber, toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { cn } from "@/lib/utils";
import { api, errorMessage as sharedErrorMessage } from "../../ui";
import { KnowledgeHelpButton } from "../../knowledge-help";
import { ItemAuditPanel } from "../../item-audit-panel";
import { CustomerPicker, type PickerCustomer } from "../../customer-picker";
import { JalaliDatePicker } from "../../jalali-date-picker";
import {
  SpecialChipGroup,
  SpecialCommandHeader,
  SpecialDataTable,
  SpecialDrawer,
  SpecialErrorBanner,
  SpecialField,
  SpecialHero,
  SpecialInfoBanner,
  SpecialMetaGrid,
  SpecialSearchInput,
  SpecialStatusPill,
  SpecialSummaryStrip,
  SpecialTableSkeleton,
  SpecialWorkspaceTabs,
  specialStyles as styles,
  type PillTone,
  type SpecialColumn,
} from "../../special-v20/special-primitives";

export type SerialStatus =
  | "in_stock"
  | "reserved"
  | "sold"
  | "in_repair"
  | "supplier_returned"
  | "written_off";
export type RepairStatus = "received" | "in_progress" | "ready" | "closed" | "cancelled";
export type ServiceReminderState = "overdue" | "due";

export const SERIAL_STATUS_LABELS: Record<SerialStatus, string> = {
  in_stock: "موجود",
  reserved: "رزرو شده",
  sold: "فروخته‌شده",
  in_repair: "در تعمیر",
  supplier_returned: "برگشت به تأمین‌کننده",
  written_off: "ازرده‌خارج",
};

export const REPAIR_STATUS_LABELS: Record<RepairStatus, string> = {
  received: "پذیرش شده",
  in_progress: "در حال تعمیر",
  ready: "آماده تحویل",
  closed: "تحویل شده",
  cancelled: "لغو شده",
};

export const CONDITION_GRADE_LABELS: Record<string, string> = {
  new: "نو",
  like_new: "در حد نو",
  good: "خوب",
  fair: "متوسط",
  poor: "ضعیف",
};

export const SERVICE_REMINDER_STATE_LABELS: Record<ServiceReminderState, string> = {
  overdue: "گذشته از موعد",
  due: "نزدیک موعد",
};

const RETURN_STATUS_LABELS: Record<string, string> = {
  requested: "درخواست‌شده",
  received_for_inspection: "دریافت‌شده برای بازرسی",
  dispositioned: "تعیین‌تکلیف‌شده",
  cancelled: "لغوشده",
};

const DISPOSITION_LABELS: Record<string, string> = {
  returned_sellable: "بازگشت به فروش",
  returned_service_required: "نیازمند سرویس",
  returned_damaged: "آسیب‌دیده (زیان)",
  supplier_claim: "ادعا از تأمین‌کننده",
  write_off: "ازرده‌خارج (زیان)",
  exchange: "تعویض",
};

const REFUND_METHOD_LABELS: Record<string, string> = {
  cash: "نقدی",
  card: "کارت",
  card_to_card: "کارت‌به‌کارت",
  online: "آنلاین",
  credit: "اعتباری",
};

const RESERVATION_STATUS_LABELS: Record<string, string> = {
  active: "فعال",
  converted: "تبدیل به فروش",
  released: "آزادشده",
  expired: "منقضی",
};

const WARRANTY_STATE_LABELS: Record<string, string> = {
  active: "معتبر",
  expiring: "رو به پایان",
  expired: "منقضی",
  none: "بدون گارانتی",
};

/** Mirrors PRE_OWNED_SOURCES in src/lib/watch-crm-service.ts */
/** Mirrors PAYMENT_METHODS in src/app/api/watch/repairs/[id]/close/route.ts */
export const REPAIR_CLOSE_PAYMENT_OPTIONS = [
  { value: "cash", label: "نقدی" },
  { value: "bank", label: "کارت‌خوان / بانکی" },
  { value: "credit", label: "نسیه" },
] as const;

export type RepairClosePaymentMethod = (typeof REPAIR_CLOSE_PAYMENT_OPTIONS)[number]["value"];

export const PRE_OWNED_SOURCE_OPTIONS = [
  { value: "customer_tradein", label: "معاوضه/خرید از مشتری" },
  { value: "direct_purchase", label: "خرید مستقیم" },
  { value: "consignment", label: "امانی" },
  { value: "other", label: "سایر" },
] as const;

export type PreOwnedSourceValue = (typeof PRE_OWNED_SOURCE_OPTIONS)[number]["value"];

const PRE_OWNED_SOURCE_LABELS: Record<string, string> = Object.fromEntries(
  PRE_OWNED_SOURCE_OPTIONS.map((o) => [o.value, o.label]),
);

const WATCH_MOVEMENT_LABELS: Record<string, string> = {
  automatic: "اتوماتیک",
  quartz: "کوارتز",
  manual: "کوکی (دستی)",
  smart: "هوشمند",
};

const WATCH_GENDER_LABELS: Record<string, string> = {
  men: "مردانه",
  women: "زنانه",
  unisex: "یونیسکس",
};

interface SerialDetail {
  serialNumber: string;
  status: string;
  unitCost: number | null;
  salePrice?: number | null;
  warrantyMonths: number;
  soldAt: string | null;
  preOwned: boolean;
  conditionGrade: string | null;
  boxAndPapers: boolean;
  model: {
    name: string;
    sku: string | null;
    serviceIntervalMonths: number | null;
    attributes: {
      referenceNo: string | null;
      movement: string | null;
      caseMaterial: string | null;
      caseDiameterMm: number | null;
      waterResistanceM: number | null;
      dialColor: string | null;
      braceletMaterial: string | null;
      gender: string | null;
    } | null;
  };
  warranty: { startDate: string; endDate: string } | null;
  owner: { name: string | null; phone: string | null; purchasedAt: string | null } | null;
  preOwnedIntake: {
    source: string;
    partyName: string | null;
    documentNo: string | null;
    purchaseValueRial: number;
    intakeDate: string;
    authenticityVerified: boolean;
    authenticityNotes: string | null;
    serviceHistory: string | null;
    productionYear: number | null;
    accessories: string | null;
    notes: string | null;
    media: string[];
  } | null;
  repairs: { id: string; ticketNumber: number; status: string; itemDescription: string; createdAt: string }[];
  activeReservation: { customerName: string | null; expiresAt: string | null; note: string | null } | null;
  transfers: { fromLocationName: string | null; toLocationName: string | null; note: string | null; createdAt: string }[];
}

const NEXT_REPAIR_STATUSES: Record<RepairStatus, RepairStatus[]> = {
  received: ["in_progress", "cancelled"],
  in_progress: ["ready", "cancelled"],
  ready: ["cancelled"],
  closed: [],
  cancelled: [],
};

export interface WatchModel {
  id: string;
  name: string;
  sku: string | null;
  salePrice?: number | null;
}

export interface SerialUnit {
  id: string;
  itemId: string;
  itemName: string;
  serialNumber: string;
  status: SerialStatus;
  unitCost: number | null;
  salePrice?: number | null;
  warrantyMonths: number;
  soldAt: string | null;
  warrantyStart: string | null;
  warrantyEnd: string | null;
  preOwned: boolean;
  conditionGrade: string | null;
  boxAndPapers: boolean;
}

export interface RepairTicket {
  id: string;
  ticketNumber: number;
  serialId: string | null;
  itemDescription: string;
  reportedIssue: string | null;
  status: RepairStatus;
  underWarranty: boolean;
  nonCoveredReason: string | null;
  laborCharge: number;
  vatPercent: number;
  estimatedTotalRial: number;
  estimatedLaborRial: number;
  estimatedPartsRial: number;
  estimatedDiscountRial: number;
  estimatedVatRial: number;
  estimateVersion: number;
  estimateApprovedVersion: number | null;
  estimateApprovedAt: string | null;
  closedAt: string | null;
  createdAt: string;
}

export interface RepairPart {
  id: string;
  description: string;
  quantity: string;
  unitCost: number;
  charge: number;
  source: "stock" | "external";
}

export interface SerialReturn {
  id: string;
  orderId: string;
  serialId: string;
  serialNumber: string;
  itemName: string;
  status: string;
  disposition: string | null;
  reason: string;
  inspectionNotes: string | null;
  refundMethod: string | null;
  refundAmount: string | null;
  createdAt: string;
  dispositionedAt: string | null;
}

export interface SerialReservation {
  id: string;
  serialId: string;
  serialNumber: string;
  itemName: string;
  customerId: string;
  customerName: string | null;
  status: string;
  expiresAt: string | null;
  note: string | null;
  releaseReason: string | null;
  createdAt: string;
}

export interface ServiceReminder {
  serialId: string;
  serialNumber: string;
  itemName: string;
  customerName: string | null;
  customerPhone: string | null;
  lastServiceDate: string | null;
  referenceDate: string;
  state: ServiceReminderState;
}

interface ReportPayload {
  warranty: {
    rows: {
      serialId: string;
      serialNumber: string;
      itemName: string;
      soldAt: string | null;
      startDate: string;
      endDate: string;
      months: number;
      state: "active" | "expiring" | "expired" | "none";
    }[];
    counts: Record<string, number>;
  };
  repairs: {
    rows: {
      ticketId: string;
      ticketNumber: number;
      itemDescription: string;
      status: RepairStatus;
      underWarranty: boolean;
      net: number;
      partsCost: number;
    }[];
    byStatus: Record<string, number>;
    totals: { revenue: number; partsCost: number; margin: number };
  };
}

type TabKey = "units" | "repairs" | "returns" | "reservations" | "reminders" | "reports";
type UnitDetailTab = "info" | "sale_price" | "preowned" | "transfer" | "history";
type RepairDetailTab = "info" | "parts" | "estimate";

type ActiveDrawer =
  | { kind: "none" }
  | { kind: "add_model" }
  | { kind: "add_unit" }
  | { kind: "add_repair" }
  | { kind: "add_return" }
  | { kind: "add_reservation" }
  | { kind: "unit_detail"; unitId: string }
  | { kind: "repair_detail"; ticketId: string }
  | { kind: "return_detail"; returnId: string }
  | { kind: "reservation_detail"; reservationId: string };

function watchErrorMessage(code: string | undefined): string {
  const map: Record<string, string> = {
    industry_mismatch: "این بخش فقط برای کسب‌وکارهای ساعت در دسترس است.",
    invalid_payment_method: "روش پرداخت نامعتبر است.",
    invalid_status: "وضعیت تیکت نامعتبر است.",
    serial_not_found: "دستگاه پیدا نشد.",
    ticket_not_found: "تیکت تعمیر پیدا نشد.",
  };
  return map[code ?? ""] ?? sharedErrorMessage(code);
}

function unitTone(status: SerialStatus): PillTone {
  if (status === "in_stock") return "success";
  if (status === "reserved" || status === "in_repair") return "warn";
  if (status === "supplier_returned" || status === "written_off") return "danger";
  return "neutral";
}

function repairTone(status: RepairStatus): PillTone {
  if (status === "ready") return "success";
  if (status === "in_progress") return "warn";
  if (status === "cancelled") return "danger";
  return "neutral";
}

function returnTone(status: string): PillTone {
  if (status === "dispositioned") return "success";
  if (status === "requested" || status === "received_for_inspection") return "warn";
  return "neutral";
}

export function WatchV20Workspace({ canImportExcel = false, canEditProduct = false }: { canImportExcel?: boolean; canEditProduct?: boolean }) {
  const money = useMoney();
  const [models, setModels] = useState<WatchModel[] | null>(null);
  const [units, setUnits] = useState<SerialUnit[] | null>(null);
  const [canSeeCost, setCanSeeCost] = useState(false);
  const [tickets, setTickets] = useState<RepairTicket[] | null>(null);
  const [returns, setReturns] = useState<SerialReturn[] | null>(null);
  const [reservations, setReservations] = useState<SerialReservation[] | null>(null);
  const [reminders, setReminders] = useState<ServiceReminder[] | null>(null);
  const [reports, setReports] = useState<ReportPayload | null>(null);
  const [reportsFailed, setReportsFailed] = useState(false);

  const [tab, setTab] = useState<TabKey>("units");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | SerialStatus>("all");
  const [drawer, setDrawer] = useState<ActiveDrawer>({ kind: "none" });
  const [unitDetailTab, setUnitDetailTab] = useState<UnitDetailTab>("info");
  const [repairDetailTab, setRepairDetailTab] = useState<RepairDetailTab>("info");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Add model form
  const [modelName, setModelName] = useState("");
  const [modelSku, setModelSku] = useState("");
  const [modelSalePrice, setModelSalePrice] = useState("");
  const [serviceIntervalMonths, setServiceIntervalMonths] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [movement, setMovement] = useState("");
  const [caseDiameterMm, setCaseDiameterMm] = useState("");
  const [waterResistanceM, setWaterResistanceM] = useState("");

  // Add unit form
  const [unitItemId, setUnitItemId] = useState("");
  const [unitSerial, setUnitSerial] = useState("");
  const [unitCostInput, setUnitCostInput] = useState("");
  const [unitWarrantyMonths, setUnitWarrantyMonths] = useState("12");

  // Unit detail passport / edit / pre-owned / transfer
  const [unitDetail, setUnitDetail] = useState<SerialDetail | null>(null);
  const [unitDetailLoading, setUnitDetailLoading] = useState(false);
  const [editUnitCost, setEditUnitCost] = useState("");
  const [editUnitWarranty, setEditUnitWarranty] = useState("12");
  const [editModelSalePrice, setEditModelSalePrice] = useState("");
  const [editModelSaleReason, setEditModelSaleReason] = useState("");
  const [preGrade, setPreGrade] = useState("good");
  const [preBoxPapers, setPreBoxPapers] = useState(false);
  const [preSource, setPreSource] = useState<PreOwnedSourceValue>("customer_tradein");
  const [preParty, setPreParty] = useState<PickerCustomer | null>(null);
  const [preDocumentNo, setPreDocumentNo] = useState("");
  const [prePurchaseValue, setPrePurchaseValue] = useState("");
  const [preIntakeDate, setPreIntakeDate] = useState("");
  const [preAuthVerified, setPreAuthVerified] = useState(false);
  const [preAuthNotes, setPreAuthNotes] = useState("");
  const [preServiceHistory, setPreServiceHistory] = useState("");
  const [preProductionYear, setPreProductionYear] = useState("");
  const [preAccessories, setPreAccessories] = useState("");
  const [preNotes, setPreNotes] = useState("");
  const [destinations, setDestinations] = useState<{ id: string; name: string }[] | null>(null);
  const [transferToId, setTransferToId] = useState("");
  const [transferNote, setTransferNote] = useState("");

  // Add repair form
  const [repairDesc, setRepairDesc] = useState("");
  const [repairIssue, setRepairIssue] = useState("");
  const [repairSerialId, setRepairSerialId] = useState("");
  const [repairCustomer, setRepairCustomer] = useState<PickerCustomer | null>(null);
  const [repairLabor, setRepairLabor] = useState("0");
  const [repairVat, setRepairVat] = useState("");

  // Repair detail parts / estimate / close
  const [repairParts, setRepairParts] = useState<RepairPart[] | null>(null);
  const [partDesc, setPartDesc] = useState("");
  const [partQty, setPartQty] = useState("1");
  const [partCost, setPartCost] = useState("");
  const [partCharge, setPartCharge] = useState("");
  const [partSource, setPartSource] = useState<"stock" | "external">("stock");
  const [estLabor, setEstLabor] = useState("");
  const [estParts, setEstParts] = useState("");
  const [estDiscount, setEstDiscount] = useState("");
  const [closeLabor, setCloseLabor] = useState("");
  const [closeVat, setCloseVat] = useState("");
  const [closePayment, setClosePayment] = useState<RepairClosePaymentMethod>("cash");
  const [closeNonCovered, setCloseNonCovered] = useState("");

  // Return form & action state
  const [returnSerialId, setReturnSerialId] = useState("");
  const [returnReason, setReturnReason] = useState("");
  const [returnInspectNotes, setReturnInspectNotes] = useState("");
  const [returnDisposition, setReturnDisposition] = useState("");
  const [returnRefundMethod, setReturnRefundMethod] = useState("cash");

  // Reservation form & release state
  const [resSerialId, setResSerialId] = useState("");
  const [resCustomer, setResCustomer] = useState<PickerCustomer | null>(null);
  const [resExpiresAt, setResExpiresAt] = useState("");
  const [resNote, setResNote] = useState("");
  const [releaseReason, setReleaseReason] = useState("");

  const loadAll = useCallback(async () => {
    const [mRes, uRes, tRes, retRes, rsvRes, remRes] = await Promise.allSettled([
      api<{ items: WatchModel[] }>("/api/watch/items"),
      api<{ units: SerialUnit[]; canSeeCost?: boolean; error?: string; message?: string }>("/api/watch/units"),
      api<{ tickets: RepairTicket[] }>("/api/watch/repairs"),
      api<{ returns: SerialReturn[] }>("/api/watch/returns"),
      api<{ reservations: SerialReservation[] }>("/api/watch/reservations"),
      api<{ reminders: ServiceReminder[] }>("/api/watch/reminders"),
    ]);
    if (mRes.status === "fulfilled" && mRes.value.ok) setModels(mRes.value.data.items);
    else if (mRes.status === "fulfilled") setModels([]);

    if (uRes.status === "fulfilled" && uRes.value.ok) {
      setUnits(uRes.value.data.units);
      setCanSeeCost(Boolean(uRes.value.data.canSeeCost));
    }
    else if (uRes.status === "fulfilled") {
      setError(uRes.value.data.message || watchErrorMessage(uRes.value.data.error));
      setUnits([]);
    }

    if (tRes.status === "fulfilled" && tRes.value.ok) setTickets(tRes.value.data.tickets);
    else if (tRes.status === "fulfilled") setTickets([]);

    if (retRes.status === "fulfilled" && retRes.value.ok) setReturns(retRes.value.data.returns);
    else if (retRes.status === "fulfilled") setReturns([]);

    if (rsvRes.status === "fulfilled" && rsvRes.value.ok) setReservations(rsvRes.value.data.reservations);
    else if (rsvRes.status === "fulfilled") setReservations([]);

    if (remRes.status === "fulfilled" && remRes.value.ok) setReminders(remRes.value.data.reminders);
    else if (remRes.status === "fulfilled") setReminders([]);
  }, []);

  const loadReports = useCallback(async () => {
    setReportsFailed(false);
    const res = await api<ReportPayload>("/api/watch/reports");
    if (res.ok && res.data.warranty && res.data.repairs) setReports(res.data);
    else setReportsFailed(true);
  }, []);

  useEffect(() => {
    void loadAll();
    void loadReports();
  }, [loadAll, loadReports]);

  async function runAction(
    fn: () => Promise<{ ok: boolean; data: { error?: string; message?: string } }>,
  ): Promise<boolean> {
    setBusy(true);
    setError("");
    const res = await fn();
    setBusy(false);
    if (!res.ok) {
      setError(res.data.message || watchErrorMessage(res.data.error));
      return false;
    }
    await Promise.all([loadAll(), loadReports()]);
    return true;
  }

  const selectedUnit = useMemo(
    () =>
      drawer.kind === "unit_detail" && units
        ? units.find((u) => u.id === drawer.unitId) ?? null
        : null,
    [drawer, units],
  );

  const selectedTicket = useMemo(
    () =>
      drawer.kind === "repair_detail" && tickets
        ? tickets.find((t) => t.id === drawer.ticketId) ?? null
        : null,
    [drawer, tickets],
  );

  const selectedReturn = useMemo(
    () =>
      drawer.kind === "return_detail" && returns
        ? returns.find((r) => r.id === drawer.returnId) ?? null
        : null,
    [drawer, returns],
  );

  const selectedReservation = useMemo(
    () =>
      drawer.kind === "reservation_detail" && reservations
        ? reservations.find((r) => r.id === drawer.reservationId) ?? null
        : null,
    [drawer, reservations],
  );

  const unitDetailReqIdRef = useRef(0);
  const loadUnitDetail = useCallback(async (unitId: string) => {
    const reqId = ++unitDetailReqIdRef.current;
    setUnitDetailLoading(true);
    const res = await api<{ detail: SerialDetail }>(`/api/watch/units/${unitId}/detail`);
    if (reqId !== unitDetailReqIdRef.current) return;
    setUnitDetailLoading(false);
    if (res.ok && res.data.detail) setUnitDetail(res.data.detail);
  }, []);

  function openUnitDetail(unit: SerialUnit) {
    setUnitDetailTab("info");
    setUnitDetail(null);
    setEditUnitCost(unit.unitCost ? String(money.toInput(unit.unitCost)) : "");
    setEditUnitWarranty(String(unit.warrantyMonths));
    setEditModelSalePrice(unit.salePrice ? String(money.toInput(unit.salePrice)) : "");
    setEditModelSaleReason("");
    setPreGrade(unit.conditionGrade ?? "good");
    setPreBoxPapers(unit.boxAndPapers);
    setPreSource("customer_tradein");
    setPreParty(null);
    setPreDocumentNo("");
    setPrePurchaseValue("");
    setPreIntakeDate("");
    setPreAuthVerified(false);
    setPreAuthNotes("");
    setPreServiceHistory("");
    setPreProductionYear("");
    setPreAccessories("");
    setPreNotes("");
    setDestinations(null);
    setTransferToId("");
    setTransferNote("");
    setDrawer({ kind: "unit_detail", unitId: unit.id });
    void loadUnitDetail(unit.id);
    if (unit.status === "in_stock") {
      api<{ destinations: { id: string; name: string }[] }>(`/api/watch/units/${unit.id}/transfer`).then(
        ({ ok, data }) => {
          if (ok) {
            setDestinations(data.destinations);
            setTransferToId(data.destinations[0]?.id ?? "");
          }
        },
      );
    }
  }

  const loadRepairParts = useCallback(async (ticketId: string) => {
    const res = await api<{ parts: RepairPart[] }>(`/api/watch/repairs/${ticketId}`);
    if (res.ok) setRepairParts(res.data.parts);
  }, []);

  function openRepairDetail(ticket: RepairTicket) {
    setRepairDetailTab("info");
    setRepairParts(null);
    setEstLabor(String(money.toInput(ticket.estimatedLaborRial)));
    setEstParts(String(money.toInput(ticket.estimatedPartsRial)));
    setEstDiscount(String(money.toInput(ticket.estimatedDiscountRial)));
    setCloseLabor(String(money.toInput(ticket.laborCharge)));
    setCloseVat(String(ticket.vatPercent));
    setClosePayment("cash");
    setCloseNonCovered(ticket.nonCoveredReason ?? "");
    setDrawer({ kind: "repair_detail", ticketId: ticket.id });
    void loadRepairParts(ticket.id);
  }

  async function submitAddModel(e: React.FormEvent) {
    e.preventDefault();
    if (!modelName.trim()) return;
    let salePriceRial: number | null = null;
    if (modelSalePrice.trim()) {
      const parsed = money.tryParse(modelSalePrice);
      if (!parsed.ok || parsed.rial <= 0) {
        setError("قیمت فروش باید عدد صحیح و بیشتر از صفر باشد.");
        return;
      }
      salePriceRial = parsed.rial;
    }
    const ok = await runAction(() =>
      api("/api/watch/items", {
        method: "POST",
        body: JSON.stringify({
          name: modelName.trim(),
          sku: modelSku.trim() || null,
          salePrice: salePriceRial,
          serviceIntervalMonths: serviceIntervalMonths.trim() ? Number(serviceIntervalMonths) : null,
          attributes: {
            referenceNo: referenceNo.trim() || null,
            movement: movement || null,
            caseDiameterMm: caseDiameterMm.trim() ? Number(caseDiameterMm) : null,
            waterResistanceM: waterResistanceM.trim() ? Number(waterResistanceM) : null,
          },
        }),
      }),
    );
    if (ok) {
      setModelName("");
      setModelSku("");
      setModelSalePrice("");
      setServiceIntervalMonths("");
      setReferenceNo("");
      setMovement("");
      setCaseDiameterMm("");
      setWaterResistanceM("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitAddUnit(e: React.FormEvent) {
    e.preventDefault();
    if (!unitItemId || !unitSerial.trim()) return;
    const ok = await runAction(() =>
      api("/api/watch/units", {
        method: "POST",
        body: JSON.stringify({
          itemId: unitItemId,
          serialNumber: unitSerial.trim(),
          unitCost: unitCostInput.trim() ? money.fromInput(Math.max(0, Math.round(Number(unitCostInput)))) : null,
          warrantyMonths: Number(unitWarrantyMonths || 0),
        }),
      }),
    );
    if (ok) {
      setUnitSerial("");
      setUnitCostInput("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitEditUnit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUnit) return;
    await runAction(() =>
      api(`/api/watch/units/${selectedUnit.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(canSeeCost
            ? { unitCost: editUnitCost.trim() ? money.fromInput(Math.max(0, Math.round(Number(editUnitCost)))) : null }
            : {}),
          warrantyMonths: Number(editUnitWarranty || 0),
        }),
      }),
    );
  }

  async function submitModelSalePrice(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUnit) return;
    const parsed = money.tryParse(editModelSalePrice);
    if (!parsed.ok || parsed.rial <= 0) {
      setError("قیمت فروش باید عدد صحیح و بیشتر از صفر باشد.");
      return;
    }
    const ok = await runAction(() =>
      api(`/api/watch/items/${selectedUnit.itemId}/price`, {
        method: "PATCH",
        body: JSON.stringify({
          salePrice: parsed.rial,
          reason: editModelSaleReason.trim() || null,
        }),
      }),
    );
    if (ok) {
      setEditModelSaleReason("");
    }
  }

    async function submitPreOwned(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUnit) return;
    const ok = await runAction(() =>
      api(`/api/watch/units/${selectedUnit.id}/pre-owned`, {
        method: "POST",
        body: JSON.stringify({
          conditionGrade: preGrade,
          boxAndPapers: preBoxPapers,
          source: preSource,
          partyId: preParty?.id ?? null,
          documentNo: preDocumentNo.trim() || null,
          purchaseValueRial: prePurchaseValue
            ? money.fromInput(Math.max(0, Math.round(Number(prePurchaseValue))))
            : 0,
          intakeDate: preIntakeDate || null,
          authenticityVerified: preAuthVerified,
          authenticityNotes: preAuthNotes.trim() || null,
          serviceHistory: preServiceHistory.trim() || null,
          productionYear: preProductionYear.trim() ? Number(preProductionYear) : null,
          accessories: preAccessories.trim() || null,
          notes: preNotes.trim() || null,
        }),
      }),
    );
    if (ok) void loadUnitDetail(selectedUnit.id);
  }

  async function submitTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedUnit || !transferToId) return;
    const ok = await runAction(() =>
      api(`/api/watch/units/${selectedUnit.id}/transfer`, {
        method: "POST",
        body: JSON.stringify({ toLocationId: transferToId, note: transferNote.trim() || null }),
      }),
    );
    if (ok) setDrawer({ kind: "none" });
  }

  async function submitAddRepair(e: React.FormEvent) {
    e.preventDefault();
    if (!repairDesc.trim()) return;
    const ok = await runAction(() =>
      api("/api/watch/repairs", {
        method: "POST",
        body: JSON.stringify({
          itemDescription: repairDesc.trim(),
          reportedIssue: repairIssue.trim() || null,
          serialId: repairSerialId || null,
          customerId: repairCustomer?.id || null,
          laborCharge: money.fromInput(Math.max(0, Math.round(Number(repairLabor || 0)))),
          vatPercent: repairVat.trim() === "" ? undefined : Number(repairVat),
        }),
      }),
    );
    if (ok) {
      setRepairDesc("");
      setRepairIssue("");
      setRepairSerialId("");
      setRepairCustomer(null);
      setRepairLabor("0");
      setRepairVat("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitAddPart(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTicket || !partDesc.trim()) return;
    const ok = await runAction(() =>
      api(`/api/watch/repairs/${selectedTicket.id}/parts`, {
        method: "POST",
        body: JSON.stringify({
          description: partDesc.trim(),
          quantity: partQty || "1",
          unitCost: money.fromInput(Math.max(0, Math.round(Number(partCost || 0)))),
          charge: money.fromInput(Math.max(0, Math.round(Number(partCharge || 0)))),
          source: partSource,
        }),
      }),
    );
    if (ok) {
      setPartDesc("");
      setPartQty("1");
      setPartCost("");
      setPartCharge("");
      void loadRepairParts(selectedTicket.id);
    }
  }

  async function submitEstimate(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTicket) return;
    await runAction(() =>
      api(`/api/watch/repairs/${selectedTicket.id}/estimate`, {
        method: "PUT",
        body: JSON.stringify({
          laborRial: money.fromInput(Math.max(0, Math.round(Number(estLabor || 0)))),
          partsRial: money.fromInput(Math.max(0, Math.round(Number(estParts || 0)))),
          discountRial: money.fromInput(Math.max(0, Math.round(Number(estDiscount || 0)))),
        }),
      }),
    );
  }

  async function submitCloseTicket(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTicket) return;
    const saved = await runAction(() =>
      api(`/api/watch/repairs/${selectedTicket.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          laborCharge: money.fromInput(Math.max(0, Math.round(Number(closeLabor || 0)))),
          vatPercent: Number(closeVat || 0),
          ...(selectedTicket.underWarranty ? { nonCoveredReason: closeNonCovered.trim() || null } : {}),
        }),
      }),
    );
    if (!saved) return;
    const ok = await runAction(() =>
      api(`/api/watch/repairs/${selectedTicket.id}/close`, {
        method: "POST",
        body: JSON.stringify({ paymentMethod: closePayment }),
      }),
    );
    if (ok) setDrawer({ kind: "none" });
  }

  async function submitReturnRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!returnSerialId || !returnReason.trim()) return;
    const ok = await runAction(() =>
      api("/api/watch/returns", {
        method: "POST",
        body: JSON.stringify({ serialId: returnSerialId, reason: returnReason.trim() }),
      }),
    );
    if (ok) {
      setReturnSerialId("");
      setReturnReason("");
      setDrawer({ kind: "none" });
    }
  }

  async function submitReservation(e: React.FormEvent) {
    e.preventDefault();
    if (!resSerialId || !resCustomer) return;
    const ok = await runAction(() =>
      api("/api/watch/reservations", {
        method: "POST",
        body: JSON.stringify({
          serialId: resSerialId,
          customerId: resCustomer.id,
          expiresAt: resExpiresAt || null,
          note: resNote.trim() || null,
        }),
      }),
    );
    if (ok) {
      setResSerialId("");
      setResCustomer(null);
      setResExpiresAt("");
      setResNote("");
      setDrawer({ kind: "none" });
    }
  }

  const metrics = useMemo(() => {
    const allUnits = units ?? [];
    const inStock = allUnits.filter((u) => u.status === "in_stock");
    const reserved = allUnits.filter((u) => u.status === "reserved");
    const inRepair = allUnits.filter((u) => u.status === "in_repair");
    const stockCostTotal = inStock.reduce((sum, u) => sum + (u.unitCost ?? 0), 0);
    const openRepairs = (tickets ?? []).filter(
      (t) => t.status !== "closed" && t.status !== "cancelled",
    );
    const overdueReminders = (reminders ?? []).filter((r) => r.state === "overdue");
    const total = Math.max(1, allUnits.length);
    return {
      inStockCount: inStock.length,
      reservedCount: reserved.length,
      inRepairCount: inRepair.length,
      stockCostTotal,
      openRepairsCount: openRepairs.length,
      overdueCount: overdueReminders.length,
      pctInStock: Math.round((inStock.length / total) * 100),
      pctReserved: Math.round((reserved.length / total) * 100),
      pctRepair: Math.round((inRepair.length / total) * 100),
    };
  }, [units, tickets, reminders]);

  const filteredUnits = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("fa");
    return (units ?? []).filter((u) => {
      if (statusFilter !== "all" && u.status !== statusFilter) return false;
      if (!q) return true;
      return (
        u.itemName.toLocaleLowerCase("fa").includes(q) ||
        u.serialNumber.toLowerCase().includes(q)
      );
    });
  }, [units, statusFilter, search]);

  const unitColumns: readonly SpecialColumn<SerialUnit>[] = [
    {
      key: "name",
      label: "مدل و شماره سریال",
      render: (u) => (
        <div>
          <span className={styles.cellTitle}>{u.itemName}</span>
          <span className={styles.cellSub}>
            <span className={styles.codeChip}>{u.serialNumber}</span>
            {u.preOwned ? " · دست‌دوم" : ""}
          </span>
        </div>
      ),
    },
    {
      key: "salePrice",
      label: "قیمت فروش مدل",
      numeric: true,
      render: (u) => (u.salePrice ? money.format(u.salePrice) : "ثبت‌نشده"),
    },
    ...(canSeeCost
      ? [
          {
            key: "cost",
            label: "بهای تمام‌شده",
            numeric: true,
            render: (u: SerialUnit) => (u.unitCost ? money.format(u.unitCost) : "تعیین نشده"),
          } satisfies SpecialColumn<SerialUnit>,
        ]
      : []),
    {
      key: "warranty",
      label: "گارانتی",
      render: (u) => `${toPersianDigits(u.warrantyMonths)} ماه`,
    },
    {
      key: "soldAt",
      label: "فروش / پایان گارانتی",
      hideOnMobileCard: true,
      render: (u) =>
        u.soldAt
          ? `${formatJalali(u.soldAt, { withMonthName: true })}${u.warrantyEnd ? ` تا ${formatJalali(u.warrantyEnd, { withMonthName: true })}` : ""}`
          : "—",
    },
    {
      key: "status",
      label: "وضعیت",
      render: (u) => (
        <SpecialStatusPill tone={unitTone(u.status)}>
          {SERIAL_STATUS_LABELS[u.status]}
        </SpecialStatusPill>
      ),
    },
  ];

  const loading = units === null || models === null || tickets === null;

  return (
    <div className={styles.workspace}>
      <SpecialCommandHeader
        title="ساعت"
        subtitle="مدل‌ها و دستگاه‌های سریال‌دار، فروش با گارانتی، تعمیرات و یادآوری سرویس."
        syncPill={
          <span>
            موجود در انبار: <b className={styles.num}>{toPersianDigits(metrics.inStockCount)} دستگاه</b>
          </span>
        }
        actions={
          <>
            {canImportExcel ? (
              <Link href="/settings/data-transfer?import=catalogue" className={styles.btn}>
                <UploadIcon size={14} aria-hidden="true" />
                ورود از اکسل
              </Link>
            ) : null}
            <button
              type="button"
              className={styles.btn}
              onClick={() => setDrawer({ kind: "add_model" })}
            >
              افزودن مدل
            </button>
            <button
              type="button"
              className={cn(styles.btn, styles.btnPrimary)}
              onClick={() => {
                setUnitItemId(models?.[0]?.id ?? "");
                setDrawer({ kind: "add_unit" });
              }}
            >
              <PlusIcon size={14} aria-hidden="true" />
              ثبت دستگاه
            </button>
            <KnowledgeHelpButton section="watch" />
          </>
        }
        badges={
          <>
            <SpecialStatusPill tone="success">
              موجود: {toPersianDigits(metrics.inStockCount)}
            </SpecialStatusPill>
            <SpecialStatusPill tone="warn">
              تعمیر باز: {toPersianDigits(metrics.openRepairsCount)}
            </SpecialStatusPill>
          </>
        }
        onBranchChange={() => {
          void loadAll();
          void loadReports();
        }}
      />

      <SpecialErrorBanner message={drawer.kind === "none" ? error : ""} onDismiss={() => setError("")} />

      <SpecialHero
        badges={[
          { text: "ساعت · ردیابی سریالی و گارانتی", tone: "primary" },
          { text: `${toPersianDigits(models?.length ?? 0)} مدل ثبت‌شده`, tone: "neutral" },
        ]}
        title={canSeeCost ? "ارزش بهای تمام‌شده دستگاه‌های موجود در انبار" : "موجودی فعال دستگاه‌های ساعت"}
        amount={
          canSeeCost
            ? money.formatText(String(metrics.stockCostTotal), { withUnit: false })
            : toPersianDigits(metrics.inStockCount)
        }
        unit={canSeeCost ? money.unitLabel : "دستگاه موجود"}
        meta={
          <span>
            کل دستگاه‌های ثبت‌شده: <b className={styles.num}>{toPersianDigits(units?.length ?? 0)} سریال</b>
          </span>
        }
        stats={[
          {
            label: "دستگاه‌های موجود",
            value: `${toPersianDigits(metrics.inStockCount)} دستگاه`,
            sub: `${toPersianDigits(metrics.reservedCount)} رزرو شده`,
            onClick: () => {
              setTab("units");
              setStatusFilter("in_stock");
            },
          },
          {
            label: "تیکت‌های تعمیر باز",
            value: `${toPersianDigits(metrics.openRepairsCount)} تیکت`,
            sub: `${toPersianDigits(metrics.inRepairCount)} سریال در تعمیر`,
            onClick: () => setTab("repairs"),
          },
          {
            label: "سرویس‌های گذشته از موعد",
            value: `${toPersianDigits(metrics.overdueCount)} مورد`,
            sub: `${toPersianDigits(reminders?.length ?? 0)} یادآوری فعال`,
            onClick: () => setTab("reminders"),
          },
        ]}
        ledgerTitle="توزیع وضعیت سریال‌ها"
        meters={[
          {
            label: "نسبت موجود / رزرو / تعمیر",
            value: `${toPersianDigits(units?.length ?? 0)} سریال`,
            segments: [
              { label: `موجود (${toPersianDigits(metrics.pctInStock)}٪)`, pct: metrics.pctInStock, tone: "ok", color: "#3ea654" },
              { label: `رزرو (${toPersianDigits(metrics.pctReserved)}٪)`, pct: metrics.pctReserved, tone: "warn", color: "#f0b429" },
              { label: `در تعمیر (${toPersianDigits(metrics.pctRepair)}٪)`, pct: metrics.pctRepair, tone: "bad", color: "#f97066" },
            ],
          },
        ]}
        ledgerList={[
          { label: "درآمد تعمیرات بسته‌شده", value: reports ? money.format(reports.repairs.totals.revenue) : "—" },
          { label: "حاشیهٔ تعمیرات", value: reports ? <bdi dir="ltr">{money.format(reports.repairs.totals.margin)}</bdi> : "—" },
          { label: "مرجوعی‌های ثبت‌شده", value: toPersianDigits(returns?.length ?? 0) },
        ]}
      />

      <SpecialWorkspaceTabs
        ariaLabel="بخش‌های ساعت"
        activeKey={tab}
        onChange={setTab}
        tabs={[
          { key: "units", label: "دستگاه‌ها", count: units?.length, icon: <WatchIcon size={14} aria-hidden="true" /> },
          { key: "repairs", label: "تعمیرات", count: tickets?.length, icon: <WrenchIcon size={14} aria-hidden="true" /> },
          { key: "returns", label: "مرجوعی‌ها", count: returns?.length, icon: <RotateCcwIcon size={14} aria-hidden="true" /> },
          { key: "reservations", label: "رزروها", count: reservations?.length, icon: <BookmarkIcon size={14} aria-hidden="true" /> },
          { key: "reminders", label: "یادآوری سرویس", count: reminders?.length, icon: <BellIcon size={14} aria-hidden="true" /> },
          { key: "reports", label: "گزارش‌ها", icon: <BarChart3Icon size={14} aria-hidden="true" /> },
        ]}
      />

      {loading ? (
        <SpecialTableSkeleton rows={6} label="در حال بارگذاری بخش ساعت" />
      ) : null}

      {!loading && tab === "units" ? (
        <section className={styles.panel} aria-label="دستگاه‌های سریال‌دار">
          <div className={styles.panelHeading}>
            <div>
              <h2>دستگاه‌های سریال‌دار</h2>
              <p>برای ویرایش بها و گارانتی، ثبت دست‌دوم، انتقال شعبه یا مشاهدهٔ تاریخچه روی ردیف کلیک کنید.</p>
            </div>
            <div className={styles.panelActions}>
              <Link href="/accounting/pos" className={styles.btn}>
                فروش در فاکتور
              </Link>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => {
                  setUnitItemId(models[0]?.id ?? "");
                  setDrawer({ kind: "add_unit" });
                }}
              >
                <PlusIcon size={14} aria-hidden="true" />
                ثبت دستگاه
              </button>
            </div>
          </div>

          <div className={styles.toolbar}>
            <div className={styles.toolbarStart}>
              <SpecialSearchInput
                value={search}
                onChange={setSearch}
                placeholder="جستجوی مدل یا شماره سریال..."
                ariaLabel="جستجو در دستگاه‌های ساعت"
              />
              <SpecialChipGroup
                ariaLabel="فیلتر وضعیت دستگاه"
                activeKey={statusFilter}
                onChange={setStatusFilter}
                chips={[
                  { key: "all", label: "همه", count: units.length },
                  { key: "in_stock", label: "موجود", count: units.filter((u) => u.status === "in_stock").length },
                  { key: "reserved", label: "رزرو", count: units.filter((u) => u.status === "reserved").length },
                  { key: "in_repair", label: "در تعمیر", count: units.filter((u) => u.status === "in_repair").length },
                  { key: "sold", label: "فروخته‌شده", count: units.filter((u) => u.status === "sold").length },
                ]}
              />
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست دستگاه‌های سریال‌دار"
            columns={unitColumns}
            rows={filteredUnits}
            rowKey={(u) => u.id}
            selectedKey={selectedUnit?.id ?? null}
            onRowClick={openUnitDetail}
            emptyTitle="دستگاهی ثبت نشده است"
            emptyDescription="ابتدا یک مدل ساعت تعریف کنید و سپس سریال دستگاه‌ها را ثبت نمایید."
          />
        </section>
      ) : null}

      {!loading && tab === "repairs" ? (
        <section className={styles.panel} aria-label="تیکت‌های تعمیر">
          <div className={styles.panelHeading}>
            <div>
              <h2>تیکت‌های تعمیر</h2>
              <p>برای مدیریت قطعات، برآورد هزینه، تغییر وضعیت و تسویه روی هر تیکت کلیک کنید.</p>
            </div>
            <div className={styles.panelActions}>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_repair" })}
              >
                <PlusIcon size={14} aria-hidden="true" />
                پذیرش تعمیر جدید
              </button>
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست تیکت‌های تعمیر ساعت"
            rows={tickets}
            rowKey={(t) => t.id}
            selectedKey={selectedTicket?.id ?? null}
            onRowClick={openRepairDetail}
            columns={[
              {
                key: "ticket",
                label: "تیکت و شرح دستگاه",
                render: (t) => (
                  <div>
                    <span className={styles.cellTitle}>
                      تیکت #{formatPersianNumber(t.ticketNumber)} — {t.itemDescription}
                    </span>
                    <span className={styles.cellSub}>{t.reportedIssue ?? "بدون توضیح خرابی"}</span>
                  </div>
                ),
              },
              {
                key: "warranty",
                label: "گارانتی",
                render: (t) =>
                  t.underWarranty ? (
                    <SpecialStatusPill tone="success">تحت گارانتی</SpecialStatusPill>
                  ) : (
                    <SpecialStatusPill>آزاد</SpecialStatusPill>
                  ),
              },
              {
                key: "estimate",
                label: "برآورد / اجرت",
                numeric: true,
                render: (t) =>
                  t.estimatedTotalRial > 0
                    ? money.format(t.estimatedTotalRial)
                    : money.format(t.laborCharge),
              },
              {
                key: "date",
                label: "تاریخ پذیرش",
                hideOnMobileCard: true,
                render: (t) => formatJalali(t.createdAt, { withMonthName: true }),
              },
              {
                key: "status",
                label: "وضعیت",
                render: (t) => (
                  <SpecialStatusPill tone={repairTone(t.status)}>
                    {REPAIR_STATUS_LABELS[t.status]}
                  </SpecialStatusPill>
                ),
              },
            ]}
            emptyTitle="تیکت تعمیری ثبت نشده است"
          />
        </section>
      ) : null}

      {!loading && tab === "returns" ? (
        <section className={styles.panel} aria-label="مرجوعی‌های سریالی">
          <div className={styles.panelHeading}>
            <div>
              <h2>مرجوعی‌های سریالی</h2>
              <p>درخواست مرجوعی، بازرسی فیزیکی و تعیین‌تکلیف با برگشت مالی یکپارچه.</p>
            </div>
            <div className={styles.panelActions}>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_return" })}
              >
                <PlusIcon size={14} aria-hidden="true" />
                ثبت درخواست مرجوعی
              </button>
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست مرجوعی‌های سریالی"
            rows={returns ?? []}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setReturnInspectNotes(r.inspectionNotes ?? "");
              setReturnDisposition(r.disposition ?? "");
              setReturnRefundMethod(r.refundMethod ?? "cash");
              setDrawer({ kind: "return_detail", returnId: r.id });
            }}
            columns={[
              {
                key: "item",
                label: "دستگاه و سریال",
                render: (r) => (
                  <div>
                    <span className={styles.cellTitle}>{r.itemName}</span>
                    <span className={styles.cellSub}>
                      <span className={styles.codeChip}>{r.serialNumber}</span>
                    </span>
                  </div>
                ),
              },
              { key: "reason", label: "دلیل مرجوعی", render: (r) => r.reason },
              {
                key: "disposition",
                label: "تعیین‌تکلیف",
                render: (r) => (r.disposition ? DISPOSITION_LABELS[r.disposition] ?? r.disposition : "—"),
              },
              {
                key: "status",
                label: "وضعیت",
                render: (r) => (
                  <SpecialStatusPill tone={returnTone(r.status)}>
                    {RETURN_STATUS_LABELS[r.status] ?? r.status}
                  </SpecialStatusPill>
                ),
              },
            ]}
            emptyTitle="مرجوعی ثبت نشده است"
          />
        </section>
      ) : null}

      {!loading && tab === "reservations" ? (
        <section className={styles.panel} aria-label="رزروها">
          <div className={styles.panelHeading}>
            <div>
              <h2>رزروها</h2>
              <p>دستگاه رزروشده فقط برای همان مشتری قابل فروش است و با صدور فاکتور تبدیل به فروش می‌شود.</p>
            </div>
            <div className={styles.panelActions}>
              <button
                type="button"
                className={cn(styles.btn, styles.btnPrimary)}
                onClick={() => setDrawer({ kind: "add_reservation" })}
              >
                <PlusIcon size={14} aria-hidden="true" />
                ثبت رزرو جدید
              </button>
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست رزروهای ساعت"
            rows={reservations ?? []}
            rowKey={(r) => r.id}
            onRowClick={(r) => {
              setReleaseReason("");
              setDrawer({ kind: "reservation_detail", reservationId: r.id });
            }}
            columns={[
              {
                key: "item",
                label: "دستگاه و سریال",
                render: (r) => (
                  <div>
                    <span className={styles.cellTitle}>{r.itemName}</span>
                    <span className={styles.cellSub}>
                      <span className={styles.codeChip}>{r.serialNumber}</span>
                    </span>
                  </div>
                ),
              },
              { key: "customer", label: "مشتری", render: (r) => r.customerName ?? "—" },
              {
                key: "expires",
                label: "تاریخ انقضا",
                render: (r) => (r.expiresAt ? formatJalali(r.expiresAt, { withMonthName: true }) : "—"),
              },
              {
                key: "status",
                label: "وضعیت",
                render: (r) => (
                  <SpecialStatusPill tone={r.status === "active" ? "warn" : r.status === "converted" ? "success" : "neutral"}>
                    {RESERVATION_STATUS_LABELS[r.status] ?? r.status}
                  </SpecialStatusPill>
                ),
              },
            ]}
            emptyTitle="رزروی ثبت نشده است"
          />
        </section>
      ) : null}

      {!loading && tab === "reminders" ? (
        <section className={styles.panel} aria-label="یادآوری سرویس">
          <div className={styles.panelHeading}>
            <div>
              <h2>یادآوری سرویس</h2>
              <p>ساعت‌های فروخته‌شده‌ای که موعد سرویس دوره‌ای آن‌ها رسیده یا نزدیک است.</p>
            </div>
          </div>

          <SpecialDataTable
            caption="فهرست یادآوری‌های سرویس ساعت"
            rows={reminders ?? []}
            rowKey={(r) => r.serialId}
            columns={[
              {
                key: "item",
                label: "دستگاه و سریال",
                render: (r) => (
                  <div>
                    <span className={styles.cellTitle}>{r.itemName}</span>
                    <span className={styles.cellSub}>
                      <span className={styles.codeChip}>{r.serialNumber}</span>
                    </span>
                  </div>
                ),
              },
              {
                key: "customer",
                label: "مشتری",
                render: (r) => (
                  <span>
                    {r.customerName ?? "—"}
                    {r.customerPhone ? ` · ${toPersianDigits(r.customerPhone)}` : ""}
                  </span>
                ),
              },
              {
                key: "due",
                label: "موعد سرویس",
                render: (r) => formatJalali(r.referenceDate, { withMonthName: true }),
              },
              {
                key: "state",
                label: "وضعیت",
                render: (r) => (
                  <SpecialStatusPill tone={r.state === "overdue" ? "danger" : "warn"}>
                    {SERVICE_REMINDER_STATE_LABELS[r.state]}
                  </SpecialStatusPill>
                ),
              },
            ]}
            emptyTitle="ساعتی که نیاز به سرویس داشته باشد وجود ندارد"
          />
        </section>
      ) : null}

      {!loading && tab === "reports" ? (
        reportsFailed ? (
          <SpecialErrorBanner
            message="گزارش دریافت نشد؛ اتصال و دسترسی را بررسی کنید."
            onDismiss={() => void loadReports()}
          />
        ) : !reports ? (
          <SpecialTableSkeleton rows={5} label="در حال بارگذاری گزارش‌های ساعت" />
        ) : (
          <div className="space-y-4">
            <SpecialSummaryStrip
              items={[
                { label: "گارانتی معتبر", value: toPersianDigits(reports.warranty.counts.active ?? 0), tone: "primary" },
                { label: "گارانتی رو به پایان", value: toPersianDigits(reports.warranty.counts.expiring ?? 0), tone: "warn" },
                { label: "درآمد تعمیرات", value: money.format(reports.repairs.totals.revenue) },
                { label: "بهای قطعات", value: money.format(reports.repairs.totals.partsCost) },
                {
                  label: "حاشیهٔ تعمیرات",
                  value: <bdi dir="ltr">{money.format(reports.repairs.totals.margin)}</bdi>,
                  tone: reports.repairs.totals.margin >= 0 ? "primary" : "danger",
                },
              ]}
            />

            <section className={styles.panel} aria-label="گزارش گارانتی‌ها">
              <div className={styles.panelHeading}>
                <div>
                  <h2>گارانتی‌ها</h2>
                </div>
              </div>
              <SpecialDataTable
                caption="جدول گارانتی‌های صادرشده"
                rows={reports.warranty.rows}
                rowKey={(r) => r.serialId}
                columns={[
                  {
                    key: "item",
                    label: "دستگاه و سریال",
                    render: (r) => (
                      <div>
                        <span className={styles.cellTitle}>{r.itemName}</span>
                        <span className={styles.cellSub}><span className={styles.codeChip}>{r.serialNumber}</span></span>
                      </div>
                    ),
                  },
                  {
                    key: "period",
                    label: "بازهٔ گارانتی",
                    render: (r) =>
                      `${formatJalali(r.startDate, { withMonthName: true })} تا ${formatJalali(r.endDate, { withMonthName: true })} (${toPersianDigits(r.months)} ماه)`,
                  },
                  {
                    key: "state",
                    label: "وضعیت",
                    render: (r) => (
                      <SpecialStatusPill tone={r.state === "active" ? "success" : r.state === "expiring" ? "warn" : "neutral"}>
                        {WARRANTY_STATE_LABELS[r.state] ?? r.state}
                      </SpecialStatusPill>
                    ),
                  },
                ]}
                emptyTitle="هنوز گارانتی‌ای صادر نشده است"
              />
            </section>

            <section className={styles.panel} aria-label="گزارش تعمیرات">
              <div className={styles.panelHeading}>
                <div>
                  <h2>گزارش تعمیرات</h2>
                  <p>درآمد و بهای قطعات فقط برای تیکت‌های بسته‌شده محاسبه می‌شود.</p>
                </div>
              </div>
              <SpecialDataTable
                caption="جدول گزارش مالی تعمیرات"
                rows={reports.repairs.rows}
                rowKey={(r) => r.ticketId}
                columns={[
                  {
                    key: "ticket",
                    label: "تیکت",
                    render: (r) => `تیکت #${formatPersianNumber(r.ticketNumber)} — ${r.itemDescription}`,
                  },
                  { key: "status", label: "وضعیت", render: (r) => REPAIR_STATUS_LABELS[r.status] },
                  { key: "net", label: "دریافتی", numeric: true, render: (r) => money.format(r.net) },
                  { key: "parts", label: "بهای قطعات", numeric: true, render: (r) => money.format(r.partsCost) },
                ]}
                emptyTitle="تیکتی ثبت نشده است"
              />
            </section>
          </div>
        )
      ) : null}

      {/* Unit Detail Drawer */}
      <SpecialDrawer
        open={drawer.kind === "unit_detail" && selectedUnit !== null}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title={selectedUnit?.itemName ?? "جزئیات دستگاه"}
        subtitle={selectedUnit ? `سریال ${selectedUnit.serialNumber}` : undefined}
        tabs={[
          { key: "info", label: canSeeCost ? "اطلاعات و بها" : "اطلاعات دستگاه" },
          { key: "sale_price", label: "قیمت فروش" },
          { key: "preowned", label: "سند دست‌دوم" },
          { key: "transfer", label: "انتقال شعبه" },
          { key: "history", label: "تاریخچه" },
        ]}
        activeTab={unitDetailTab}
        onTabChange={setUnitDetailTab}
        footer={
          selectedUnit ? (
            <>
              <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
                بستن
              </button>
              {canEditProduct ? (
                <Link href={`/accounting/products/${encodeURIComponent(selectedUnit.itemId)}`} className={styles.btn}>
                  جزئیات محصول
                </Link>
              ) : null}
              {selectedUnit.status === "in_stock" ? (
                <Link href="/accounting/pos" className={cn(styles.btn, styles.btnPrimary)}>
                  فروش در فاکتور
                </Link>
              ) : null}
            </>
          ) : null
        }
      >
        {selectedUnit && unitDetailTab === "info" ? (
          <>
            <SpecialMetaGrid
              items={[
                {
                  label: "وضعیت",
                  value: (
                    <SpecialStatusPill tone={unitTone(selectedUnit.status)}>
                      {SERIAL_STATUS_LABELS[selectedUnit.status]}
                    </SpecialStatusPill>
                  ),
                },
                { label: "شماره سریال", value: <span className={styles.codeChip}>{selectedUnit.serialNumber}</span> },
                { label: "قیمت فروش مدل", value: selectedUnit.salePrice ? money.format(selectedUnit.salePrice) : "ثبت‌نشده" },
                ...(canSeeCost
                  ? [{ label: "بهای تمام‌شده", value: selectedUnit.unitCost ? money.format(selectedUnit.unitCost) : "تعیین نشده" }]
                  : []),
                { label: "گارانتی", value: `${toPersianDigits(selectedUnit.warrantyMonths)} ماه` },
              ]}
            />
            {selectedUnit.status !== "sold" ? (
              <form onSubmit={submitEditUnit} className={styles.formGrid}>
                <div className={cn(styles.sectionTitle, styles.formSpan2)}>{canSeeCost ? "ویرایش بها و گارانتی" : "ویرایش گارانتی"}</div>
                {canSeeCost ? (
                  <SpecialField label={`بهای تمام‌شده (${money.unitLabel})`}>
                    <PersianNumberInput
                      className={styles.input}
                      dir="ltr"
                      inputMode="numeric"
                      value={editUnitCost}
                      onChange={(e) => setEditUnitCost(e.target.value)}
                    />
                  </SpecialField>
                ) : null}
                <SpecialField label="گارانتی (ماه)">
                  <PersianNumberInput
                    className={styles.input}
                    dir="ltr"
                    inputMode="numeric"
                    value={editUnitWarranty}
                    onChange={(e) => setEditUnitWarranty(e.target.value)}
                  />
                </SpecialField>
                <div className={styles.formSpan2}>
                  <button type="submit" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>
                    ذخیره
                  </button>
                </div>
              </form>
            ) : null}

            {unitDetailLoading && !unitDetail ? (
              <SpecialTableSkeleton rows={3} label="در حال خواندن شناسنامهٔ سریال" />
            ) : unitDetail ? (
              <div className="space-y-3 text-xs leading-6 text-muted-foreground">
                <section className={styles.lineCard}>
                  <div className={styles.sectionTitle}>شناسنامه و مشخصات مدل</div>
                  <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                    <div><dt className="inline font-medium">مدل: </dt><dd className="inline">{unitDetail.model.name}</dd></div>
                    {unitDetail.model.sku ? (
                      <div><dt className="inline font-medium">کد کالا: </dt><dd className="inline" dir="ltr">{unitDetail.model.sku}</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.referenceNo ? (
                      <div><dt className="inline font-medium">رفرنس: </dt><dd className="inline" dir="ltr">{unitDetail.model.attributes.referenceNo}</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.movement ? (
                      <div><dt className="inline font-medium">موتور: </dt><dd className="inline">{WATCH_MOVEMENT_LABELS[unitDetail.model.attributes.movement] ?? unitDetail.model.attributes.movement}</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.caseMaterial ? (
                      <div><dt className="inline font-medium">قاب: </dt><dd className="inline">{unitDetail.model.attributes.caseMaterial}</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.caseDiameterMm != null ? (
                      <div><dt className="inline font-medium">قطر قاب: </dt><dd className="inline">{toPersianDigits(String(unitDetail.model.attributes.caseDiameterMm))} میلی‌متر</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.waterResistanceM != null ? (
                      <div><dt className="inline font-medium">مقاومت آب: </dt><dd className="inline">{toPersianDigits(String(unitDetail.model.attributes.waterResistanceM))} متر</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.dialColor ? (
                      <div><dt className="inline font-medium">صفحه: </dt><dd className="inline">{unitDetail.model.attributes.dialColor}</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.braceletMaterial ? (
                      <div><dt className="inline font-medium">بند: </dt><dd className="inline">{unitDetail.model.attributes.braceletMaterial}</dd></div>
                    ) : null}
                    {unitDetail.model.attributes?.gender ? (
                      <div><dt className="inline font-medium">دسته‌بندی: </dt><dd className="inline">{WATCH_GENDER_LABELS[unitDetail.model.attributes.gender] ?? unitDetail.model.attributes.gender}</dd></div>
                    ) : null}
                    {unitDetail.model.serviceIntervalMonths != null ? (
                      <div><dt className="inline font-medium">فاصلهٔ سرویس: </dt><dd className="inline">{toPersianDigits(String(unitDetail.model.serviceIntervalMonths))} ماه</dd></div>
                    ) : null}
                  </dl>
                </section>

                {unitDetail.owner ? (
                  <section className={styles.lineCard}>
                    <div className={styles.sectionTitle}>مالک فعلی</div>
                    <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      <div><dt className="inline font-medium">نام: </dt><dd className="inline">{unitDetail.owner.name ?? "—"}</dd></div>
                      {unitDetail.owner.phone ? (
                        <div>
                          <dt className="inline font-medium">تلفن: </dt>
                          <dd className="inline">
                            <a href={`tel:${unitDetail.owner.phone}`} dir="ltr" className="underline-offset-2 hover:underline">
                              {toPersianDigits(unitDetail.owner.phone)}
                            </a>
                          </dd>
                        </div>
                      ) : null}
                      {unitDetail.owner.purchasedAt ? (
                        <div><dt className="inline font-medium">تاریخ خرید: </dt><dd className="inline">{formatJalali(unitDetail.owner.purchasedAt, { withMonthName: true })}</dd></div>
                      ) : null}
                    </dl>
                  </section>
                ) : null}

                {unitDetail.warranty ? (
                  <section className={styles.lineCard}>
                    <div className={styles.sectionTitle}>پنجرهٔ گارانتی</div>
                    <p className="mt-1">
                      {formatJalali(unitDetail.warranty.startDate, { withMonthName: true })} تا{" "}
                      {formatJalali(unitDetail.warranty.endDate, { withMonthName: true })}
                    </p>
                  </section>
                ) : null}

                {unitDetail.preOwnedIntake ? (
                  <section className={styles.lineCard}>
                    <div className={styles.sectionTitle}>سند دریافت دست‌دوم</div>
                    <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      <div>
                        <dt className="inline font-medium">منبع: </dt>
                        <dd className="inline">{PRE_OWNED_SOURCE_LABELS[unitDetail.preOwnedIntake.source] ?? unitDetail.preOwnedIntake.source}</dd>
                      </div>
                      {unitDetail.preOwnedIntake.partyName ? (
                        <div><dt className="inline font-medium">طرف معامله: </dt><dd className="inline">{unitDetail.preOwnedIntake.partyName}</dd></div>
                      ) : null}
                      {unitDetail.preOwnedIntake.documentNo ? (
                        <div><dt className="inline font-medium">سند: </dt><dd className="inline" dir="ltr">{unitDetail.preOwnedIntake.documentNo}</dd></div>
                      ) : null}
                      {canSeeCost && unitDetail.preOwnedIntake.purchaseValueRial > 0 ? (
                        <div><dt className="inline font-medium">ارزش خرید: </dt><dd className="inline">{money.format(unitDetail.preOwnedIntake.purchaseValueRial)}</dd></div>
                      ) : null}
                      <div>
                        <dt className="inline font-medium">تاریخ دریافت: </dt>
                        <dd className="inline">{formatJalali(unitDetail.preOwnedIntake.intakeDate, { withMonthName: true })}</dd>
                      </div>
                      <div>
                        <dt className="inline font-medium">اصالت: </dt>
                        <dd className="inline">{unitDetail.preOwnedIntake.authenticityVerified ? "بررسی و تأیید شده" : "بررسی نشده"}</dd>
                      </div>
                      {unitDetail.preOwnedIntake.authenticityNotes ? (
                        <div><dt className="inline font-medium">توضیح اصالت: </dt><dd className="inline">{unitDetail.preOwnedIntake.authenticityNotes}</dd></div>
                      ) : null}
                      {unitDetail.preOwnedIntake.productionYear != null ? (
                        <div><dt className="inline font-medium">سال ساخت: </dt><dd className="inline">{toPersianDigits(String(unitDetail.preOwnedIntake.productionYear))}</dd></div>
                      ) : null}
                      {unitDetail.preOwnedIntake.accessories ? (
                        <div><dt className="inline font-medium">متعلقات: </dt><dd className="inline">{unitDetail.preOwnedIntake.accessories}</dd></div>
                      ) : null}
                      {unitDetail.preOwnedIntake.serviceHistory ? (
                        <div><dt className="inline font-medium">سابقه سرویس: </dt><dd className="inline">{unitDetail.preOwnedIntake.serviceHistory}</dd></div>
                      ) : null}
                      {unitDetail.preOwnedIntake.notes ? (
                        <div><dt className="inline font-medium">یادداشت: </dt><dd className="inline">{unitDetail.preOwnedIntake.notes}</dd></div>
                      ) : null}
                    </dl>
                    {unitDetail.preOwnedIntake.media.length > 0 ? (
                      <p className="mt-1">
                        {unitDetail.preOwnedIntake.media.map((url, idx) => (
                          <a key={url} href={url} target="_blank" rel="noreferrer" className="me-3 underline underline-offset-2">
                            تصویر {toPersianDigits(String(idx + 1))}
                          </a>
                        ))}
                      </p>
                    ) : null}
                  </section>
                ) : null}

                {unitDetail.activeReservation ? (
                  <section className={styles.lineCard}>
                    <div className={styles.sectionTitle}>رزرو فعال</div>
                    <p className="mt-1">
                      برای {unitDetail.activeReservation.customerName ?? "—"}
                      {unitDetail.activeReservation.expiresAt
                        ? ` — تا ${formatJalali(unitDetail.activeReservation.expiresAt, { withMonthName: true })}`
                        : ""}
                      {unitDetail.activeReservation.note ? ` — ${unitDetail.activeReservation.note}` : ""}
                    </p>
                  </section>
                ) : null}

                {unitDetail.repairs.length > 0 ? (
                  <section className={styles.lineCard}>
                    <div className={styles.sectionTitle}>سابقهٔ تعمیرات</div>
                    <ul className="mt-1 space-y-1">
                      {unitDetail.repairs.map((t) => (
                        <li key={t.id}>
                          تیکت {toPersianDigits(String(t.ticketNumber))} — {t.itemDescription} —{" "}
                          {REPAIR_STATUS_LABELS[t.status as RepairStatus] ?? t.status} —{" "}
                          {formatJalali(t.createdAt, { withMonthName: true })}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}

                {unitDetail.transfers.length > 0 ? (
                  <section className={styles.lineCard}>
                    <div className={styles.sectionTitle}>سابقهٔ انتقال شعبه</div>
                    <ul className="mt-1 space-y-1">
                      {unitDetail.transfers.map((tr, i) => (
                        <li key={i}>
                          {tr.fromLocationName ?? "—"} ← {tr.toLocationName ?? "—"} —{" "}
                          {formatJalali(tr.createdAt, { withMonthName: true })}
                          {tr.note ? ` (${tr.note})` : ""}
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}

        {selectedUnit && unitDetailTab === "sale_price" ? (
          <div className="space-y-4">
            <SpecialInfoBanner>
              قیمت فروش در سطح مدل ذخیره می‌شود، برای همهٔ دستگاه‌های موجود این مدل در صندوق پیش‌فرض است و در
              تاریخچهٔ قیمت ثبت می‌شود.{" "}
              <Link href="/accounting/products/prices" className="font-semibold underline underline-offset-2">
                باز کردن لیست قیمت
              </Link>
            </SpecialInfoBanner>
            <form onSubmit={submitModelSalePrice} className={styles.formGrid}>
              <SpecialField label={`قیمت فروش مدل (${money.unitLabel})`} spanFull>
                <PersianNumberInput
                  aria-label="قیمت فروش جدید مدل"
                  className={styles.input}
                  dir="ltr"
                  inputMode="numeric"
                  value={editModelSalePrice}
                  onChange={(e) => setEditModelSalePrice(e.target.value)}
                  placeholder="مثلاً ۲۵٬۰۰۰٬۰۰۰"
                />
              </SpecialField>
              <SpecialField label="علت تغییر (اختیاری)" spanFull>
                <input
                  aria-label="علت تغییر قیمت"
                  className={styles.input}
                  value={editModelSaleReason}
                  onChange={(e) => setEditModelSaleReason(e.target.value)}
                  placeholder="مثلاً به‌روزرسانی نرخ ارز"
                />
              </SpecialField>
              <div className={styles.formSpan2}>
                <button
                  type="submit"
                  className={cn(styles.btn, styles.btnPrimary)}
                  disabled={busy || !editModelSalePrice.trim()}
                >
                  ذخیرهٔ قیمت فروش
                </button>
              </div>
            </form>
          </div>
        ) : null}

        {selectedUnit && unitDetailTab === "preowned" ? (
          <form onSubmit={submitPreOwned} className={styles.formGrid}>
            <div className={styles.formSpan2}>
              <SpecialInfoBanner>
                سند کامل دریافت دست‌دوم: منبع، طرف معامله، سند، ارزش خرید، اصالت، سابقه سرویس و متعلقات ثبت
                می‌شود. ارزش خرید جنبهٔ سندی دارد و ثبت حسابداری خرید هنگام ورود دستگاه انجام شده است.
              </SpecialInfoBanner>
            </div>
            <SpecialField label="درجه وضعیت">
              <select className={styles.input} value={preGrade} onChange={(e) => setPreGrade(e.target.value)}>
                {Object.entries(CONDITION_GRADE_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>{v}</option>
                ))}
              </select>
            </SpecialField>
            <SpecialField label="منبع دریافت">
              <select
                aria-label="منبع دریافت"
                className={styles.input}
                value={preSource}
                onChange={(e) => setPreSource(e.target.value as PreOwnedSourceValue)}
              >
                {PRE_OWNED_SOURCE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </SpecialField>
            <SpecialField label="طرف معامله (اختیاری)" spanFull>
              <CustomerPicker
                customer={preParty}
                onChange={setPreParty}
                disabled={busy}
                idPrefix={`watch-v20-preowned-party-${selectedUnit.id}`}
              />
            </SpecialField>
            <SpecialField label="شماره سند (اختیاری)">
              <input
                aria-label="شماره سند"
                className={styles.input}
                value={preDocumentNo}
                onChange={(e) => setPreDocumentNo(e.target.value)}
              />
            </SpecialField>
            <SpecialField label={`ارزش خرید (${money.unitLabel}، اختیاری)`}>
              <PersianNumberInput
                className={styles.input}
                dir="ltr"
                inputMode="numeric"
                value={prePurchaseValue}
                onChange={(e) => setPrePurchaseValue(e.target.value)}
              />
            </SpecialField>
            <SpecialField label="تاریخ دریافت (اختیاری؛ پیش‌فرض امروز)" spanFull>
              <JalaliDatePicker value={preIntakeDate} onChange={setPreIntakeDate} />
            </SpecialField>
            <SpecialField label="سال ساخت (اختیاری)">
              <PersianNumberInput
                aria-label="سال ساخت"
                className={styles.input}
                dir="ltr"
                inputMode="numeric"
                value={preProductionYear}
                onChange={(e) => setPreProductionYear(e.target.value)}
              />
            </SpecialField>
            <SpecialField label="متعلقات (اختیاری)">
              <input
                aria-label="متعلقات"
                className={styles.input}
                value={preAccessories}
                onChange={(e) => setPreAccessories(e.target.value)}
              />
            </SpecialField>
            <SpecialField label="سابقه سرویس (اختیاری)" spanFull>
              <input
                aria-label="سابقه سرویس"
                className={styles.input}
                value={preServiceHistory}
                onChange={(e) => setPreServiceHistory(e.target.value)}
              />
            </SpecialField>
            <div className={cn(styles.formSpan2, "flex flex-wrap gap-4 text-xs")}>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={preBoxPapers} onChange={(e) => setPreBoxPapers(e.target.checked)} />
                همراه جعبه و مدارک
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={preAuthVerified} onChange={(e) => setPreAuthVerified(e.target.checked)} />
                اصالت بررسی و تأیید شد
              </label>
            </div>
            {preAuthVerified ? (
              <SpecialField label="توضیح بررسی اصالت (اختیاری)" spanFull>
                <input
                  aria-label="توضیح بررسی اصالت"
                  className={styles.input}
                  value={preAuthNotes}
                  onChange={(e) => setPreAuthNotes(e.target.value)}
                />
              </SpecialField>
            ) : null}
            <SpecialField label="یادداشت (اختیاری)" spanFull>
              <input
                aria-label="یادداشت دست‌دوم"
                className={styles.input}
                value={preNotes}
                onChange={(e) => setPreNotes(e.target.value)}
              />
            </SpecialField>
            <div className={styles.formSpan2}>
              <button type="submit" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>
                ثبت سند دست‌دوم
              </button>
            </div>
          </form>
        ) : null}

        {selectedUnit && unitDetailTab === "transfer" ? (
          selectedUnit.status !== "in_stock" ? (
            <SpecialInfoBanner>فقط دستگاه‌های موجود در انبار قابل انتقال بین شعب هستند.</SpecialInfoBanner>
          ) : destinations === null ? (
            <SpecialTableSkeleton rows={2} label="در حال خواندن شعب مقصد" />
          ) : destinations.length === 0 ? (
            <SpecialInfoBanner>شعبهٔ دیگری برای انتقال وجود ندارد.</SpecialInfoBanner>
          ) : (
            <form onSubmit={submitTransfer} className={styles.formGrid}>
              <SpecialField label="شعبهٔ مقصد" spanFull>
                <select className={styles.input} value={transferToId} onChange={(e) => setTransferToId(e.target.value)}>
                  {destinations.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
              </SpecialField>
              <SpecialField label="توضیح انتقال" spanFull>
                <input className={styles.input} value={transferNote} onChange={(e) => setTransferNote(e.target.value)} />
              </SpecialField>
              <div className={styles.formSpan2}>
                <button type="submit" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>
                  ثبت انتقال شعبه
                </button>
              </div>
            </form>
          )
        ) : null}

        {selectedUnit && unitDetailTab === "history" ? (
          <ItemAuditPanel itemId={selectedUnit.itemId} />
        ) : null}
      </SpecialDrawer>

      {/* Repair Detail Drawer */}
      <SpecialDrawer
        open={drawer.kind === "repair_detail" && selectedTicket !== null}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title={selectedTicket ? `تیکت #${formatPersianNumber(selectedTicket.ticketNumber)}` : "جزئیات تعمیر"}
        subtitle={selectedTicket?.itemDescription}
        tabs={[
          { key: "info", label: "وضعیت و تسویه" },
          { key: "parts", label: "قطعات مصرفی" },
          { key: "estimate", label: "برآورد مشتری" },
        ]}
        activeTab={repairDetailTab}
        onTabChange={setRepairDetailTab}
        footer={
          <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>
            بستن
          </button>
        }
      >
        {selectedTicket && repairDetailTab === "info" ? (
          <>
            <SpecialMetaGrid
              items={[
                {
                  label: "وضعیت",
                  value: (
                    <SpecialStatusPill tone={repairTone(selectedTicket.status)}>
                      {REPAIR_STATUS_LABELS[selectedTicket.status]}
                    </SpecialStatusPill>
                  ),
                },
                { label: "اجرت فعلی", value: money.format(selectedTicket.laborCharge) },
                { label: "برآورد کل", value: money.format(selectedTicket.estimatedTotalRial) },
                { label: "تاریخ پذیرش", value: formatJalali(selectedTicket.createdAt, { withMonthName: true }) },
              ]}
            />
            {NEXT_REPAIR_STATUSES[selectedTicket.status].length > 0 ? (
              <div className={styles.actionRow}>
                {NEXT_REPAIR_STATUSES[selectedTicket.status].map((nextSt) => (
                  <button
                    key={nextSt}
                    type="button"
                    className={styles.btn}
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        api(`/api/watch/repairs/${selectedTicket.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ status: nextSt }),
                        }),
                      )
                    }
                  >
                    تغییر به «{REPAIR_STATUS_LABELS[nextSt]}»
                  </button>
                ))}
              </div>
            ) : null}
            {selectedTicket.status !== "closed" && selectedTicket.status !== "cancelled" ? (
              <form onSubmit={submitCloseTicket} className={styles.formGrid}>
                <div className={cn(styles.sectionTitle, styles.formSpan2)}>بستن و تحویل تیکت</div>
                <SpecialField label={`اجرت نهایی (${money.unitLabel})`}>
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={closeLabor} onChange={(e) => setCloseLabor(e.target.value)} />
                </SpecialField>
                <SpecialField label="مالیات (٪)">
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="decimal" value={closeVat} onChange={(e) => setCloseVat(e.target.value)} />
                </SpecialField>
                <SpecialField label="روش پرداخت" spanFull>
                  <select
                    aria-label="روش پرداخت تسویه"
                    className={styles.input}
                    value={closePayment}
                    onChange={(e) => setClosePayment(e.target.value as RepairClosePaymentMethod)}
                  >
                    {REPAIR_CLOSE_PAYMENT_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </select>
                </SpecialField>
                {selectedTicket.underWarranty ? (
                  <SpecialField label="علت خارج از پوشش گارانتی (در صورت دریافت مبلغ)" spanFull>
                    <input className={styles.input} value={closeNonCovered} onChange={(e) => setCloseNonCovered(e.target.value)} />
                  </SpecialField>
                ) : null}
                <div className={styles.formSpan2}>
                  <button type="submit" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>
                    بستن و تحویل به مشتری
                  </button>
                </div>
              </form>
            ) : null}
          </>
        ) : null}

        {selectedTicket && repairDetailTab === "parts" ? (
          <>
            {repairParts === null ? (
              <SpecialTableSkeleton rows={3} label="در حال خواندن قطعات" />
            ) : repairParts.length === 0 ? (
              <SpecialInfoBanner>قطعه‌ای برای این تیکت ثبت نشده است.</SpecialInfoBanner>
            ) : (
              <div className="space-y-2">
                {repairParts.map((part) => (
                  <div key={part.id} className={styles.lineCard}>
                    <div className={styles.lineCardHead}>
                      <strong>{part.description}</strong>
                      <span className={styles.num}>
                        {toPersianDigits(part.quantity)} × {money.format(part.charge)}
                      </span>
                      {selectedTicket.status !== "closed" && selectedTicket.status !== "cancelled" ? (
                        <button
                          type="button"
                          className={cn(styles.btn, styles.btnDanger, styles.btnSm)}
                          disabled={busy}
                          onClick={async () => {
                            const ok = await runAction(() =>
                              api(`/api/watch/repairs/${selectedTicket.id}/parts/${part.id}`, { method: "DELETE" }),
                            );
                            if (ok) void loadRepairParts(selectedTicket.id);
                          }}
                        >
                          حذف
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {selectedTicket.status !== "closed" && selectedTicket.status !== "cancelled" ? (
              <form onSubmit={submitAddPart} className={styles.formGrid}>
                <div className={cn(styles.sectionTitle, styles.formSpan2)}>افزودن قطعه</div>
                <SpecialField label="شرح قطعه" spanFull>
                  <input className={styles.input} value={partDesc} onChange={(e) => setPartDesc(e.target.value)} required />
                </SpecialField>
                <SpecialField label="تعداد">
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="decimal" value={partQty} onChange={(e) => setPartQty(e.target.value)} />
                </SpecialField>
                <SpecialField label="منبع قطعه">
                  <select className={styles.input} value={partSource} onChange={(e) => setPartSource(e.target.value as "stock" | "external")}>
                    <option value="stock">از انبار</option>
                    <option value="external">خرید بیرونی</option>
                  </select>
                </SpecialField>
                <SpecialField label={`بهای تمام‌شده (${money.unitLabel})`}>
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={partCost} onChange={(e) => setPartCost(e.target.value)} />
                </SpecialField>
                <SpecialField label={`مبلغ فروش به مشتری (${money.unitLabel})`}>
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={partCharge} onChange={(e) => setPartCharge(e.target.value)} />
                </SpecialField>
                <div className={styles.formSpan2}>
                  <button type="submit" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>
                    افزودن قطعه
                  </button>
                </div>
              </form>
            ) : null}
          </>
        ) : null}

        {selectedTicket && repairDetailTab === "estimate" ? (() => {
          const hasEstimate = selectedTicket.estimatedTotalRial > 0;
          const estimateApproved =
            Boolean(selectedTicket.estimateApprovedAt) &&
            selectedTicket.estimateApprovedVersion === selectedTicket.estimateVersion;
          return (
            <div className="space-y-3">
              <SpecialInfoBanner>
                برآورد هزینه باید پیش از شروع کار (در حال تعمیر) به تأیید مشتری برسد. برآورد شامل مالیات با
                نرخ همین تیکت است و هر تغییر مالی تأیید قبلی را باطل می‌کند.
              </SpecialInfoBanner>

              {hasEstimate ? (
                <div className={styles.lineCard}>
                  <p className="text-xs leading-6 text-foreground/85">
                    اجرت {money.format(selectedTicket.estimatedLaborRial)} · قطعات{" "}
                    {money.format(selectedTicket.estimatedPartsRial)}
                    {selectedTicket.estimatedDiscountRial > 0 ? (
                      <> · تخفیف <bdi dir="ltr">{money.format(selectedTicket.estimatedDiscountRial)}−</bdi></>
                    ) : null}
                    {" "}· مالیات {money.format(selectedTicket.estimatedVatRial)} · مبلغ قابل پرداخت{" "}
                    <strong>{money.format(selectedTicket.estimatedTotalRial)}</strong>
                  </p>
                  <div className="mt-2">
                    <SpecialStatusPill tone={estimateApproved ? "success" : "warn"}>
                      {estimateApproved ? "تأیید مشتری ثبت شده است." : "هنوز تأیید نشده است."}
                    </SpecialStatusPill>
                  </div>
                </div>
              ) : null}

              <form onSubmit={submitEstimate} className={styles.formGrid}>
                <SpecialField label={`برآورد اجرت (${money.unitLabel})`}>
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={estLabor} onChange={(e) => setEstLabor(e.target.value)} />
                </SpecialField>
                <SpecialField label={`برآورد قطعات (${money.unitLabel})`}>
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={estParts} onChange={(e) => setEstParts(e.target.value)} />
                </SpecialField>
                <SpecialField label={`تخفیف (${money.unitLabel})`} spanFull>
                  <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={estDiscount} onChange={(e) => setEstDiscount(e.target.value)} />
                </SpecialField>
                <div className={cn(styles.formSpan2, styles.actionRow)}>
                  <button type="submit" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>
                    ذخیره برآورد
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy || !hasEstimate || estimateApproved}
                    onClick={() =>
                      void runAction(() =>
                        api(`/api/watch/repairs/${selectedTicket.id}/estimate`, { method: "POST" }),
                      )
                    }
                  >
                    ثبت تأیید مشتری
                  </button>
                  <button
                    type="button"
                    className={styles.btn}
                    disabled={busy || !hasEstimate}
                    onClick={() => {
                      window.open(`/api/watch/repairs/${selectedTicket.id}/estimate/print`, "_blank");
                    }}
                  >
                    چاپ برآورد
                  </button>
                </div>
              </form>
            </div>
          );
        })() : null}
      </SpecialDrawer>

      {/* Add Model Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_model"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="افزودن مدل ساعت"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>انصراف</button>
            <button type="submit" form="watch-add-model-form" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>ثبت مدل</button>
          </>
        }
      >
        <form id="watch-add-model-form" onSubmit={submitAddModel} className={styles.formGrid}>
          <SpecialField label="نام مدل" spanFull>
            <input className={styles.input} value={modelName} onChange={(e) => setModelName(e.target.value)} required />
          </SpecialField>
          <SpecialField label="کد کالا">
            <input className={cn(styles.input, styles.mono)} dir="ltr" value={modelSku} onChange={(e) => setModelSku(e.target.value)} />
          </SpecialField>
          <SpecialField
            label={`قیمت فروش مدل (${money.unitLabel})`}
            hint="اختیاری؛ در صندوق فروش پیش‌فرض می‌شود و در لیست قیمت و تاریخچه ثبت می‌گردد."
            spanFull
          >
            <PersianNumberInput
              aria-label="قیمت فروش مدل"
              className={styles.input}
              dir="ltr"
              inputMode="numeric"
              value={modelSalePrice}
              onChange={(e) => setModelSalePrice(e.target.value)}
              placeholder="اختیاری"
            />
          </SpecialField>
          <SpecialField label="شماره رفرنس">
            <input className={cn(styles.input, styles.mono)} dir="ltr" value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} />
          </SpecialField>
          <SpecialField label="نوع موتور">
            <select className={styles.input} value={movement} onChange={(e) => setMovement(e.target.value)}>
              <option value="">انتخاب کنید…</option>
              <option value="automatic">اتوماتیک</option>
              <option value="quartz">کوارتز</option>
              <option value="mechanical">مکانیکی</option>
              <option value="smart">هوشمند</option>
            </select>
          </SpecialField>
          <SpecialField label="فاصلهٔ سرویس (ماه)">
            <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={serviceIntervalMonths} onChange={(e) => setServiceIntervalMonths(e.target.value)} />
          </SpecialField>
          <SpecialField label="قطر قاب (میلی‌متر)">
            <PersianNumberInput className={styles.input} dir="ltr" inputMode="decimal" value={caseDiameterMm} onChange={(e) => setCaseDiameterMm(e.target.value)} />
          </SpecialField>
          <SpecialField label="مقاومت آب (متر)">
            <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={waterResistanceM} onChange={(e) => setWaterResistanceM(e.target.value)} />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Add Unit Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_unit"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="ثبت دستگاه سریال‌دار"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>انصراف</button>
            <button type="submit" form="watch-add-unit-form" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>ثبت دستگاه</button>
          </>
        }
      >
        <form id="watch-add-unit-form" onSubmit={submitAddUnit} className={styles.formGrid}>
          <SpecialField label="مدل ساعت" spanFull>
            <select className={styles.input} value={unitItemId} onChange={(e) => setUnitItemId(e.target.value)} required>
              <option value="">انتخاب مدل…</option>
              {(models ?? []).map((m) => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label="شماره سریال" spanFull>
            <input className={cn(styles.input, styles.mono)} dir="ltr" value={unitSerial} onChange={(e) => setUnitSerial(e.target.value)} required />
          </SpecialField>
          {canSeeCost ? (
            <SpecialField label={`بهای تمام‌شده (${money.unitLabel})`}>
              <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={unitCostInput} onChange={(e) => setUnitCostInput(e.target.value)} />
            </SpecialField>
          ) : null}
          <SpecialField label="گارانتی (ماه)">
            <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={unitWarrantyMonths} onChange={(e) => setUnitWarrantyMonths(e.target.value)} />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Add Repair Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_repair"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="پذیرش تیکت تعمیر"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>انصراف</button>
            <button type="submit" form="watch-add-repair-form" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>ثبت پذیرش</button>
          </>
        }
      >
        <form id="watch-add-repair-form" onSubmit={submitAddRepair} className={styles.formGrid}>
          <SpecialField label="شرح ساعت" spanFull>
            <input className={styles.input} value={repairDesc} onChange={(e) => setRepairDesc(e.target.value)} required />
          </SpecialField>
          <SpecialField label="دستگاه ثبت‌شده (اختیاری)" spanFull>
            <select className={styles.input} value={repairSerialId} onChange={(e) => setRepairSerialId(e.target.value)}>
              <option value="">بدون سریال ثبت‌شده</option>
              {(units ?? []).map((u) => (
                <option key={u.id} value={u.id}>{u.itemName} — {u.serialNumber}</option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label="مشتری (اختیاری)" spanFull>
            <CustomerPicker customer={repairCustomer} onChange={setRepairCustomer} disabled={busy} idPrefix="watch-v20-repair-cust" />
          </SpecialField>
          <SpecialField label="شرح مشکل" spanFull>
            <input className={styles.input} value={repairIssue} onChange={(e) => setRepairIssue(e.target.value)} />
          </SpecialField>
          <SpecialField label={`اجرت اولیه (${money.unitLabel})`}>
            <PersianNumberInput className={styles.input} dir="ltr" inputMode="numeric" value={repairLabor} onChange={(e) => setRepairLabor(e.target.value)} />
          </SpecialField>
          <SpecialField label="مالیات (٪)">
            <PersianNumberInput className={styles.input} dir="ltr" inputMode="decimal" value={repairVat} onChange={(e) => setRepairVat(e.target.value)} placeholder="پیش‌فرض" />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Add Return Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_return"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="ثبت درخواست مرجوعی"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>انصراف</button>
            <button type="submit" form="watch-add-return-form" className={cn(styles.btn, styles.btnPrimary)} disabled={busy}>ثبت درخواست</button>
          </>
        }
      >
        <form id="watch-add-return-form" onSubmit={submitReturnRequest} className={styles.formGrid}>
          <SpecialField label="دستگاه فروخته‌شده" spanFull>
            <select className={styles.input} value={returnSerialId} onChange={(e) => setReturnSerialId(e.target.value)} required>
              <option value="">انتخاب کنید…</option>
              {(units ?? []).filter((u) => u.status === "sold").map((u) => (
                <option key={u.id} value={u.id}>{u.itemName} — {u.serialNumber}</option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label="دلیل مرجوعی" spanFull>
            <input className={styles.input} value={returnReason} onChange={(e) => setReturnReason(e.target.value)} required />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Return Detail Drawer */}
      <SpecialDrawer
        open={drawer.kind === "return_detail" && selectedReturn !== null}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title={selectedReturn?.itemName ?? "جزئیات مرجوعی"}
        subtitle={selectedReturn ? `سریال ${selectedReturn.serialNumber}` : undefined}
        footer={<button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>بستن</button>}
      >
        {selectedReturn ? (
          <>
            <SpecialMetaGrid
              items={[
                { label: "وضعیت", value: RETURN_STATUS_LABELS[selectedReturn.status] ?? selectedReturn.status },
                { label: "دلیل", value: selectedReturn.reason },
                { label: "تعیین‌تکلیف", value: selectedReturn.disposition ? DISPOSITION_LABELS[selectedReturn.disposition] ?? selectedReturn.disposition : "—" },
                { label: "مبلغ بازپرداخت", value: selectedReturn.refundAmount ? money.format(Number(selectedReturn.refundAmount)) : "—" },
              ]}
            />
            {selectedReturn.status === "requested" ? (
              <div className={styles.formGrid}>
                <SpecialField label="یادداشت بازرسی" spanFull>
                  <input className={styles.input} value={returnInspectNotes} onChange={(e) => setReturnInspectNotes(e.target.value)} />
                </SpecialField>
                <div className={cn(styles.formSpan2, styles.actionRow)}>
                  <button
                    type="button"
                    className={cn(styles.btn, styles.btnPrimary)}
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        api(`/api/watch/returns/${selectedReturn.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ action: "receive", inspectionNotes: returnInspectNotes || null }),
                        }),
                      )
                    }
                  >
                    دریافت برای بازرسی
                  </button>
                  <button
                    type="button"
                    className={cn(styles.btn, styles.btnDanger)}
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        api(`/api/watch/returns/${selectedReturn.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ action: "cancel" }),
                        }),
                      )
                    }
                  >
                    لغو مرجوعی
                  </button>
                </div>
              </div>
            ) : null}
            {selectedReturn.status === "received_for_inspection" ? (
              <div className={styles.formGrid}>
                <SpecialField label="تعیین‌تکلیف">
                  <select className={styles.input} value={returnDisposition} onChange={(e) => setReturnDisposition(e.target.value)}>
                    <option value="">انتخاب کنید…</option>
                    {Object.entries(DISPOSITION_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </SpecialField>
                <SpecialField label="روش بازپرداخت">
                  <select className={styles.input} value={returnRefundMethod} onChange={(e) => setReturnRefundMethod(e.target.value)}>
                    {Object.entries(REFUND_METHOD_LABELS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </SpecialField>
                <div className={styles.formSpan2}>
                  <button
                    type="button"
                    className={cn(styles.btn, styles.btnPrimary)}
                    disabled={busy || !returnDisposition}
                    onClick={async () => {
                      const ok = await runAction(() =>
                        api(`/api/watch/returns/${selectedReturn.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({
                            action: "disposition",
                            disposition: returnDisposition,
                            refundMethod: returnRefundMethod,
                          }),
                        }),
                      );
                      if (ok) setDrawer({ kind: "none" });
                    }}
                  >
                    تأیید مدیر و تکمیل مرجوعی
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </SpecialDrawer>

      {/* Add Reservation Drawer */}
      <SpecialDrawer
        open={drawer.kind === "add_reservation"}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title="رزرو دستگاه برای مشتری"
        footer={
          <>
            <button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>انصراف</button>
            <button type="submit" form="watch-add-res-form" className={cn(styles.btn, styles.btnPrimary)} disabled={busy || !resSerialId || !resCustomer}>ثبت رزرو</button>
          </>
        }
      >
        <form id="watch-add-res-form" onSubmit={submitReservation} className={styles.formGrid}>
          <SpecialField label="دستگاه موجود در انبار" spanFull>
            <select className={styles.input} value={resSerialId} onChange={(e) => setResSerialId(e.target.value)} required>
              <option value="">انتخاب کنید…</option>
              {(units ?? []).filter((u) => u.status === "in_stock").map((u) => (
                <option key={u.id} value={u.id}>{u.itemName} — {u.serialNumber}</option>
              ))}
            </select>
          </SpecialField>
          <SpecialField label="مشتری" spanFull>
            <CustomerPicker customer={resCustomer} onChange={setResCustomer} disabled={busy} idPrefix="watch-v20-res-cust" />
          </SpecialField>
          <SpecialField label="تاریخ انقضا (اختیاری)" spanFull>
            <JalaliDatePicker value={resExpiresAt} onChange={setResExpiresAt} />
          </SpecialField>
          <SpecialField label="یادداشت" spanFull>
            <input className={styles.input} value={resNote} onChange={(e) => setResNote(e.target.value)} />
          </SpecialField>
        </form>
      </SpecialDrawer>

      {/* Reservation Detail Drawer */}
      <SpecialDrawer
        open={drawer.kind === "reservation_detail" && selectedReservation !== null}
        onClose={() => setDrawer({ kind: "none" })}
        error={error}
        onDismissError={() => setError("")}
        title={selectedReservation?.itemName ?? "جزئیات رزرو"}
        subtitle={selectedReservation ? `سریال ${selectedReservation.serialNumber}` : undefined}
        footer={<button type="button" className={styles.btn} onClick={() => setDrawer({ kind: "none" })}>بستن</button>}
      >
        {selectedReservation ? (
          <>
            <SpecialMetaGrid
              items={[
                { label: "مشتری", value: selectedReservation.customerName ?? "—" },
                { label: "وضعیت", value: RESERVATION_STATUS_LABELS[selectedReservation.status] ?? selectedReservation.status },
                { label: "تاریخ ثبت", value: formatJalali(selectedReservation.createdAt, { withMonthName: true }) },
                { label: "تاریخ انقضا", value: selectedReservation.expiresAt ? formatJalali(selectedReservation.expiresAt, { withMonthName: true }) : "—" },
              ]}
            />
            {selectedReservation.status === "active" ? (
              <div className={styles.formGrid}>
                <SpecialField label="دلیل آزادسازی رزرو" spanFull>
                  <input className={styles.input} value={releaseReason} onChange={(e) => setReleaseReason(e.target.value)} />
                </SpecialField>
                <div className={styles.formSpan2}>
                  <button
                    type="button"
                    className={cn(styles.btn, styles.btnDanger)}
                    disabled={busy || !releaseReason.trim()}
                    onClick={async () => {
                      const ok = await runAction(() =>
                        api(`/api/watch/reservations/${selectedReservation.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ reason: releaseReason.trim() }),
                        }),
                      );
                      if (ok) setDrawer({ kind: "none" });
                    }}
                  >
                    آزادسازی رزرو
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </SpecialDrawer>
    </div>
  );
}
