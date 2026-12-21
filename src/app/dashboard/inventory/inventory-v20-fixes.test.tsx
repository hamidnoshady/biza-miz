// @vitest-environment jsdom

/**
 * Regression coverage for the V20 inventory fixes found in the 2026-12-21
 * review: stale drawer snapshots, supplier branch status, scan read-back,
 * silent recipe validation / numeric precision, queued-waste notice, failed
 * list loads and read-only gating.
 */
import { useState } from "react";
import { cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@/app/dashboard/ui";

configure({ asyncUtilTimeout: 5000 });
import { apiOrQueue } from "../offline-queue";
import { SuppliersSection } from "./suppliers-section";
import { ItemsSection } from "./items-section";
import { StockCountsSection } from "./stock-counts-section";
import { RecipesSection } from "./recipes-section";
import { WasteSection } from "./waste-section";
import { TransfersSection } from "./transfers-section";
import type { InventoryItem, Runner, Supplier } from "./food-service-inventory-manager";

vi.mock("@/app/dashboard/ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/dashboard/ui")>();
  return { ...actual, api: vi.fn() };
});

vi.mock("../offline-queue", () => ({ apiOrQueue: vi.fn() }));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: React.ReactNode }) => <a {...props}>{children}</a>,
}));

vi.mock("./vision-count-panel", () => ({ VisionCountPanel: () => null }));

vi.mock("@/components/ui/searchable-select", () => ({
  SearchableSelect: ({
    value,
    onChange,
    options,
    ariaLabel,
    disabled,
  }: {
    value: string;
    onChange: (value: string) => void;
    options: { value: string; label: string }[];
    ariaLabel?: string;
    disabled?: boolean;
  }) => (
    <select
      aria-label={ariaLabel ?? options[0]?.label ?? "select"}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  ),
}));

const request = vi.mocked(api);
const queueRequest = vi.mocked(apiOrQueue);

const ITEM: InventoryItem = {
  id: "item-1",
  name: "قهوه",
  sku: "COF-1",
  unit: "g",
  reorder_level: null,
  avg_cost: "0",
  purchase_unit: null,
  purchase_unit_factor: "1",
  is_active: true,
  is_produced: false,
  image_media_id: null,
  stock: 10,
};

const SUPPLIER: Supplier = {
  id: "sup-1",
  name: "تأمین‌کننده نمونه",
  phone: "09120000000",
  notes: null,
  is_active: true,
  partyId: "party-1",
  partyActive: true,
  displayName: "تأمین‌کننده نمونه",
  displayPhone: "09120000000",
};

function successRunner(): Runner {
  return async (fn, onError) => {
    const result = await fn();
    if (!result.ok) {
      onError?.((result.data as { error?: string })?.error ?? "خطای غیرمنتظره");
      return false;
    }
    return true;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  request.mockResolvedValue({ ok: true, status: 200, aborted: false, data: {} } as never);
  queueRequest.mockResolvedValue({ ok: true, queued: false, data: {} } as never);
});

afterEach(() => cleanup());

describe("inventory V20 drawer snapshot fixes", () => {
  it("ItemsSection updates the edit drawer's active label after a toggle", async () => {
    function Harness() {
      const [items, setItems] = useState<InventoryItem[]>([ITEM]);
      const run: Runner = async (fn, onError) => {
        const result = await fn();
        if (!result.ok) {
          onError?.((result.data as { error?: string })?.error ?? "خطا");
          return false;
        }
        setItems((prev) => prev.map((item) => ({ ...item, is_active: !item.is_active })));
        return true;
      };
      return <ItemsSection items={items} busy={false} run={run} canAdjust />;
    }

    render(<Harness />);
    fireEvent.click(screen.getAllByText("قهوه")[0]);
    const disable = await screen.findByRole("button", { name: "غیرفعال کردن" });
    fireEvent.click(disable);
    expect(await screen.findByRole("button", { name: "فعال کردن" })).toBeTruthy();
  });

  it("SuppliersSection shows the branch alias status, not a linked party's active flag", () => {
    render(
      <SuppliersSection
        suppliers={[{ ...SUPPLIER, is_active: false, partyActive: true }]}
        busy={false}
        run={successRunner()}
        canAdjust
      />,
    );
    expect(screen.queryByText("فعال")).toBeNull();
    expect(screen.getAllByText("غیرفعال").length).toBeGreaterThan(0);
  });

  it("SuppliersSection refreshes the open drawer after toggling active", async () => {
    function Harness() {
      const [suppliers, setSuppliers] = useState<Supplier[]>([SUPPLIER]);
      const run: Runner = async (fn, onError) => {
        const result = await fn();
        if (!result.ok) {
          onError?.((result.data as { error?: string })?.error ?? "خطا");
          return false;
        }
        setSuppliers((prev) =>
          prev.map((supplier) =>
            supplier.id === SUPPLIER.id ? { ...supplier, is_active: !supplier.is_active } : supplier,
          ),
        );
        return true;
      };
      return (
        <SuppliersSection suppliers={suppliers} busy={false} run={run} canAdjust locationName="شعبه" />
      );
    }

    render(<Harness />);
    fireEvent.click(screen.getAllByText("تأمین‌کننده نمونه")[0]);
    fireEvent.click(await screen.findByRole("button", { name: "غیرفعال کردن" }));
    expect(await screen.findByRole("button", { name: "فعال کردن" })).toBeTruthy();
    expect(screen.getAllByText("غیرفعال").length).toBeGreaterThan(0);
  });
});

