// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AttributesSection } from "./attributes-section";
import type { AttributeDefinition } from "@/lib/product-attributes-service";
import { INDUSTRIES } from "@/lib/industries";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";

const definition: AttributeDefinition = {
  id: "5b04a6c7-df35-4f35-b26b-1534bce6b391",
  locationId: "branch-a",
  name: "رنگ",
  options: ["قرمز"],
  isActive: true,
  version: 3,
  usageCount: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const fetchMock = vi.fn<typeof fetch>();

class ResizeObserverMock implements ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function listResponse(rows: AttributeDefinition[] = [definition]): Response {
  return jsonResponse({ definitions: rows });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AttributesSection", () => {
  it("renders definitions without edit affordances for a view-only member", async () => {
    fetchMock.mockResolvedValueOnce(listResponse());
    render(<AttributesSection canEdit={false} />);

    expect(await screen.findByText("رنگ")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "منوی رنگ" })).toBeNull();
    expect(screen.queryByRole("button", { name: "افزودن ویژگی" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ویرایش" })).toBeNull();
  });

  it("offers a page-specific retry after an initial load failure", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: "network_error" }, 503))
      .mockResolvedValueOnce(listResponse());
    const user = userEvent.setup();
    render(<AttributesSection canEdit={false} />);

    expect(await screen.findByText(/بارگیری نشد/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText("رنگ")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("commits a pending typed option and the editor version on save", async () => {
    fetchMock
      .mockResolvedValueOnce(listResponse())
      .mockResolvedValueOnce(jsonResponse({ definition: { ...definition, options: ["قرمز", "مشکی"], version: 4 } }))
      .mockResolvedValueOnce(listResponse([{ ...definition, options: ["قرمز", "مشکی"], version: 4 }]));
    const user = userEvent.setup();
    render(<AttributesSection canEdit />);

    await user.click(await screen.findByRole("button", { name: "منوی رنگ" }));
    await user.click(await screen.findByRole("menuitem", { name: "ویرایش" }));
    await user.type(screen.getByLabelText("افزودن مقدار (اختیاری)"), "مشکی");
    await user.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرها" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const [, patch] = fetchMock.mock.calls[1];
    expect(patch?.method).toBe("PATCH");
    expect(JSON.parse(String(patch?.body))).toMatchObject({
      name: "رنگ",
      options: ["قرمز", "مشکی"],
      version: 3,
    });
    expect(await screen.findByRole("status")).toBeTruthy();
  });

  it("keeps local edits on a version conflict and makes the reload/merge choice explicit", async () => {
    const remote = { ...definition, name: "طیف رنگ", options: ["آبی"], version: 4 };
    fetchMock
      .mockResolvedValueOnce(listResponse())
      .mockResolvedValueOnce(jsonResponse({ error: "edit_conflict", current: remote }, 409))
      .mockResolvedValueOnce(jsonResponse({ definition: { ...remote, name: "رنگ محلی", version: 5 } }))
      .mockResolvedValueOnce(listResponse());
    const user = userEvent.setup();
    render(<AttributesSection canEdit />);

    await user.click(await screen.findByRole("button", { name: "منوی رنگ" }));
    await user.click(await screen.findByRole("menuitem", { name: "ویرایش" }));
    const nameField = screen.getByLabelText("عنوان ویژگی *");
    await user.clear(nameField);
    await user.type(nameField, "رنگ محلی");
    await user.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرها" }));

    await user.click(await screen.findByRole("button", { name: "ادغام تغییرهای من با نسخهٔ جدید" }));
    await user.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرها" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const [, retry] = fetchMock.mock.calls[2];
    expect(JSON.parse(String(retry?.body))).toMatchObject({
      name: "رنگ محلی",
      options: ["آبی"],
      version: 4,
    });
  });

  it("explains in-use deletion and directs the user to deactivate instead", async () => {
    const used = { ...definition, usageCount: 2 };
    fetchMock.mockResolvedValueOnce(listResponse([used]));
    const user = userEvent.setup();
    render(<AttributesSection canEdit />);

    await user.click(await screen.findByRole("button", { name: "منوی رنگ" }));
    await user.click(await screen.findByRole("menuitem", { name: "حذف ویژگی" }));
    expect(await screen.findByText(/در ۲ تنوع استفاده شده است/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "ویرایش و غیرفعال‌سازی" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "حذف ویژگی" })).toBeNull();
  });

  it("offers the industry's attribute templates only to an editor, and applies one (#1567)", async () => {
    fetchMock
      .mockResolvedValueOnce(listResponse())
      .mockResolvedValueOnce(jsonResponse({ ok: true, created: 3, skipped: 1 }))
      .mockResolvedValueOnce(listResponse());
    const user = userEvent.setup();
    render(<AttributesSection canEdit industry="fashion_apparel" />);

    await user.click(await screen.findByRole("button", { name: "افزودن از قالب" }));
    await user.click(await screen.findByRole("menuitem", { name: "پوشاک" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const [, post] = fetchMock.mock.calls[1];
    expect(post?.method).toBe("POST");
    expect(JSON.parse(String(post?.body))).toEqual({ templateKey: "fashion_apparel" });
    // No jest-dom in this project — plain DOM assertions (see expense-section).
    expect((await screen.findByRole("status")).textContent).toMatch(/۳ ویژگی اضافه شد/);
  });

  it("shows no template control without edit permission or an industry", async () => {
    fetchMock.mockResolvedValue(listResponse());
    const { unmount } = render(<AttributesSection canEdit={false} industry="fashion_apparel" />);
    await screen.findByText("رنگ");
    expect(screen.queryByRole("button", { name: "افزودن از قالب" })).toBeNull();
    unmount();

    render(<AttributesSection canEdit />);
    await screen.findByText("رنگ");
    expect(screen.queryByRole("button", { name: "افزودن از قالب" })).toBeNull();
  });

  it("shows the not-available state for a trade without a variant catalogue and never calls the attributes API", async () => {
    render(<AttributesSection canEdit industry="food_service" />);
    expect(await screen.findByTestId("attributes-unavailable")).toBeTruthy();
    expect(screen.queryByText(/بارگیری نشد/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("filters by the status segment and shows accurate Persian counts", async () => {
    const inactive: AttributeDefinition = { ...definition, id: "second-id", name: "جنس", isActive: false };
    fetchMock.mockResolvedValueOnce(listResponse([definition, inactive]));
    const user = userEvent.setup();
    render(<AttributesSection canEdit />);

    expect(await screen.findByText("رنگ")).toBeTruthy();
    const activeBtn = screen.getByRole("button", { name: /^فعال/ });
    // "همه ۲" / "فعال ۱" / "غیرفعال ۱" — counts carried in the button text
    expect(activeBtn.textContent).toContain("۱");
    await user.click(activeBtn);
    expect(screen.getByText("رنگ")).toBeTruthy();
    expect(screen.queryByText("جنس")).toBeNull();
    const inactiveBtn = screen.getByRole("button", { name: /^غیرفعال/ });
    await user.click(inactiveBtn);
    expect(await screen.findByText("جنس")).toBeTruthy();
    expect(screen.queryByText("رنگ")).toBeNull();
  });

  it("shows the read-only hint only for view-only members and uses copy that matches the available actions", async () => {
    fetchMock.mockResolvedValueOnce(listResponse([]));
    const { unmount } = render(<AttributesSection canEdit={false} industry="accessories" />);
    expect(await screen.findByTestId("attributes-readonly-hint")).toBeTruthy();
    expect((await screen.findByText(/هنوز ویژگی‌ای/)).textContent).toBe("هنوز ویژگی‌ای در این شعبه تعریف نشده است.");
    unmount();

    fetchMock.mockResolvedValueOnce(listResponse([]));
    render(<AttributesSection canEdit industry="accessories" />);
    // accessories has no template presets, so the empty copy must not mention "افزودن از قالب"
    expect((await screen.findByText(/هنوز ویژگی‌ای/)).textContent).toContain("با «افزودن ویژگی» شروع کنید");
    expect(screen.queryByTestId("attributes-readonly-hint")).toBeNull();
  });

  it("caps option chips at six and shows a Persian overflow badge", async () => {
    const many: AttributeDefinition = {
      ...definition,
      options: ["سفید", "مشکی", "طوسی", "آبی", "قرمز", "سبز", "کرم", "قهوه‌ای", "زرد"],
    };
    fetchMock.mockResolvedValueOnce(listResponse([many]));
    render(<AttributesSection canEdit />);

    expect(await screen.findByText("سفید")).toBeTruthy();
    expect(screen.getByText("سبز")).toBeTruthy();
    expect(screen.queryByText("کرم")).toBeNull();
    expect(screen.getByText("+۳")).toBeTruthy();
  });

  it("never triggers a load error across all industries on normal mount", async () => {
    for (const industry of INDUSTRIES) {
      fetchMock.mockReset();
      if (isProductWorkspaceIndustry(industry)) {
        fetchMock.mockResolvedValueOnce(listResponse());
        const { unmount } = render(<AttributesSection canEdit industry={industry} />);
        expect(await screen.findByText("رنگ")).toBeTruthy();
        expect(screen.queryByText(/بارگیری نشد/)).toBeNull();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        unmount();
      } else {
        const { unmount } = render(<AttributesSection canEdit industry={industry} />);
        expect(await screen.findByTestId("attributes-unavailable")).toBeTruthy();
        expect(screen.queryByText(/بارگیری نشد/)).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
        unmount();
      }
    }
  });
});
