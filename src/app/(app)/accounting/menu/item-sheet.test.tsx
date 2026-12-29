// @vitest-environment jsdom

/**
 * Issue #911 — the item Sheet's two behaviours the audit found.
 *
 * 1. Create mode parsed the initial price with the *throwing* parse before
 *    checking whether anything had been typed, so a blank or half-typed price
 *    raised out of `save()` instead of being reported — and a ۰ price (a
 *    perfectly ordinary «price it later») went down the same path.
 * 2. `MenuWorkspace` knows `canEdit` but never passed it in, so a
 *    `menu.view`-only member got a fully editable form whose writes the API
 *    refuses: the screen promised an edit that could never happen.
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RestaurantMenuData, RestaurantMenuItem } from "@/lib/restaurant-menu";
import type { Runner } from "./menu-workspace";
import { ItemSheet } from "./item-sheet";
import { menuErrorMessage, menuFormError } from "./menu-errors";
import { EMBEDDED_MEDIA_DESCRIPTION_MESSAGE } from "@/lib/embedded-media-guard";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const CATEGORY_ID = "22222222-2222-4222-8222-222222222222";

const DATA: RestaurantMenuData = {
  categories: [{ id: CATEGORY_ID, name: "نوشیدنی", taxRate: 0, isActive: true, sortOrder: 0 }],
  items: [],
  modifierGroups: [],
  modifiers: [],
  itemModifierGroups: [],
};

const ITEM: RestaurantMenuItem = {
  id: "11111111-1111-4111-8111-111111111111",
  categoryId: CATEGORY_ID,
  name: "لاته",
  description: null,
  sku: null,
  price: 120_000,
  imageUrl: null,
  imageMediaId: null,
  isActive: true,
  sortOrder: 0,
  targetMarginPercent: null,
};

type SentRequest = { url: string; method: string; body: unknown };
let sent: SentRequest[] = [];
/** How many requests *started* — a gated one is counted before it resolves. */
let started = 0;
/** Holds a request open, so a second click lands while the first is in flight. */
let gate: Promise<void> | null = null;
let respondWith: { status: number; body: unknown } = { status: 200, body: { ok: true, id: "new-id" } };

/** `api()` only reads `ok`, `status` and `json()`. */
function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

/** The workspace's runner: no reload, no busy flag. */
const run: Runner = async (fn) => {
  const result = await fn();
  if (result.ok) return { ok: true as const, data: result.data };
  const error =
    typeof (result.data as { error?: unknown }).error === "string"
      ? String((result.data as { error?: unknown }).error)
      : "خطا";
  return { ok: false as const, error, data: result.data };
};

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  sent = [];
  started = 0;
  gate = null;
  respondWith = { status: 200, body: { ok: true, id: "new-id" } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" || init?.method === "PATCH") {
        started += 1;
        sent.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        if (gate) await gate;
        return jsonResponse(respondWith.status, respondWith.body);
      }
      return jsonResponse(200, {});
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderSheet(overrides: Partial<Parameters<typeof ItemSheet>[0]> = {}) {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  const onChangePrice = vi.fn();
  render(
    <ItemSheet
      mode="create"
      item={null}
      initialFocusAddons={false}
      data={DATA}
      canEdit
      busy={false}
      run={run}
      onClose={onClose}
      onCreated={onCreated}
      onChangePrice={onChangePrice}
      {...overrides}
    />,
  );
  return { onClose, onCreated, onChangePrice };
}

/**
 * The Sheet as `MenuWorkspace` mounts it: the workspace owns `busy` and flips
 * it for the duration of a mutation, which is what disables the CTA between
 * the first press and the reload.
 */
function renderHarness() {
  function Harness() {
    const [busy, setBusy] = useState(false);
    const workspaceRun: Runner = async (fn) => {
      setBusy(true);
      try {
        const result = await fn();
        if (result.ok) return { ok: true as const, data: result.data };
        const error =
          typeof (result.data as { error?: unknown }).error === "string"
            ? String((result.data as { error?: unknown }).error)
            : "خطا";
        return { ok: false as const, error, data: result.data };
      } finally {
        setBusy(false);
      }
    };
    return (
      <ItemSheet
        mode="create"
        item={null}
        initialFocusAddons={false}
        data={DATA}
        canEdit
        busy={busy}
        run={workspaceRun}
        onClose={vi.fn()}
        onCreated={vi.fn()}
        onChangePrice={vi.fn()}
      />
    );
  }
  return render(<Harness />);
}

const priceField = () => screen.getByLabelText(/قیمت \(تومان\)/) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "افزودن آیتم" }) as HTMLButtonElement;

async function fillNameAndCategory(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("نام آیتم"), "لاتهٔ کارامل");
  // The category picker: open it and choose the one option.
  await user.click(screen.getByRole("button", { name: "دستهٔ آیتم" }));
  await user.click(await screen.findByRole("option", { name: "نوشیدنی" }));
}

