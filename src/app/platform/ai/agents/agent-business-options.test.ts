import { describe, expect, it } from "vitest";
import {
  BUSINESS_CATALOGUE_ENDPOINT, businessResultCount, businessSearchEndpoint, businessStatusLabel, businessSummary,
  normalizeBusinessOptions,
} from "./agent-business-options";
import { validateAssignment } from "./agent-console-model";

const BUSINESS_ID = "52cc20bb-2349-46ae-ab26-5bcfae9f9e48";
const INDUSTRIES = [
  { key: "food_service", label: "رستوران و کافه" },
  { key: "retail", label: "خرده‌فروشی" },
];

describe("agent assignment business catalogue helpers", () => {
  it("asks the platform business directory for a small bounded search page", () => {
    const endpoint = businessSearchEndpoint("  کافه رستوران  ");
    const url = new URL(endpoint, "http://localhost");
    expect(url.pathname).toBe("/api/platform/businesses");
    expect(url.searchParams.get("search")).toBe("کافه رستوران");
    expect(url.searchParams.get("page")).toBe("1");
    expect(url.searchParams.get("pageSize")).toBe("10");
    expect(url.searchParams.get("sort")).toBe("name");
    expect(url.searchParams.get("dir")).toBe("asc");

    const empty = new URL(businessSearchEndpoint("   "), "http://localhost");
    expect(empty.searchParams.has("search")).toBe(false);
  });

  it("keeps a bounded name lookup endpoint for existing assignments", () => {
    const url = new URL(BUSINESS_CATALOGUE_ENDPOINT, "http://localhost");
    expect(url.pathname).toBe("/api/platform/businesses");
    expect(url.searchParams.get("pageSize")).toBe("100");
    expect(url.searchParams.get("sort")).toBe("name");
    expect(url.searchParams.get("dir")).toBe("asc");
  });

  it("narrows directory rows to display-safe business options", () => {
    const options = normalizeBusinessOptions([
      null,
      "not-a-row",
      { id: "not-a-uuid", name: "نامعتبر" },
      { id: BUSINESS_ID.toUpperCase(), name: "  کافه نمونه  ", subdomain: " cafe ", status: "active", industry: "food_service", secret: "ignored" },
      { id: "b12f6723-08c9-4f3e-963f-76d1aad5ffec", name: "   " },
    ]);
    expect(options).toEqual([{
      id: BUSINESS_ID,
      name: "کافه نمونه",
      subdomain: "cafe",
      status: "active",
      industry: "food_service",
    }]);
    expect(normalizeBusinessOptions({ businesses: [] })).toEqual([]);
  });

  it("bounds the normalized option list", () => {
    const rows = Array.from({ length: 120 }, (_, index) => ({
      id: `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`,
      name: `کسب‌وکار ${index}`,
    }));
    expect(normalizeBusinessOptions(rows)).toHaveLength(100);
  });

  it("formats Persian status, industry and search counts for the selector", () => {
    const business = { id: BUSINESS_ID, name: "کافه نمونه", subdomain: "cafe", status: "suspended", industry: "food_service" };
    expect(businessStatusLabel("active")).toBe("فعال");
    expect(businessStatusLabel("retired")).toBe("نامشخص");
    expect(businessSummary(business, INDUSTRIES)).toBe("cafe · معلق · رستوران و کافه");
    expect(businessSummary({ ...business, subdomain: "", industry: "" }, INDUSTRIES)).toBe("معلق");
    expect(businessSummary({ ...business, industry: "unknown" }, INDUSTRIES)).toBe("cafe · معلق · unknown");
    expect(businessResultCount(3, 3)).toBe("۳ کسب‌وکار");
    expect(businessResultCount(10, 24)).toBe("نمایش ۱۰ از ۲۴ کسب‌وکار؛ برای یافتن بقیه جست‌وجو کنید.");
  });
});

describe("agent assignment validation for a selected business", () => {
  const base = {
    agentId: BUSINESS_ID, audience: "business" as const, businessType: "", businessId: BUSINESS_ID,
    prompt: "امروز چطور بود؟", appFocus: "all", requiredPermissions: [], requiredApps: [], requiredFeatures: [], preferredMode: "",
  };

  it("accepts a business selected from the real catalogue", () => {
    expect(validateAssignment(base)).toEqual({});
  });

  it("asks for a catalogue selection instead of a typed identifier", () => {
    expect(validateAssignment({ ...base, businessId: "" })).toEqual({ businessId: "یک کسب‌وکار از فهرست انتخاب کنید." });
    expect(validateAssignment({ ...base, businessId: "کافه نمونه" })).toEqual({ businessId: "یک کسب‌وکار از فهرست انتخاب کنید." });
  });

  it("still requires an industry when targeting a business type", () => {
    expect(validateAssignment({ ...base, audience: "industry", businessId: "", businessType: "" }))
      .toEqual({ businessType: "نوع کسب‌وکار را انتخاب کنید." });
    expect(validateAssignment({ ...base, audience: "industry", businessId: "", businessType: "food_service" })).toEqual({});
  });
});
