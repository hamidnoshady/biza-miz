import { isUuid } from "@/lib/uuid";
import { VOUCHER_DOCUMENT_TYPES, type VoucherDocumentType } from "@/lib/voucher-numbering";
import { isValidIsoDate } from "@/lib/jalali";
import { accountingSectionHref } from "./accounting-routes";
import { journalFilterParams, journalFiltersFromParams } from "./journal-view";

export function voucherRegisterFilters(params: Pick<URLSearchParams, "get">) {
  const book = params.get("documentType");
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  return {
    book: VOUCHER_DOCUMENT_TYPES.find(type => type === book) ?? "all" as const,
    from: isValidIsoDate(from) ? from : "",
    to: isValidIsoDate(to) ? to : "",
    search: (params.get("search") ?? "").trim().slice(0, 200),
  };
}

type RegisterFilters = { book: VoucherDocumentType | "all"; from: string; to: string; search: string };

export function voucherRegisterParams(filters: RegisterFilters) {
  const params = new URLSearchParams();
  if (filters.book !== "all") params.set("documentType", filters.book);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.search.trim()) params.set("search", filters.search.trim().slice(0, 200));
  return params;
}

export function voucherDetailHref(id: string, register?: RegisterFilters) {
  const params = new URLSearchParams({ entry: id });
  if (register) {
    params.set("origin", "vouchers");
    voucherRegisterParams(register).forEach((value, key) => params.set(key, value));
  }
  return `${accountingSectionHref("entries")}?${params}`;
}

export function voucherReturnHref(params: URLSearchParams) {
  if (params.get("origin") === "vouchers") {
    const filters = voucherRegisterParams(voucherRegisterFilters(params)).toString();
    return `${accountingSectionHref("vouchers")}${filters ? `?${filters}` : ""}`;
  }
  const query = journalFilterParams(journalFiltersFromParams(params)).toString();
  return `${accountingSectionHref("entries")}${query ? `?${query}` : ""}`;
}

export function relatedVoucherHref(params: URLSearchParams, id: string | null) {
  if (!isUuid(id)) return null;
  params = new URLSearchParams(params);
  params.set("entry", id);
  return `${accountingSectionHref("entries")}?${params}`;
}
