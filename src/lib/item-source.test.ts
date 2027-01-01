import { describe, expect, it } from "vitest";
import { ITEM_SOURCE_SQL, itemSourceLabel } from "./item-source";

describe("itemSourceLabel", () => {
  it("names the store and its id in Persian", () => {
    expect(itemSourceLabel({ provider: "woocommerce", remoteId: "501" })).toBe("ووکامرس · شناسه ۵۰۱");
    expect(itemSourceLabel({ provider: "holoo", remoteId: "12" })).toBe("هلو · شناسه ۱۲");
  });

  it("names reviewed file provenance and a website link without inventing an inbound import", () => {
    expect(itemSourceLabel({ provider: "file", remoteId: "" })).toBe("فایل / اکسل");
    expect(itemSourceLabel({ provider: "website", remoteId: "" })).toBe("وب‌سایت");
    expect(itemSourceLabel({ provider: "website", remoteId: "501" })).toBe("وب‌سایت · شناسه ۵۰۱");
  });

  it("says nothing for a row no source owns", () => {
    expect(itemSourceLabel(null)).toBeNull();
    expect(itemSourceLabel(undefined)).toBeNull();
    expect(itemSourceLabel({ provider: "woocommerce", remoteId: "" })).toBeNull();
  });

  it("reads product mappings, verified file identities and website links through the local-id index", () => {
    expect(ITEM_SOURCE_SQL).toContain("m.entity_type IN ('product', 'holoo_goods') AND m.local_id = i.id");
    expect(ITEM_SOURCE_SQL).toContain("l.business_id = m.business_id");
    expect(ITEM_SOURCE_SQL).toContain("c.location_id IS NULL OR c.location_id = i.location_id");
    expect(ITEM_SOURCE_SQL).toContain("source_identities s");
    expect(ITEM_SOURCE_SQL).toContain("s.canonical_type = 'items'");
    expect(ITEM_SOURCE_SQL).toContain("s.retired_at IS NULL AND s.verified");
    expect(ITEM_SOURCE_SQL).toContain("r.source_kind = 'file'");
    expect(ITEM_SOURCE_SQL).toContain("r.location_id IS NULL OR r.location_id = i.location_id");
    expect(ITEM_SOURCE_SQL).toContain("website_product_map wm");
    expect(ITEM_SOURCE_SQL).toContain("wm.local_kind = 'item' AND wm.local_id = i.id");
    expect(ITEM_SOURCE_SQL).toContain("wc.sync_location_id IS NULL OR wc.sync_location_id = i.location_id");
  });
});
