// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PERMISSIONS } from "@/lib/permissions";
import { partyScopeFor } from "@/lib/parties-scopes";
import type { PartyFormDialogProps } from "./party-form";
import { PartiesSection, type PartiesSectionProps, type PartyListRow } from "./parties-section";

const { formDialog } = vi.hoisted(() => ({
  formDialog: vi.fn<(_: PartyFormDialogProps) => null>(() => null),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: ReactNode } & Record<string, unknown>) => (
    <a href={href} {...props}>{children}</a>
  ),
}));
vi.mock("./party-form", () => ({ PartyFormDialog: formDialog }));
vi.mock("@/app/(app)/accounting/ar-statement-panel", () => ({ ArStatementPanel: () => null }));
vi.mock("@/app/(app)/accounting/ap-statement-panel", () => ({ ApStatementPanel: () => null }));
vi.mock("@/components/mobile/post-call-activity-sheet", () => ({ PostCallActivitySheet: () => null }));

const vendor: PartyListRow = {
  id: "party-1",
  displayName: "فروشگاه آرام",
  role: "Supplier",
  roles: ["Customer", "Supplier"],
  accountingCode: "200001",
  status: true,
};

function response(body: { parties: PartyListRow[]; total: number; businessId: string } | { categories: [] }) {
  return { ok: true, status: 200, json: async () => body } as Response;
}

