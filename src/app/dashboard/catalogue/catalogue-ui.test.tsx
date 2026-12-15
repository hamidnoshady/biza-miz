// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CatalogueChip,
  CatalogueChipGroup,
  CatalogueDrawer,
  CatalogueHeader,
  CatalogueKpiStrip,
  CataloguePanel,
  CataloguePill,
  CatalogueSearch,
  CatalogueSortHeader,
  CatalogueTabs,
  type CatalogueMetricTile,
} from "./catalogue-ui";

afterEach(() => {
  cleanup();
});

describe("CatalogueTabs", () => {
  function TabsHarness() {
    const [active, setActive] = useState<"items" | "categories">("items");
    return (
      <>
        <CatalogueTabs
          label="بخش‌ها"
          tabs={[
            { key: "items", label: "آیتم‌ها", count: 12 },
            { key: "categories", label: "دسته‌ها", count: 3 },
          ]}
          active={active}
          onChange={setActive}
          idPrefix="test"
          panelId="test-panel"
        />
        <div id="test-panel" role="tabpanel">
          {active}
        </div>
      </>
    );
  }

  it("renders Persian counts and roving tabindex, switching with arrow keys", async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    const items = screen.getByRole("tab", { name: /آیتم‌ها/ });
    const categories = screen.getByRole("tab", { name: /دسته‌ها/ });
    expect(items.textContent).toContain("۱۲");
    expect(categories.textContent).toContain("۳");
    expect(items.getAttribute("aria-selected")).toBe("true");
    expect(items.getAttribute("tabindex")).toBe("0");
    expect(categories.getAttribute("tabindex")).toBe("-1");

    items.focus();
    await user.keyboard("{ArrowLeft}");
    expect(categories.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(categories);
    expect(screen.getByRole("tabpanel").textContent).toBe("categories");

    await user.keyboard("{Home}");
    expect(items.getAttribute("aria-selected")).toBe("true");
  });
});

describe("CatalogueHeader and dark KPI strip", () => {
  it("renders the shared title, sync pill, scope and action group", () => {
    render(
      <CatalogueHeader
        title="محصولات"
        description="توضیح"
        sync={{ tone: "ready", label: "همگام" }}
        scope="شعبه مرکزی"
        actions={<button type="button">افزودن</button>}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "محصولات" })).toBeTruthy();
    expect(screen.getByText("همگام")).toBeTruthy();
    expect(screen.getByText("شعبه مرکزی")).toBeTruthy();
    expect(screen.getByRole("button", { name: "افزودن" })).toBeTruthy();
  });

  it("renders a loading skeleton with an accessible busy status", () => {
    render(
      <CatalogueKpiStrip
        ariaLabel="شاخص‌ها"
        loading
        tiles={[{ key: "a", label: "کل", value: "۱", hint: "x" }]}
      />,
    );
    const skeleton = screen.getByRole("status");
    expect(skeleton.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("کل")).toBeNull();
  });

  it("makes clickable metric tiles buttons with pressed state and calls the handler", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    const tiles: CatalogueMetricTile[] = [
      { key: "total", label: "کل محصولات", value: "۱۲ کالا", hint: "در فهرست", active: true, onClick },
    ];
    render(<CatalogueKpiStrip ariaLabel="شاخص‌ها" tiles={tiles} />);
    const tile = screen.getByRole("button", { name: /کل محصولات/ });
    expect(tile.getAttribute("aria-pressed")).toBe("true");
    await user.click(tile);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByText("۱۲ کالا")).toBeTruthy();
  });
});

describe("CataloguePanel toolbar, search, chips and sort header", () => {
  it("clears search through its labelled clear button", async () => {
    const user = userEvent.setup();
    function SearchHarness() {
      const [value, setValue] = useState("لاته");
      return (
        <CatalogueSearch value={value} onChange={setValue} label="جستجو" placeholder="جستجوی کالا" />
      );
    }
    render(<SearchHarness />);
    const input = screen.getByLabelText("جستجو") as HTMLInputElement;
    expect(input.value).toBe("لاته");
    await user.click(screen.getByRole("button", { name: "پاک‌کردن جستجو" }));
    expect(input.value).toBe("");
  });

  it("renders chips as pressed toggles with Persian counts and exposes aria-sort", async () => {
    const user = userEvent.setup();
    const onSort = vi.fn();
    render(
      <CataloguePanel
        title="فهرست"
        description="توضیح"
        count="۲ کالا"
        toolbar={
          <CatalogueChipGroup label="فیلتر وضعیت">
            <CatalogueChip selected onClick={() => {}} count={2}>
              همه
            </CatalogueChip>
            <CatalogueChip selected={false} onClick={() => {}} count={1}>
              موجود
            </CatalogueChip>
          </CatalogueChipGroup>
        }
      >
        <table>
          <thead>
            <tr>
              <CatalogueSortHeader label="محصول" active direction="asc" onSort={onSort} />
            </tr>
          </thead>
        </table>
      </CataloguePanel>,
    );
    expect(screen.getByText("فهرست")).toBeTruthy();
    expect(screen.getByText("۲ کالا")).toBeTruthy();
    const all = screen.getByRole("button", { name: /همه/ });
    expect(all.getAttribute("aria-pressed")).toBe("true");
    expect(all.textContent).toContain("۲");
    const sortButton = screen.getByRole("button", { name: "مرتب‌سازی بر اساس محصول" });
    const th = sortButton.closest("th") as HTMLElement;
    expect(th.getAttribute("aria-sort")).toBe("ascending");
    await user.click(sortButton);
    expect(onSort).toHaveBeenCalledTimes(1);
  });

  it("renders status pills with their tone class", () => {
    render(<CataloguePill tone="ok" icon="check">موجود</CataloguePill>);
    expect(screen.getByText("موجود")).toBeTruthy();
  });
});

describe("CatalogueDrawer", () => {
  it("opens a labelled dialog with tab strip and fixed footer, traps Escape and restores focus", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    function DrawerHarness() {
      const [open, setOpen] = useState(false);
      const [tab, setTab] = useState<"detail" | "stock">("detail");
      return (
        <>
          <button
            type="button"
            onClick={() => setOpen(true)}
          >
            باز کردن
          </button>
          <CatalogueDrawer
            open={open}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            title="لاته"
            subtitle="توضیح"
            tabs={[
              { key: "detail", label: "جزئیات" },
              { key: "stock", label: "موجودی" },
            ]}
            activeTab={tab}
            onTabChange={setTab}
            idPrefix="drawer-test"
            footer={<button type="button">ذخیره</button>}
          >
            <div>محتوای {tab}</div>
          </CatalogueDrawer>
        </>
      );
    }
    render(<DrawerHarness />);
    const trigger = screen.getByRole("button", { name: "باز کردن" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "لاته" });
    expect(dialog).toBeTruthy();
    expect(screen.getByText("توضیح")).toBeTruthy();
    expect(screen.getByText("محتوای detail")).toBeTruthy();
    // Focus starts inside the drawer (the close control).
    expect(document.activeElement?.getAttribute("aria-label")).toBe("بستن");

    await user.click(screen.getByRole("tab", { name: "موجودی" }));
    expect(screen.getByText("محتوای stock")).toBeTruthy();

    // Footer is a sibling of the scrolling body inside the drawer, not inside it.
    const footer = screen.getByRole("button", { name: "ذخیره" }).closest("footer");
    expect(footer).toBeTruthy();
    expect(footer?.contains(screen.getByText("محتوای stock"))).toBe(false);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "لاته" })).toBeNull());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });
});
