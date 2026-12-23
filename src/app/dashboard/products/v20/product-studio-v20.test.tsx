// @vitest-environment jsdom

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INDUSTRIES, type Industry } from "@/lib/industries";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";
import type { AttributeDefinition } from "@/lib/product-attributes-service";
import { ProductAddSection } from "../product-add-section";
import { aiSettingsStorageKey } from "./ai-settings";

const colorId = "5b04a6c7-df35-4f35-b26b-1534bce6b391";
const definition: AttributeDefinition = {
  id: colorId,
  locationId: "branch-a",
  name: "رنگ",
  options: ["قرمز", "آبی"],
  isActive: true,
  version: 1,
  usageCount: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}


function installFetch(onCreate?: (payload: Record<string, unknown>) => void, onDescribe?: (payload: Record<string, unknown>) => void) {
  fetchMock.mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    if (url === "/api/products/attributes") return jsonResponse({ definitions: [definition] });
    if (url === "/api/settings/retail-pricing") {
      return jsonResponse({
        policy: {
          fixedOverheadRial: null,
          percentOverhead: null,
          overheadBase: "reference",
          profitMode: "markup",
          profitPercent: 20,
          rounding: "none",
          roundStepRial: 10_000,
          taxMode: "exclusive",
        },
        defaultTaxPercent: null,
      });
    }
    if (url === "/api/products/items/describe" && init?.method === "POST") {
      onDescribe?.(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({
        ok: true,
        draft: { shortDescription: "خلاصهٔ هوش مصنوعی", longDescription: "متن کامل هوش مصنوعی" },
        costRial: 0,
      });
    }
    if (url === "/api/products/items" && init?.method === "POST") {
      onCreate?.(JSON.parse(String(init.body)) as Record<string, unknown>);
      return jsonResponse({ ok: true, message: "created", item: { id: "item-1" } });
    }
    if (url === "/api/products/publications") return jsonResponse({ stores: [] });
    return jsonResponse({ error: "unexpected_request", url }, 500);
  });
}

