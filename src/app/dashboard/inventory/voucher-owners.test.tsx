// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { voucherSourceHref } from "@/app/(app)/accounting/voucher-source";
import { api } from "../ui";
import { DocumentsSection } from "./documents-section";
import { PurchasesSection } from "./purchases-section";

const navigation = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
  usePathname: () => "/accounting/inventory",
  useRouter: () => navigation,
}));
vi.mock("../ui", async (original) => ({ ...await original<typeof import("../ui")>(), api: vi.fn() }));

const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const purchaseId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const purchase = {
  id: purchaseId, status: "received", total: "60000", note: "رسید مرجع خرید",
  purchase_date: "2026-01-01", created_at: "2026-01-01T10:00:00Z",
};
const request = vi.mocked(api);

function openSource(source: string, sourceId: string) {
  navigation.params = new URL(voucherSourceHref(source, sourceId)!, "https://example.test").searchParams;
  request.mockImplementation(async (path) => {
    const ok = path === "/api/inventory/purchases" || path === `/api/inventory/purchases/${purchaseId}` ||
      path === `/api/inventory/supplier-returns?id=${id}`;
    return { ok, status: ok ? 200 : 404, aborted: false, data: {
      purchases: [], purchase, items: [],
      supplierReturn: { id, purchase_id: purchaseId, reason: "خرابی بسته", total_value_rial: "20000" },
    } } as never;
  });
  if (navigation.params.get("tab") === "documents") return render(<DocumentsSection readOnly />);
  expect(navigation.params.get("tab")).toBe("purchases");
  return render(<PurchasesSection items={[]} suppliers={[]} busy={false} run={vi.fn()} />);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("food-service voucher owners", () => {
  it("opens a receipt outside the first page", async () => {
    openSource("purchase", purchaseId);
    expect(await screen.findByText(purchase.note)).toBeTruthy();
    expect(request).toHaveBeenCalledWith(`/api/inventory/purchases/${purchaseId}`);
  });

  it("shows the specific return and opens its originating purchase, not the return ID as a purchase", async () => {
    openSource("supplier_return", id);
    expect(await screen.findByText(/خرابی بسته/)).toBeTruthy();
    expect(await screen.findByText(purchase.note)).toBeTruthy();
    expect(request).not.toHaveBeenCalledWith(`/api/inventory/purchases/${id}`);
  });

  it("does not fall back to a purchase when the return is inaccessible", async () => {
    openSource("supplier_return", purchaseId);
    expect(await screen.findByText(/برگشت به تأمین‌کننده پیدا نشد/)).toBeTruthy();
    expect(request).not.toHaveBeenCalledWith(`/api/inventory/purchases/${purchaseId}`);
  });

  it.each(["warehouse_receipt", "warehouse_issue"])("opens the document drawer for %s", async (source) => {
    openSource(source, id);
    await waitFor(() => expect(request).toHaveBeenCalledWith(`/api/inventory/warehouse-documents/${id}`));
  });
});
