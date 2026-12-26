import { describe, expect, it, vi } from "vitest";
import { getServiceTemplate, listServiceTemplates } from "./product-service-templates";
import { runServiceCatalogueRead } from "./ai-product-catalogue";
import { parseCatalogueListQuery } from "./operational-catalogue-read-service";
import type { ServiceTemplate } from "./product-service-template-input";

vi.mock("./product-service-templates", () => ({
  listServiceTemplates: vi.fn(),
  getServiceTemplate: vi.fn(),
}));

const scope = { businessId: "tenant-A", locationId: "branch-A" };
const template: ServiceTemplate = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "طراحی سایت",
  kind: "package",
  description: "طراحی و نگهداری",
  isActive: true,
  priceRial: "9007199254740993",
};

describe("branch service catalogue", () => {
  it.each(["service_saas", "architecture_construction", "advertising_agency"] as const)("lists and counts %s templates without pretending to have stock", async (industry) => {
    const ctx = { ...scope, industry };
    vi.mocked(listServiceTemplates).mockResolvedValue([template, { ...template, id: "disabled", isActive: false }]);
    const result = await runServiceCatalogueRead(ctx, parseCatalogueListQuery({ query: "طراحی", limit: 1 }));
    expect(listServiceTemplates).toHaveBeenCalledWith(scope);
    expect(result).toMatchObject({ ok: true, data: {
      scope: { locationId: scope.locationId, branchScoped: true },
      counts: { records: 2, activeRecords: 1, inactiveRecords: 1 },
      page: { total: 1, rows: [{ id: template.id, price: { rial: template.priceRial }, kindLabel: "بسته" }] },
    } });
    const summary = await runServiceCatalogueRead(ctx);
    expect(summary).toMatchObject({ ok: true, data: { counts: { records: 2 }, unsupportedMetrics: ["stock quantity", "stock valuation"] } });
    expect(summary.data).not.toHaveProperty("page");
  });

  it("keeps the authorized tenant and branch on detail and fails closed on misses", async () => {
    const ctx = { ...scope, industry: "service_saas" as const };
    vi.mocked(getServiceTemplate).mockResolvedValueOnce(null).mockResolvedValueOnce(template);
    expect(await runServiceCatalogueRead(ctx, undefined, template.id)).toMatchObject({ ok: false, data: { error: "product_not_found" } });
    expect(getServiceTemplate).toHaveBeenCalledWith(scope, template.id);
    expect(await runServiceCatalogueRead(ctx, undefined, template.id)).toMatchObject({ ok: true, data: { product: { id: template.id } } });
    expect(await runServiceCatalogueRead(ctx, undefined, "../bad")).toMatchObject({ ok: false });
    expect(getServiceTemplate).toHaveBeenCalledTimes(2);
  });
});