describe("ItemSheet — creating an item with a price", () => {
  it("creates an item priced ۰ — a real price, not a missing one", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    await user.type(priceField(), "0");
    await user.click(saveButton());

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].url).toBe("/api/menu/items");
    expect(sent[0].body).toMatchObject({ price: 0, categoryId: CATEGORY_ID });
  });

  it("refuses a blank price inline and posts nothing", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    // The price is left exactly as the form opened it: empty.
    expect(priceField().value).toBe("");
    await user.click(saveButton());

    await waitFor(() => expect(screen.getByText("قیمت فروش را درست وارد کنید.")).toBeTruthy());
    expect(sent).toHaveLength(0);

    // Typing a real amount recovers without reopening anything.
    await user.type(priceField(), "45000");
    await user.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ price: 450_000 });
  });

  it("explains a half-typed or negative price instead of throwing out of save()", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    await user.type(priceField(), "-");
    await user.click(saveButton());

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("alert").textContent).toContain("عدد را کامل کنید");
    expect(sent).toHaveLength(0);

    // Completing it into a negative amount is a different, named problem.
    await user.type(priceField(), "500");
    expect(screen.getByRole("alert").textContent).toContain("مبلغ نمی‌تواند منفی باشد");
    await user.click(saveButton());
    expect(sent).toHaveLength(0);
    // The dialog survived: this is the crash.
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("creates exactly one item when the CTA is pressed twice", async () => {
    const user = userEvent.setup();
    renderHarness();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    await user.type(priceField(), "30000");

    // Hold the first request open, the way a slow network would: the second
    // press lands while the first is still in flight.
    let release = () => {};
    gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const cta = saveButton();
    await user.click(cta);
    await user.click(cta);
    release();
    gate = null;

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(started).toBe(1);
    expect(sent[0].body).toMatchObject({ price: 300_000 });
  });
});

describe("ItemSheet — without menu.edit", () => {
  it("opens read-only: no save, no price action, disabled fields", async () => {
    renderSheet({ mode: "edit", item: ITEM, canEdit: false });
    await screen.findByRole("dialog");

    // Nothing to submit — the Sheet is a detail view that closes.
    expect(screen.queryByRole("button", { name: "ذخیرهٔ تغییرات" })).toBeNull();
    // The Sheet's own × is also «بستن»; what matters is that the footer's
    // close is there (and that no save button is).
    const closes = screen.getAllByRole("button", { name: "بستن" });
    expect(closes.some((button) => button.getAttribute("data-slot") !== "sheet-close")).toBe(true);
    // No «تغییر قیمت»: price is a write, and this member has no write.
    expect(screen.queryByRole("button", { name: "تغییر قیمت" })).toBeNull();

    expect((screen.getByLabelText("نام آیتم") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText(/کد کالا/) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("توضیحات") as HTMLTextAreaElement).disabled).toBe(true);
  });

  it("keeps V18 save and cancel distinct and cancel usable during a pending edit", async () => {
    const { onClose } = renderSheet({ mode: "edit", item: ITEM, canEdit: true, busy: true });
    const save = await screen.findByRole("button", { name: "ذخیرهٔ تغییرات" });
    const cancel = screen.getByRole("button", { name: "انصراف" });
    expect(save.classList.contains("v18-btn")).toBe(true);
    expect(save.classList.contains("is-primary")).toBe(true);
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(cancel.classList.contains("v18-btn")).toBe(true);
    expect(cancel.classList.contains("is-primary")).toBe(false);
    expect(cancel.getAttribute("type")).toBe("button");
    await userEvent.setup().click(cancel);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("still offers the price action to a member who may edit", async () => {
    const { onChangePrice } = renderSheet({ mode: "edit", item: ITEM, canEdit: true });
    await screen.findByRole("dialog");

    expect(screen.getByRole("button", { name: "ذخیرهٔ تغییرات" })).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "تغییر قیمت" }));
    expect(onChangePrice).toHaveBeenCalledWith(ITEM);
  });
});

describe("ItemSheet — a save sent twice creates the item once", () => {
  it("retries a save whose answer never arrived with the same create key", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    await user.type(priceField(), "45000");

    // The first attempt fails — a timeout, a dropped connection, a reload
    // mid-flight: anything the operator never saw the answer to, and so is
    // entitled to press «افزودن آیتم» again.
    respondWith = { status: 500, body: { error: "server_error" } };
    await user.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(1));

    respondWith = { status: 200, body: { ok: true, id: "new-id" } };
    await user.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(2));

    const keys = sent.map((request) => (request.body as { idempotencyKey?: string }).idempotencyKey);
    expect(keys[0]).toBeTruthy();
    // The same key both times: the server answers the retry with the item the
    // first attempt created instead of making a second one.
    expect(keys[1]).toBe(keys[0]);
  });

  it("starts a new key once the draft has been created", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    await user.type(priceField(), "45000");

    await user.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    // A second save is a second item, not a replay of the first.
    await user.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(2));

    const keys = sent.map((request) => (request.body as { idempotencyKey?: string }).idempotencyKey);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });
});

/**
 * Issue #910 — what the attach picker offers.
 *
 * The POS index drops a disabled group, so attaching one configures an item
 * the till will never offer. The picker therefore lists enabled groups only;
 * the grouping it is leaving out is named under the field with the way to
 * enable it, so nothing disappears without explanation. A group whose own
 * minimum exceeds its active option count is named before the server refuses
 * it, so the 409 never arrives as an unexplained error.
 */