beforeEach(() => {
  window.localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Products V20 studio", () => {
  it("renders the seven-step rail and moves between steps with the footers", async () => {
    installFetch();
    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "مشخصات اصلی",
      "قیمت‌گذاری",
      "واحدها",
      "توضیحات و انتشار",
      "سفارش",
      "مالیات",
      "تنوع‌ها",
    ]);
    expect(screen.getByRole("tab", { name: "مشخصات اصلی" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("۰۱ · مشخصات اصلی")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "مرحله بعد: قیمت‌گذاری" }));
    expect(screen.getByRole("heading", { name: "قیمت و موجودی اولیه" })).toBeTruthy();
    expect(screen.getByText("۰۲ · قیمت‌گذاری")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "مرحله قبل" }));
    expect(screen.getByRole("heading", { name: "مشخصات اصلی" })).toBeTruthy();
  });

  it("saves AI writing rules on this device and sends them as the describe instruction", async () => {
    let describeBody: Record<string, unknown> | undefined;
    installFetch(undefined, (body) => {
      describeBody = body;
    });
    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    await user.type(await screen.findByLabelText(/نام محصول/), "پیراهن رسمی");
    await user.click(screen.getByRole("tab", { name: "توضیحات و انتشار" }));
    await user.click(screen.getByRole("button", { name: "تنظیمات نوشتن با هوش مصنوعی" }));

    const instruction = await screen.findByLabelText("دستور برای هوش مصنوعی (اختیاری)");
    await user.type(instruction, "برای خریدار عمده");
    await user.selectOptions(screen.getByLabelText("لحن نوشتن"), "رسمی و معتبر");
    await user.type(screen.getByLabelText("قواعد اختصاصی برند"), "قیمت ننویس");
    await user.click(screen.getByRole("button", { name: "ذخیرهٔ تنظیمات" }));

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem(aiSettingsStorageKey("business-1:branch-a")) ?? "{}");
      expect(saved.instruction).toBe("برای خریدار عمده");
      expect(saved.tone).toBe("رسمی و معتبر");
    });

    await user.click(screen.getByRole("button", { name: "نوشتن با هوش مصنوعی" }));
    await waitFor(() => expect(describeBody).toBeDefined());
    expect(String(describeBody?.instruction)).toContain("برای خریدار عمده");
    expect(String(describeBody?.instruction)).toContain("لحن: رسمی و معتبر");
    expect(String(describeBody?.instruction).length).toBeLessThanOrEqual(200);
    expect((await screen.findByLabelText("توضیح کوتاه") as HTMLTextAreaElement).value).toBe("خلاصهٔ هوش مصنوعی");
  });

  it("applies a scanned/manual barcode from the offcanvas to the product", async () => {
    installFetch();
    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    await user.click(await screen.findByRole("button", { name: "اسکن بارکد محصول با دوربین گوشی یا بارکدخوان" }));
    const manual = await screen.findByLabelText(/یا بارکد را وارد کنید/);
    await user.type(manual, "6260101234567");
    await user.click(screen.getByRole("button", { name: "ثبت بارکد در محصول" }));
    expect((screen.getByLabelText("بارکد") as HTMLInputElement).value).toBe("6260101234567");
  });

  it("stores drafts in the side rail and reopens them", async () => {
    installFetch();
    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    // An untouched form (default publishStatus) is not content, so stash stays disabled.
    const stash = (await screen.findByRole("button", { name: "ذخیره پیش‌نویس" })) as HTMLButtonElement;
    expect(stash.disabled).toBe(true);

    await user.type(await screen.findByLabelText(/نام محصول/), "پیراهن کتان");
    expect(stash.disabled).toBe(false);
    await user.click(stash);
    expect(screen.getByRole("button", { name: /^پیراهن کتان/ })).toBeTruthy();
    expect(window.localStorage.getItem("products-add-drafts:v3:business-1:branch-a")).toContain("پیراهن کتان");

    await user.click(screen.getByRole("button", { name: /^پیراهن کتان/ }));
    expect((screen.getByLabelText(/نام محصول/) as HTMLInputElement).value).toBe("پیراهن کتان");
    expect(screen.getByText("پیش‌نویس برای ویرایش باز شد.")).toBeTruthy();
    // Opening a draft from the empty reset form must not stash a second, empty draft.
    const stored = JSON.parse(window.localStorage.getItem("products-add-drafts:v3:business-1:branch-a") ?? "[]");
    expect(stored).toHaveLength(1);
    expect(stored[0].form.name).toBe("پیراهن کتان");
  });

  it("records the Shamsi arrival date as ISO and submits it", async () => {
    let submitted: Record<string, unknown> | undefined;
    installFetch((payload) => {
      submitted = payload;
    });
    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    await user.type(await screen.findByLabelText(/نام محصول/), "کفش چرم");
    await user.click(screen.getByRole("tab", { name: "سفارش" }));
    await user.click(screen.getByRole("button", { name: "امروز" }));
    expect(screen.getByLabelText("تاریخ ورود به انبار (اختیاری)").textContent).toMatch(/[۰-۹]{4}\/[۰-۹]{2}\/[۰-۹]{2}/);

    await user.click(screen.getAllByRole("button", { name: "ثبت محصول" })[0]);
    await waitFor(() => expect(submitted).toBeDefined());
    expect(String(submitted?.arrivalDate)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("adds a variant, scans its barcode and bulk-applies a sale price", async () => {
    installFetch();
    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    await user.click(await screen.findByRole("tab", { name: "تنوع‌ها" }));
    await user.click(screen.getByRole("button", { name: "افزودن تنوع" }));
    const card = screen.getByText("تنوع ۱").closest("article")!;
    await user.selectOptions(within(card).getByLabelText("ویژگی رنگ برای تنوع ۱"), "قرمز");

    await user.click(within(card).getByRole("button", { name: "اسکن بارکد تنوع ۱" }));
    const manual = await screen.findByLabelText(/یا بارکد را وارد کنید/);
    await user.type(manual, "ABC-123");
    await user.click(screen.getByRole("button", { name: "ثبت بارکد در محصول" }));
    expect((within(card).getByLabelText("بارکد تنوع ۱") as HTMLInputElement).value).toBe("ABC-123");

    await user.type(screen.getByLabelText("قیمت فروش برای همهٔ تنوع‌ها"), "500");
    await user.click(screen.getAllByRole("button", { name: "اعمال به همه" })[0]);
    expect((within(card).getByLabelText("قیمت فروش تنوع ۱") as HTMLInputElement).value).toBe("۵۰۰");
  });

  it("keeps real attribute fetch, error alert with retry, and forbidden copy for variant-workspace trades", async () => {
    let attempts = 0;
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
      if (url === "/api/products/attributes") {
        attempts += 1;
        if (attempts === 1) return jsonResponse({ error: "server_error" }, 500);
        if (attempts === 2) return jsonResponse({ error: "forbidden" }, 403);
        return jsonResponse({ definitions: [definition] });
      }
      return jsonResponse({ error: "unexpected_request", url }, 500);
    });

    const user = userEvent.setup();
    render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

    expect(
      await screen.findByText("ویژگی‌های محصول بارگیری نشد. اطلاعات پیش‌نویس حفظ شده است؛ دوباره تلاش کنید."),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    expect(await screen.findByText("برای ساخت تنوع، اجازهٔ مشاهدهٔ ویژگی‌های محصول لازم است.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    await waitFor(() => {
      expect(screen.queryByText("برای ساخت تنوع، اجازهٔ مشاهدهٔ ویژگی‌های محصول لازم است.")).toBeNull();
      expect(screen.queryByText(/ویژگی‌های محصول بارگیری نشد/)).toBeNull();
    });
    expect(attempts).toBe(3);
  });

  it.each(["industry_mismatch", "module_unavailable"] as const)(
    "does not show the false load-error alert if /api/products/attributes responds 403 %s",
    async (errorCode) => {
      fetchMock.mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
        if (url === "/api/products/attributes") return jsonResponse({ error: errorCode }, 403);
        return jsonResponse({ error: "unexpected_request", url }, 500);
      });

      render(<ProductAddSection draftScope="business-1:branch-a" industry="accessories" apiBase="/api/accessories" />);

      expect(await screen.findByRole("heading", { name: "افزودن محصول" })).toBeTruthy();
      expect(screen.queryByText(/ویژگی‌های محصول بارگیری نشد/)).toBeNull();
      expect(screen.queryByRole("button", { name: "تلاش دوباره" })).toBeNull();
    },
  );

  it.each([
    ["jewelry", "/api/jewelry"],
    ["watch", "/api/watch"],
    ["automotive", "/api/automotive"],
    ["food_service", "/api/products"],
    ["service_saas", "/api/products"],
    ["architecture_construction", "/api/products"],
    ["advertising_agency", "/api/products"],
  ] as const)(
    "renders %s cleanly without fetching variant-only endpoints or showing a load-error alert",
    async (industry, base) => {
      fetchMock.mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
        return jsonResponse(
          { error: industry === "jewelry" || industry === "watch" || industry === "automotive" ? "industry_mismatch" : "module_unavailable" },
          403,
        );
      });

      const user = userEvent.setup();
      render(<ProductAddSection draftScope="business-1:branch-a" industry={industry} apiBase={base} />);

      expect(await screen.findByRole("heading", { name: "افزودن محصول" })).toBeTruthy();
      expect(screen.queryByText(/ویژگی‌های محصول بارگیری نشد/)).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();

      // Step 02 (pricing) must not fire /api/settings/retail-pricing for non-variant trades.
      await user.click(screen.getByRole("tab", { name: "قیمت‌گذاری" }));
      expect(screen.getByRole("heading", { name: "قیمت و موجودی اولیه" })).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();

      // Step 07 (variants) explains calmly that attribute-based variants do not apply.
      await user.click(
        screen.getByRole("tab", { name: industry === "watch" ? "مشخصات محصول ساده" : "تنوع‌ها" }),
      );
      expect(screen.getByText(/برای این نوع کسب‌وکار در دسترس نیستند/)).toBeTruthy();
      expect(screen.queryByText(/ویژگی‌های محصول بارگیری نشد/)).toBeNull();
    },
  );

  it("presents watch as a simple product and links to Watch Operations instead of disabled variant controls", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
      return jsonResponse({ error: "unexpected_request", url }, 500);
    });
    const user = userEvent.setup();
    const { container } = render(
      <ProductAddSection draftScope="business-1:branch-a" industry="watch" apiBase="/api/watch" />,
    );

    expect(await screen.findByText("محصول ساده")).toBeTruthy();
    expect(screen.getByText(/ثبت محصول ساده \(بدون تنوع\)/)).toBeTruthy();
    expect(container.querySelectorAll('button[form="product-add-form"]')).toHaveLength(1);
    await user.click(screen.getByRole("tab", { name: "مشخصات محصول ساده" }));

    expect(screen.queryByRole("tab", { name: "تنوع‌ها" })).toBeNull();
    expect(screen.getByRole("tab", { name: "مشخصات محصول ساده" }).textContent).not.toContain("تنوع‌ها");
    const link = screen.getByRole("link", { name: "عملیات ساعت · افزودن مدل ساعت" });
    expect(link.getAttribute("href")).toBe("/accounting/watch");
    expect(screen.getByRole("heading", { level: 2, name: "مشخصات محصول ساده" })).toBeTruthy();
    expect(screen.getByText(/ویژگی‌های رنگ\/سایز و ماتریس تنوع در دسترس نیستند/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "تنوع‌های محصول" })).toBeNull();
    expect(screen.getByText("محصول ساده (بدون تنوع ویژگی‌محور)")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "افزودن تنوع" })).toBeNull();
    expect(screen.queryByRole("button", { name: "ساخت با ماتریس" })).toBeNull();
    // The final step keeps its primary submit in the step footer only; the
    // desktop header submit is removed so only one green action is visible.
    expect(container.querySelectorAll('button[form="product-add-form"]')).toHaveLength(0);
    expect(screen.getAllByRole("button", { name: "ثبت محصول" })).toHaveLength(2);
  });

  it.each(INDUSTRIES)("renders /accounting/products/new studio without load error for every industry (%s)", async (industry: Industry) => {
    fetchMock.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
      if (url === "/api/products/attributes") {
        return isProductWorkspaceIndustry(industry)
          ? jsonResponse({ definitions: [] })
          : jsonResponse({ error: "industry_mismatch" }, 403);
      }
      return jsonResponse({ error: "unexpected_request", url }, 500);
    });

    const base = isProductWorkspaceIndustry(industry)
      ? "/api/accessories"
      : industry === "jewelry" || industry === "watch" || industry === "automotive"
        ? `/api/${industry}`
        : "/api/products";

    render(<ProductAddSection draftScope="business-1:branch-a" industry={industry} apiBase={base} />);

    expect(await screen.findByRole("heading", { name: "افزودن محصول" })).toBeTruthy();
    expect(screen.queryByText(/ویژگی‌های محصول بارگیری نشد/)).toBeNull();
    if (isProductWorkspaceIndustry(industry)) {
      expect(fetchMock).toHaveBeenCalledWith("/api/products/attributes", expect.anything());
    } else {
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });
});
