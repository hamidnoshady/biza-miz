import { describe, expect, it } from "vitest";
import { aggregateHero, sharePercent } from "./inventory-hero";

const warehouse = (overrides: Partial<Parameters<typeof aggregateHero>[0][number]> = {}) => ({
  id: "w1",
  is_active: true,
  item_count: "10",
  stock_value_rial: "5000",
  low_stock_count: "2",
  ...overrides,
});

describe("aggregateHero", () => {
  it("totals the warehouse list when no stock-levels read landed", () => {
    const figures = aggregateHero(
      [
        warehouse(),
        warehouse({ id: "w2", item_count: "5", stock_value_rial: "2500", low_stock_count: "1" }),
        warehouse({ id: "off", is_active: false, item_count: "99", stock_value_rial: "999999" }),
      ],
      null,
    );
    expect(figures).toMatchObject({
      valueRial: "7500",
      itemCount: 15,
      warehouseCount: 2,
      lowCount: 3,
      outCount: null,
      okCount: null,
    });
  });

  it("uses exclusive out-of-stock counts from the warehouse list when present", () => {
    const figures = aggregateHero(
      [
        warehouse({ low_stock_count: "0", out_of_stock_count: "3", item_count: "5" }),
        warehouse({ id: "w2", low_stock_count: "1", out_of_stock_count: "0", item_count: "3" }),
      ],
      null,
    );
    expect(figures).toMatchObject({
      itemCount: 8,
      lowCount: 1,
      outCount: 3,
      okCount: 4,
    });
  });

  it("uses the stock-levels split when every active warehouse read succeeded", () => {
    const figures = aggregateHero(
      [warehouse(), warehouse({ id: "w2" })],
      [
        { count: 10, lowStockCount: 2, outOfStockCount: 1, totalValueRial: "5000" },
        { count: 20, lowStockCount: 3, outOfStockCount: 2, totalValueRial: "9000" },
      ],
    );
    expect(figures).toEqual({
      valueRial: "14000",
      itemCount: 30,
      warehouseCount: 2,
      lowCount: 5,
      outCount: 3,
      okCount: 22,
    });
  });

  it("treats a partial stock-levels read as unknown rather than zero", () => {
    const figures = aggregateHero(
      [warehouse(), warehouse({ id: "w2" })],
      [{ count: 10, lowStockCount: 2, outOfStockCount: 1, totalValueRial: "5000" }],
    );
    expect(figures.outCount).toBeNull();
    expect(figures.okCount).toBeNull();
    expect(figures.valueRial).toBe("10000");
  });
});

describe("sharePercent", () => {
  it("returns whole percentages and refuses to divide by nothing", () => {
    expect(sharePercent(2, 10)).toBe(20);
    expect(sharePercent(0, 10)).toBe(0);
    expect(sharePercent(null, 10)).toBeNull();
    expect(sharePercent(2, 0)).toBeNull();
    expect(sharePercent(2, null)).toBeNull();
  });
});
