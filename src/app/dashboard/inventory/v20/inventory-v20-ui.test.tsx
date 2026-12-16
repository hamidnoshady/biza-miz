// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { InventorySectionRail } from "./inventory-v20-ui";

afterEach(() => cleanup());

describe("InventorySectionRail filter", () => {
  it("filters the visible sections by label and clears back to the full list", async () => {
    const user = userEvent.setup();
    render(
      <InventorySectionRail
        idPrefix="test"
        title="بخش‌های انبار"
        description="آزمایش"
        sections={[
          { key: "warehouses", label: "لیست انبارها" },
          { key: "stock", label: "موجودی انبار" },
          { key: "items", label: "اقلام انبار" },
        ]}
        groups={[
          { label: "انبارها", keys: ["warehouses", "stock"] },
          { label: "اقلام", keys: ["items"] },
        ]}
        active="warehouses"
        onChange={vi.fn()}
      >
        <div>محتوا</div>
      </InventorySectionRail>,
    );

    const nav = screen.getByRole("navigation");
    const input = screen.getByLabelText("فیلتر منوی انبار") as HTMLInputElement;
    expect(input.placeholder).toBe("فیلتر بخش‌های انبار…");
    expect(within(nav).getByRole("button", { name: /لیست انبارها/ })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: /اقلام انبار/ })).toBeTruthy();

    await user.type(input, "موجودی");
    expect(within(nav).getByRole("button", { name: /موجودی انبار/ })).toBeTruthy();
    expect(within(nav).queryByRole("button", { name: /لیست انبارها/ })).toBeNull();
    expect(within(nav).queryByRole("button", { name: /اقلام انبار/ })).toBeNull();

    await user.click(screen.getByRole("button", { name: "پاک کردن فیلتر" }));
    expect(within(nav).getByRole("button", { name: /لیست انبارها/ })).toBeTruthy();
    expect(within(nav).getByRole("button", { name: /اقلام انبار/ })).toBeTruthy();
  });
});
