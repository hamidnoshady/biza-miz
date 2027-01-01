/**
 * Client-safe helpers for the real business catalogue used by agent
 * assignments. The AI agents route only accepts a business UUID; the console
 * must let an operator find and pick a real business by name instead of typing
 * an identifier. Reads come from the existing platform business directory
 * (any platform admin may read it), and responses are narrowed before display.
 */
import { formatPersianNumber } from "@/lib/digits";

export interface BusinessOption {
  id: string;
  name: string;
  subdomain: string;
  status: string;
  industry: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const BUSINESS_OPTIONS_LIMIT = 10;
export const BUSINESS_CATALOGUE_ENDPOINT = "/api/platform/businesses?page=1&pageSize=100&sort=name&dir=asc";

export function isBusinessId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

export function businessSearchEndpoint(search: string): string {
  const params = new URLSearchParams({
    page: "1",
    pageSize: String(BUSINESS_OPTIONS_LIMIT),
    sort: "name",
    dir: "asc",
  });
  const term = search.trim();
  if (term) params.set("search", term);
  return `/api/platform/businesses?${params.toString()}`;
}

export function normalizeBusinessOptions(value: unknown): BusinessOption[] {
  if (!Array.isArray(value)) return [];
  const options: BusinessOption[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== "string" || !isBusinessId(row.id) || typeof row.name !== "string" || !row.name.trim()) continue;
    options.push({
      id: row.id.toLowerCase(),
      name: row.name.trim(),
      subdomain: typeof row.subdomain === "string" ? row.subdomain.trim() : "",
      status: typeof row.status === "string" ? row.status : "",
      industry: typeof row.industry === "string" ? row.industry : "",
    });
    if (options.length >= 100) break;
  }
  return options;
}

export const BUSINESS_STATUS_LABELS: Record<string, string> = {
  active: "فعال",
  suspended: "معلق",
  archived: "بایگانی",
};

export function businessStatusLabel(status: string): string {
  return Object.hasOwn(BUSINESS_STATUS_LABELS, status) ? BUSINESS_STATUS_LABELS[status] : "نامشخص";
}

export function businessIndustryLabel(industry: string, industries: readonly { key: string; label: string }[]): string {
  if (!industry) return "";
  return industries.find((entry) => entry.key === industry)?.label ?? industry;
}

export function businessSummary(business: BusinessOption, industries: readonly { key: string; label: string }[]): string {
  return [
    business.subdomain,
    businessStatusLabel(business.status),
    businessIndustryLabel(business.industry, industries),
  ].filter(Boolean).join(" · ");
}

export function businessResultCount(results: number, total: number): string {
  if (!Number.isFinite(total) || total <= results) return `${formatPersianNumber(results)} کسب‌وکار`;
  return `نمایش ${formatPersianNumber(results)} از ${formatPersianNumber(total)} کسب‌وکار؛ برای یافتن بقیه جست‌وجو کنید.`;
}