function stubDirectory(
  list: (params: URLSearchParams) => { parties: PartyListRow[]; total: number } = () => ({ parties: [vendor], total: 1 }),
) {
  const queries: URLSearchParams[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://example.test");
    if (url.pathname === "/api/parties") {
      queries.push(url.searchParams);
      return response({ ...list(url.searchParams), businessId: "business-1" });
    }
    if (url.pathname === "/api/parties/categories") return response({ categories: [] });
    throw new Error(`Unexpected fetch: ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, queries };
}

function directory(props: Partial<PartiesSectionProps> = {}) {
  return (
    <div dir="rtl">
      <PartiesSection scope={partyScopeFor("accounting")} role="owner" permissions={[PERMISSIONS.partiesView]} {...props} />
    </div>
  );
}

const profileLabel = `پروندهٔ ${vendor.displayName}`;

async function accountingRows() {
  // Both responsive layouts are in the DOM; CSS visibility itself needs a browser.
  await screen.findAllByRole("button", { name: profileLabel });
  const table = within(screen.getByRole("table"));
  const list = screen.getAllByRole("list").find((element) =>
    within(element).queryByRole("button", { name: profileLabel }),
  );
  if (!list) throw new Error("Expected a separate responsive list with a profile action");
  const mobileRow = within(list).getAllByRole("listitem").find((element) =>
    within(element).queryByRole("button", { name: profileLabel }),
  );
  if (!mobileRow) throw new Error("Expected a list item with a profile action");
  return { table, mobile: within(mobileRow) };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  formDialog.mockClear();
});

describe("PartiesSection — Accounting directory R3", () => {
  it.each([
    { view: "vendors", supplierLabel: "فروشنده", otherLabel: "تأمین‌کننده" },
    { view: "suppliers", supplierLabel: "تأمین‌کننده", otherLabel: "فروشنده" },
    { view: "all", supplierLabel: "تأمین‌کننده", otherLabel: "فروشنده" },
  ] as const)("uses the correct supplier label in the $view view without dropping other roles", async ({ view, supplierLabel, otherLabel }) => {
    stubDirectory();
    render(directory({ presentation: "accounting-directory", view }));
    const { table, mobile } = await accountingRows();

    for (const row of [table, mobile]) {
      expect(row.getByText(supplierLabel)).toBeTruthy();
      expect(row.getByText("مشتری")).toBeTruthy();
      expect(row.queryByText(otherLabel)).toBeNull();
    }
  });

  it("keeps the default presentation and canonical role labels without opting into R3", async () => {
    stubDirectory();
    render(directory({ view: "vendors", permissions: [PERMISSIONS.partiesView, PERMISSIONS.partiesManage] }));

    const table = within(await screen.findByRole("table"));
    expect(table.getByText("تأمین‌کننده")).toBeTruthy();
    expect(table.queryByText("فروشنده")).toBeNull();
    expect(table.getByRole("button", { name: `ویرایش «${vendor.displayName}»` })).toBeTruthy();
    expect(screen.queryByRole("button", { name: profileLabel })).toBeNull();
  });

  it("opens a read-only profile without exposing write actions or requesting ledger balances", async () => {
    const user = userEvent.setup();
    const { fetchMock } = stubDirectory();
    render(directory({ presentation: "accounting-directory", view: "all" }));
    const { table, mobile } = await accountingRows();

    expect(table.getByRole("button", { name: profileLabel })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(افزودن|ویرایش|بایگانی|حذف)/ })).toBeNull();
    for (const row of [table, mobile]) {
      expect(row.queryByText(/مانده/)).toBeNull();
      expect(row.queryByText(/ریال|تومان/)).toBeNull();
    }

    expect(formDialog).not.toHaveBeenCalled();
    await user.click(mobile.getByRole("button", { name: profileLabel }));
    expect(formDialog.mock.lastCall?.[0]).toMatchObject({
      partyId: vendor.id,
      readOnly: true,
    });
    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith("/api/ledger/"))).toBe(false);
  });

  it("uses the filtered server total, keeps paging on the API, and resets paging for archive and search filters", async () => {
    const user = userEvent.setup();
    const parties = Array.from({ length: 23 }, (_, index) => ({
      ...vendor,
      id: `supplier-${index + 1}`,
      displayName: `همکار نمونه ${index + 1}`,
    }));
    const archived = { ...vendor, id: "archived-1", displayName: "همکار بایگانی‌شده", status: false };
    const { queries } = stubDirectory((params) => {
      if (params.get("q") === "بایگانی" && params.get("includeInactive") === "1") {
        return { parties: [archived], total: 1 };
      }
      const page = Number(params.get("page"));
      const pageSize = Number(params.get("pageSize"));
      return { parties: parties.slice((page - 1) * pageSize, page * pageSize), total: parties.length };
    });
    render(directory({ presentation: "accounting-directory", view: "vendors", initialQuery: "  همکار  " }));

    await screen.findByRole("button", { name: /بعدی/ });
    const queryFor = (page: string, q = "همکار") => ({ page, pageSize: "20", roles: "Supplier", q });
    const latestQuery = () => Object.fromEntries(queries.at(-1) ?? []);
    expect(latestQuery()).toEqual(queryFor("1"));

    await user.click(screen.getByRole("button", { name: /بعدی/ }));
    const table = within(screen.getByRole("table"));
    await table.findByRole("button", { name: `پروندهٔ ${parties[20].displayName}` });
    expect(latestQuery()).toEqual(queryFor("2"));
    expect(table.getAllByRole("row")).toHaveLength(4); // One header plus three results on page 2.
    expect(screen.getAllByText(/(?:^|[^۰-۹])۲۳(?:$|[^۰-۹])/).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("checkbox", { name: "نمایش بایگانی‌شده‌ها" }));
    await waitFor(() => expect(latestQuery()).toEqual({ ...queryFor("1"), includeInactive: "1" }));

    fireEvent.change(screen.getByRole("searchbox", { name: "جستجوی اشخاص با نام یا تلفن" }), {
      target: { value: "  بایگانی  " },
    });
    await within(screen.getByRole("table")).findByRole("button", { name: `پروندهٔ ${archived.displayName}` });
    expect(latestQuery()).toEqual({ ...queryFor("1", "بایگانی"), includeInactive: "1" });
  });

  it("distinguishes a signed customer balance, a settled customer and a supplier without a customer account", async () => {
    const user = userEvent.setup();
    const first = { ...vendor, phone: "09121234567" };
    const settled = { ...vendor, id: "settled", displayName: "پرونده تسویه" };
    const supplier = { ...vendor, id: "supplier", roles: ["Supplier"], displayName: "شرکت پخش" };
    const { fetchMock } = stubDirectory(() => ({ parties: [first, settled, supplier], total: 43 }));
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === "/api/ledger/ar/customers") {
        return {
          ok: true, status: 200,
          json: async () => ({ customers: [{ customerId: first.id, balance: -8876543210123450 }] }),
        } as Response;
      }
      return originalFetch(input);
    });
    render(directory({ presentation: "accounting-directory", permissions: [PERMISSIONS.partiesView, PERMISSIONS.ledgerView] }));
    const { table, mobile } = await accountingRows();
    const amount = /[-−]۸۸۷٬۶۵۴٬۳۲۱٬۰۱۲٬۳۴۵ تومان/;
    expect(await table.findByText(amount)).toBeTruthy();
    expect(mobile.getByText(amount).getAttribute("dir")).toBe("ltr");
    expect(table.getByText("۰ تومان")).toBeTruthy();
    expect(table.getByText("—")).toBeTruthy();
    expect(screen.getAllByText("۴۳").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("checkbox", { name: "دارای ماندهٔ دریافتنی" }));
    expect(table.queryByText(settled.displayName)).toBeNull();
    expect(table.queryByText(supplier.displayName)).toBeNull();
    expect(table.getByText(first.displayName)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([input]) => String(input).startsWith("/api/parties?"))).toHaveLength(1);
  });

  it("does not manufacture a zero or a global balance count if the ledger rejects the read", async () => {
    const { fetchMock } = stubDirectory();
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input) => {
      if (String(input) === "/api/ledger/ar/customers") {
        return { ok: false, status: 403, json: async () => ({ error: "forbidden" }) } as Response;
      }
      return originalFetch(input);
    });
    render(directory({ presentation: "accounting-directory", permissions: [PERMISSIONS.partiesView, PERMISSIONS.ledgerView] }));
    const { table, mobile } = await accountingRows();
    for (const layout of [table, mobile]) expect(layout.queryByText(/ریال|تومان/)).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "دارای ماندهٔ دریافتنی" })).toBeNull();
  });

  it("keeps category filters and alias tabs wired to their owner", async () => {
    const user = userEvent.setup();
    const onViewChange = vi.fn();
    const { fetchMock, queries } = stubDirectory();
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input) => {
      if (String(input).startsWith("/api/parties/categories")) {
        return { ok: true, status: 200, json: async () => ({ categories: [
          { id: "supplier-group", name: "توزیع", role: "Supplier", isActive: true },
          { id: "staff-group", name: "پرسنل", role: "Employee", isActive: true },
        ] }) } as Response;
      }
      return originalFetch(input);
    });
    render(directory({ presentation: "accounting-directory", view: "vendors", onViewChange }));
    const category = await screen.findByRole("combobox", { name: "فیلتر دسته" });
    expect(within(category).queryByText("پرسنل")).toBeNull();
    await user.selectOptions(category, "supplier-group");
    await waitFor(() => expect(queries.at(-1)?.get("categoryId")).toBe("supplier-group"));
    expect(screen.getAllByRole("tab")).toHaveLength(5);
    await user.click(screen.getByRole("tab", { name: "کارکنان" }));
    expect(onViewChange).toHaveBeenCalledWith("employees");
  });
});