describe("ItemSheet — the attach picker", () => {
  const MILK_ID = "33333333-3333-4333-8333-333333333333";
  const SIZE_ID = "44444444-4444-4444-8444-444444444444";

  function attachData(): RestaurantMenuData {
    return {
      categories: DATA.categories,
      items: [ITEM],
      modifierGroups: [
        { id: MILK_ID, name: "شیر جایگزین", minSelect: 0, maxSelect: 2, isActive: false, sortOrder: 0 },
        { id: SIZE_ID, name: "اندازه", minSelect: 2, maxSelect: 2, isActive: true, sortOrder: 1 },
      ],
      modifiers: [
        { id: "m1", groupId: MILK_ID, name: "سوپ", priceDelta: 0, isActive: true, sortOrder: 0 },
        { id: "m2", groupId: SIZE_ID, name: "بزرگ", priceDelta: 0, isActive: true, sortOrder: 0 },
      ],
      itemModifierGroups: [],
    };
  }

  it("does not offer a disabled group, and says why it is missing", async () => {
    const user = userEvent.setup();
    renderSheet({ mode: "edit", item: ITEM, data: attachData() });
    await screen.findByRole("dialog");

    const picker = screen.getByRole("button", { name: "گروه افزودنی برای وصل کردن" });
    await user.click(picker);
    // The enabled group is offered…
    expect(await screen.findByRole("option", { name: /اندازه/ })).toBeTruthy();
    // …the disabled one is not, and no option leaks its name into the list.
    expect(screen.queryByRole("option", { name: /شیر جایگزین/ })).toBeNull();
    // The count and the activation path sit under the field, so the omission
    // is visible instead of looking like the group never existed.
    expect(
      screen.getByText(/۱ گروه غیرفعال در این فهرست نمایش داده نمی‌شود/),
    ).toBeTruthy();
    expect(screen.getByText(/از تب «افزودنی‌ها» فعال کنید/)).toBeTruthy();
  });

  it("names an unsatisfiable group's rule instead of letting the attach be a bare 409", async () => {
    const user = userEvent.setup();
    renderSheet({ mode: "edit", item: ITEM, data: attachData() });
    await screen.findByRole("dialog");

    const picker = screen.getByRole("button", { name: "گروه افزودنی برای وصل کردن" });
    await user.click(picker);
    const option = await screen.findByRole("option", { name: /اندازه/ });
    expect(option.textContent).toContain("۲ از ۲");
    expect(option.textContent).toContain("حداقل انتخاب از تعداد گزینه‌های فعال بیشتر است");
  });
});

describe("ItemSheet — an inline image in the description (GH #1567 A2)", () => {
  const DATA_URI = `data:image/png;base64,${"iVBORw0KGgo".repeat(40)}`;

  it("refuses it in Persian before sending, and recovers with a clean description", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("dialog");

    await fillNameAndCategory(user);
    await user.type(priceField(), "45000");
    const description = screen.getByLabelText("توضیحات");
    // `user.type` treats `{`/`[` specially; paste puts the payload in verbatim.
    await user.click(description);
    await user.paste(`شیر تازه ${DATA_URI}`);
    await user.click(saveButton());

    expect(await screen.findByText(EMBEDDED_MEDIA_DESCRIPTION_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(/embedded_media/)).toBeNull();
    expect(sent).toHaveLength(0);

    await user.clear(description);
    await user.type(description, "شیر تازه و قهوهٔ دم‌شده");
    await user.click(saveButton());
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ description: "شیر تازه و قهوهٔ دم‌شده" });
  });

  it("shows the Persian sentence, not the code, when the API refuses the text", async () => {
    respondWith = { status: 400, body: { error: "embedded_media" } };
    const user = userEvent.setup();
    renderSheet({ mode: "edit", item: ITEM });
    await screen.findByRole("dialog");

    await user.type(screen.getByLabelText("توضیحات"), "متن");
    await user.click(screen.getByRole("button", { name: "ذخیرهٔ تغییرات" }));

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(await screen.findByText(EMBEDDED_MEDIA_DESCRIPTION_MESSAGE)).toBeTruthy();
    expect(screen.queryByText("embedded_media")).toBeNull();
  });
});

describe("menu error helpers (GH #1567 A2)", () => {
  it("reads embedded_media as the approved sentence and leaves other codes to the shared map", () => {
    expect(menuErrorMessage("embedded_media")).toBe(EMBEDDED_MEDIA_DESCRIPTION_MESSAGE);
    expect(menuFormError("embedded_media")).toBe(EMBEDDED_MEDIA_DESCRIPTION_MESSAGE);
    expect(menuFormError("نام آیتم الزامی است.")).toBe("نام آیتم الزامی است.");
    expect(menuFormError(undefined)).toBe("");
    expect(menuErrorMessage("some_unknown_code")).toBe("خطای غیرمنتظره. دوباره تلاش کنید.");
  });
});
