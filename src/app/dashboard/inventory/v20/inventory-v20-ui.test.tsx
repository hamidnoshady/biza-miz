// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { InventoryHero, InventoryPanel } from "./inventory-v20-ui";

afterEach(() => cleanup());

describe("InventoryHero", () => {
  it("shows unavailable figures as — instead of inventing zero", () => {
    render(
      <InventoryHero
        unitLabel="تومان"
        figure={{
          valueText: null,
          itemCount: null,
          warehouseCount: null,
          lowCount: null,
          outCount: null,
          wasteText: null,
          okPct: null,
          lowPct: null,
          outPct: null,
          asOf: null,
          systemLabel: "دائمی",
          lastDocument: null,
          lastCount: null,
          openPurchases: null,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /اقلام ناموجود/ }).textContent).toContain("—");
    expect(screen.getByRole("button", { name: /کم‌موجودی/ }).textContent).toContain("—");
    expect(screen.getByText(/در حال خواندن موجودی/)).toBeTruthy();
  });
});

describe("InventoryPanel", () => {
  it("renders title, description and actions", () => {
    render(
      <InventoryPanel title="بخش" description="توضیح" actions={<button type="button">عمل</button>}>
        محتوا
      </InventoryPanel>,
    );
    expect(screen.getByRole("heading", { name: "بخش" })).toBeTruthy();
    expect(screen.getByText("توضیح")).toBeTruthy();
    expect(screen.getByRole("button", { name: "عمل" })).toBeTruthy();
    expect(screen.getByText("محتوا")).toBeTruthy();
  });
});