describe("stock count scanner read-back", () => {
  it("shows the new tally on the very first scan", async () => {
    request.mockImplementation(async (path: unknown) => {
      const url = String(path);
      if (url.startsWith("/api/inventory/stock-counts")) {
        return { ok: true, status: 200, aborted: false, data: { counts: [] } } as never;
      }
      if (url.startsWith("/api/inventory/barcodes/lookup")) {
        return {
          ok: true,
          status: 200,
          aborted: false,
          data: {
            matches: [{ inventoryItemId: "item-1", itemName: "قهوه", unit: "g", code: "123" }],
          },
        } as never;
      }
      return { ok: true, status: 200, aborted: false, data: {} } as never;
    });

    render(
      <StockCountsSection items={[ITEM]} busy={false} run={successRunner()} canAdjust />,
    );
    fireEvent.click(screen.getByRole("button", { name: "شمارش جدید" }));
    const scanner = await screen.findByPlaceholderText("اسکن بارکد…");
    fireEvent.change(scanner, { target: { value: "123" } });
    fireEvent.keyDown(scanner, { key: "Enter" });

    expect(await screen.findByText(/شمارش‌شده: ۱ g/)).toBeTruthy();
  });

  it("hides edit/delete actions in the count detail drawer for view-only users", async () => {
    request.mockImplementation(async (path: unknown) => {
      const url = String(path);
      if (url === "/api/inventory/stock-counts") {
        return {
          ok: true,
          status: 200,
          aborted: false,
          data: {
            counts: [
              {
                id: "count-1",
                note: null,
                counted_at: "2026-12-20T00:00:00Z",
                counted_by_name: "مدیر",
                line_count: "1",
                shortage_value: "0",
                surplus_value: "0",
                reversed: false,
              },
            ],
          },
        } as never;
      }
      if (url === "/api/inventory/stock-counts/count-1") {
        return {
          ok: true,
          status: 200,
          aborted: false,
          data: {
            count: {
              id: "count-1",
              note: null,
              countedAt: "2026-12-20T00:00:00Z",
              countedByName: "مدیر",
              reversed: false,
              lines: [],
            },
          },
        } as never;
      }
      return { ok: true, status: 200, aborted: false, data: {} } as never;
    });

    render(
      <StockCountsSection
        items={[ITEM]}
        busy={false}
        run={successRunner()}
        canAdjust={false}
      />,
    );
    fireEvent.click(await screen.findByText("مدیر"));
    expect(await screen.findByText(/دسترسی شما فقط مشاهده است/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "ذخیره تغییرات" })).toBeNull();
    expect(screen.queryByRole("button", { name: "حذف شمارش" })).toBeNull();
  });
});

describe("recipe form validation and canonical quantities", () => {
  it("shows a validation error instead of silently ignoring a missing ingredient, then sends exact text", async () => {
    render(
      <RecipesSection
        items={[ITEM]}
        menuItems={[{ id: "menu-1", name: "لاته" }]}
        modifiers={[{ id: "mod-1", name: "شات", group_id: "group-1", group_name: "افزودنی" }]}
        recipes={[]}
        modifierRecipes={[]}
        busy={false}
        run={successRunner()}
      />,
    );

    fireEvent.change(screen.getByLabelText("آیتم منو را انتخاب کنید…"), {
      target: { value: "menu-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "افزودن ماده" }));
    const drawer = await screen.findByRole("dialog", { name: "افزودن ماده به رسپی" });
    // Missing ingredient + a filled quantity reaches the handler (empty
    // quantity is stopped earlier by the input's native `required`).
    fireEvent.change(within(drawer).getByPlaceholderText("مثلاً ۱۸"), {
      target: { value: "2" },
    });
    fireEvent.click(within(drawer).getByRole("button", { name: "ثبت ماده" }));
    expect(await screen.findByText("آیتم منو و قلم انبار را انتخاب کنید.")).toBeTruthy();
    expect(request.mock.calls.some(([path]) => String(path) === "/api/inventory/recipes")).toBe(false);

    fireEvent.change(within(drawer).getByLabelText("قلم انبار را انتخاب کنید…"), {
      target: { value: "item-1" },
    });
    fireEvent.change(within(drawer).getByPlaceholderText("مثلاً ۱۸"), {
      target: { value: "0.0000001" },
    });
    fireEvent.click(within(drawer).getByRole("button", { name: "ثبت ماده" }));

    await waitFor(() => {
      const call = request.mock.calls.find(([path]) => String(path) === "/api/inventory/recipes");
      expect(call).toBeTruthy();
      const init = call?.[1] as { body?: string } | undefined;
      expect(JSON.parse(init?.body ?? "{}")).toEqual({
        menuItemId: "menu-1",
        inventoryItemId: "item-1",
        quantity: "0.0000001",
      });
    });
  });

  it("sends signed modifier deltas as exact text", async () => {
    render(
      <RecipesSection
        items={[ITEM]}
        menuItems={[{ id: "menu-1", name: "لاته" }]}
        modifiers={[{ id: "mod-1", name: "شات", group_id: "group-1", group_name: "افزودنی" }]}
        recipes={[]}
        modifierRecipes={[]}
        busy={false}
        run={successRunner()}
      />,
    );

    fireEvent.change(screen.getByLabelText("افزودنی را انتخاب کنید…"), {
      target: { value: "mod-1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "افزودن اثر" }));
    const drawer = await screen.findByRole("dialog", { name: "افزودن اثر افزودنی" });
    fireEvent.change(within(drawer).getByLabelText("قلم انبار را انتخاب کنید…"), {
      target: { value: "item-1" },
    });
    fireEvent.change(within(drawer).getByPlaceholderText("منفی یا مثبت"), {
      target: { value: "-0.0000001" },
    });
    fireEvent.click(within(drawer).getByRole("button", { name: "ثبت اثر" }));

    await waitFor(() => {
      const call = request.mock.calls.find(
        ([path]) => String(path) === "/api/inventory/modifier-recipes",
      );
      expect(call).toBeTruthy();
      const init = call?.[1] as { body?: string } | undefined;
      expect(JSON.parse(init?.body ?? "{}")).toEqual({
        modifierId: "mod-1",
        inventoryItemId: "item-1",
        quantityDelta: "-0.0000001",
      });
    });
  });
});

describe("offline-queued waste notice", () => {
  it("keeps the queued confirmation visible after the drawer closes", async () => {
    request.mockImplementation(async (path: unknown) => {
      if (String(path) === "/api/inventory/waste") {
        return { ok: true, status: 200, aborted: false, data: { entries: [] } } as never;
      }
      return { ok: true, status: 200, aborted: false, data: {} } as never;
    });
    queueRequest.mockResolvedValue({ ok: true, queued: true, data: {} } as never);

    render(
      <WasteSection items={[ITEM]} busy={false} run={successRunner()} canAdjust />,
    );
    fireEvent.click(screen.getByRole("button", { name: "ثبت ضایعات" }));
    const drawer = await screen.findByRole("dialog", { name: "ثبت ضایعات" });
    fireEvent.change(within(drawer).getByLabelText("قلم انبار را انتخاب کنید…"), {
      target: { value: "item-1" },
    });
    fireEvent.change(within(drawer).getByRole("textbox", { name: /مقدار/ }), {
      target: { value: "2" },
    });
    fireEvent.click(within(drawer).getByRole("button", { name: "ثبت ضایعات" }));

    expect(
      await screen.findByText(/اتصال به سرور محلی قطع است — این ضایعات ذخیره شد/),
    ).toBeTruthy();
  });
});

describe("failed list loads", () => {
  it("TransfersSection shows an error and recovers via retry instead of an endless skeleton", async () => {
    let calls = 0;
    request.mockImplementation(async (path: unknown) => {
      const url = String(path);
      if (url === "/api/inventory/transfers") {
        calls += 1;
        if (calls === 1) {
          return { ok: false, status: 500, aborted: false, data: {} } as never;
        }
        return {
          ok: true,
          status: 200,
          aborted: false,
          data: {
            transfers: [
              {
                id: "t-1",
                status: "draft",
                note: null,
                created_at: "2026-12-20T00:00:00Z",
                shipped_at: null,
                received_at: null,
                cancelled_at: null,
                source_location_name: "انبار اصلی",
                destination_location_name: "انبار دوم",
                line_count: 1,
              },
            ],
          },
        } as never;
      }
      if (url === "/api/locations/active") {
        return { ok: true, status: 200, aborted: false, data: { locations: [] } } as never;
      }
      return { ok: true, status: 200, aborted: false, data: {} } as never;
    });

    render(<TransfersSection busy={false} run={successRunner()} canAdjust />);
    expect(await screen.findByText(/دریافت انتقال‌ها ناموفق بود/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText(/انبار اصلی/)).toBeTruthy();
  });

  it("disables mutation entry points for view-only users", async () => {
    request.mockImplementation(async (path: unknown) => {
      if (String(path) === "/api/inventory/transfers") {
        return { ok: true, status: 200, aborted: false, data: { transfers: [] } } as never;
      }
      if (String(path) === "/api/locations/active") {
        return { ok: true, status: 200, aborted: false, data: { locations: [] } } as never;
      }
      return { ok: true, status: 200, aborted: false, data: {} } as never;
    });
    render(<TransfersSection busy={false} run={successRunner()} canAdjust={false} />);
    expect(
      (await screen.findByRole("button", { name: "انتقال جدید" })).hasAttribute("disabled"),
    ).toBe(true);
  });
});
