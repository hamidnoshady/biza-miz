// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapabilityContext } from "../../_lib/capability-context";
import PlatformAiPromptsPage from "./page";

vi.mock("../ai-console-nav", () => ({ AiConsoleNav: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const activeKeys = ["base", "mode:auto", "mode:instant", "mode:thinking"];
const legacyKey = "mode:deep_research";
const agentKey = "agent:custom-reviewer";
const date = "2026-01-02T00:00:00Z";

interface FixtureVersion {
  id: string;
  scopeKey: string;
  version: number;
  state: "draft" | "published" | "retired";
  text: string;
  notes: string;
  createdBy: string;
  createdAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
}

const draft: Omit<FixtureVersion, "scopeKey"> = {
  id: "fixture-draft", version: 2, state: "draft", text: "Synthetic draft", notes: "",
  createdBy: "fixture@example.test", createdAt: date, publishedBy: null, publishedAt: null,
};

const baseDraft: FixtureVersion = {
  ...draft, id: "base-draft", scopeKey: "base", version: 2, text: "متن پیش‌نویس پایه",
};

async function openPicker({
  legacyRegistered = false,
  versions: versionOverride,
  baselineError = false,
  draftPreviewError = false,
}: {
  legacyRegistered?: boolean;
  versions?: FixtureVersion[];
  baselineError?: boolean;
  draftPreviewError?: boolean;
} = {}) {
  const scopes = (legacyRegistered ? [...activeKeys, legacyKey] : activeKeys)
    .map((key) => ({ key, label: key, hint: "" }));
  const versions: FixtureVersion[] = versionOverride ?? [
    { ...draft, id: "legacy-draft", scopeKey: legacyKey },
    {
      ...draft, id: "legacy-history", scopeKey: legacyKey, version: 1, state: "retired",
      publishedAt: date, publishedBy: "fixture@example.test",
    },
    { ...draft, id: "custom-agent-draft", scopeKey: agentKey },
  ];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") !== "GET") return Response.json({ error: "unexpected_write" }, { status: 400 });
    if (url.includes("previewScope=")) {
      const parsed = new URL(url, "https://app.test");
      const previewScope = parsed.searchParams.get("previewScope") ?? "";
      const previewDraft = parsed.searchParams.get("previewDraft");
      if (previewDraft) {
        if (draftPreviewError) return Response.json({ error: "invalid_draft_preview" }, { status: 409 });
        return Response.json({
          systemPrompt: `DRAFT_PREVIEW:${previewDraft}`,
          layers: { base: { scopeKey: "base", version: 2 }, mode: { scopeKey: "mode:auto", version: 4 } },
          previewLayer: { scopeKey: previewScope, text: "متن پیش‌نویس پایه", source: "draft" },
        });
      }
      if (baselineError) return Response.json({ error: "network_error" }, { status: 500 });
      const live = versions.find((entry) => entry.scopeKey === previewScope && entry.state === "published");
      return Response.json({
        systemPrompt: `LIVE:${previewScope}`,
        layers: { base: { scopeKey: "base", version: live ? live.version : null } },
        previewLayer: {
          scopeKey: previewScope,
          text: live ? live.text : `BUILTIN:${previewScope}`,
          source: live ? "published" : "built_in",
        },
      });
    }
    return Response.json({ scopes, versions });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<CapabilityContext.Provider value={["ai.read", "ai.config.manage"]}>
    <PlatformAiPromptsPage />
  </CapabilityContext.Provider>);
  const picker = await waitFor(() => {
    const element = screen.getByLabelText<HTMLSelectElement>("حوزهٔ پرامپت");
    expect(element.disabled).toBe(false);
    expect(element.value).toBe("base");
    return element;
  });
  return { picker, fetchMock };
}

const optionValues = (picker: HTMLSelectElement) =>
  within(picker).getAllByRole<HTMLOptionElement>("option").map(({ value }) => value).filter(Boolean);

const expectNoWrites = (fetchMock: ReturnType<typeof vi.fn>) => {
  expect(fetchMock.mock.calls.every(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === "GET")).toBe(true);
};

describe("#1365 active prompt scope eligibility", () => {
  it("keeps existing active modes and a custom agent from version history editable", async () => {
    const { picker, fetchMock } = await openPicker();
    expect(optionValues(picker)).toEqual(expect.arrayContaining([...activeKeys, agentKey]));
    fireEvent.change(picker, { target: { value: agentKey } });
    expect(picker.value).toBe(agentKey);
    expect(screen.getByRole("button", { name: "ویرایش" })).toBeTruthy();
    expectNoWrites(fetchMock);
  });

  it.each([false, true])("excludes historical retired scope from active choices (registered=%s)", async (legacyRegistered) => {
    const { picker } = await openPicker({ legacyRegistered });
    expect(optionValues(picker)).not.toContain(legacyKey);
  });
});

describe("#1365 comparison baseline and saved-draft preview", () => {
  it("compares a first draft with the resolver-backed built-in baseline, not an empty string", async () => {
    const { fetchMock } = await openPicker({ versions: [baseDraft] });
    fireEvent.click(screen.getByRole("button", { name: "متن و اختلاف نسخه" }));
    await waitFor(() => expect(screen.getByText("BUILTIN:base")).toBeTruthy());
    expect(screen.getByText("پیش‌فرض داخلی (مرجع)")).toBeTruthy();
    expect(screen.getByText("پیش‌نویس · منتشر نشده")).toBeTruthy();
    expect(screen.getAllByText("متن پیش‌نویس پایه").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "بستن جزئیات" }));
    fireEvent.click(screen.getByRole("button", { name: "انتشار" }));
    await waitFor(() => expect(screen.getByText("تأیید انتشار")).toBeTruthy());
    expect(screen.getByText("BUILTIN:base")).toBeTruthy();
    expect((screen.getByRole("button", { name: "تأیید تغییر نسخه" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "لغو" }));
    expect(screen.queryByText("تأیید انتشار")).toBeNull();
    expectNoWrites(fetchMock);
  });

  it("uses the published live text as the baseline when an override exists", async () => {
    const live: FixtureVersion = {
      ...draft, id: "live-base", scopeKey: "base", version: 1, state: "published",
      text: "متن زندهٔ پایه", publishedBy: "publisher@example.test", publishedAt: date,
    };
    await openPicker({ versions: [live, baseDraft] });
    fireEvent.click(screen.getAllByRole("button", { name: "متن و اختلاف نسخه" })[1]);
    await waitFor(() => expect(screen.getByText("نسخهٔ در حال اجرا")).toBeTruthy());
    expect(screen.getAllByText("متن زندهٔ پایه").length).toBeGreaterThan(0);
    expect(screen.getAllByText("متن پیش‌نویس پایه").length).toBeGreaterThan(0);
  });

  it("shows prior rollback target publisher and time when known", async () => {
    const live: FixtureVersion = {
      ...draft, id: "live-base", scopeKey: "base", version: 2, state: "published",
      text: "متن زندهٔ پایه", publishedBy: "publisher@example.test", publishedAt: date,
    };
    const retired: FixtureVersion = {
      ...draft, id: "old-base", scopeKey: "base", version: 1, state: "retired",
      text: "متن نسخهٔ قدیمی", publishedBy: "old-publisher@example.test", publishedAt: "2026-12-20T10:00:00Z",
    };
    await openPicker({ versions: [live, retired] });
    fireEvent.click(screen.getByRole("button", { name: "بازگردانی" }));
    await waitFor(() => expect(screen.getByText("تأیید بازگردانی")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("نسخهٔ در حال اجرا")).toBeTruthy());
    expect(screen.getAllByText("متن زندهٔ پایه").length).toBeGreaterThan(0);
    expect(screen.getByText("old-publisher@example.test")).toBeTruthy();
    expect(screen.getByText(/آخرین انتشار نسخهٔ مقصد/)).toBeTruthy();
  });

  it("previews a saved draft composition in memory without writing or calling the model", async () => {
    const { fetchMock } = await openPicker({ versions: [baseDraft] });
    fireEvent.click(screen.getByRole("button", { name: "پیش‌نمایش پیش‌نویس" }));
    await waitFor(() => expect(screen.getByText("DRAFT_PREVIEW:base-draft")).toBeTruthy());
    expect(screen.getByText(/این پیش‌نمایش منتشر نمی‌شود/)).toBeTruthy();
    expect(screen.getByText("پیش‌نویس · منتشر نشده")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("previewDraft=base-draft"),
      expect.anything(),
    );
    expectNoWrites(fetchMock);
    expect(screen.queryByText("LIVE:base")).toBeNull();
  });

  it("shows a Persian retryable error when the saved-draft preview fails", async () => {
    const { fetchMock } = await openPicker({ versions: [baseDraft], draftPreviewError: true });
    fireEvent.click(screen.getByRole("button", { name: "پیش‌نمایش پیش‌نویس" }));
    await waitFor(() => expect(screen.getByText(/پیش‌نویس انتخاب‌شده معتبر نیست/)).toBeTruthy());
    const before = fetchMock.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "تلاش دوباره" }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
    expectNoWrites(fetchMock);
  });

  it("does not present an all-additions diff when the baseline cannot be loaded", async () => {
    await openPicker({ versions: [baseDraft], baselineError: true });
    fireEvent.click(screen.getByRole("button", { name: "متن و اختلاف نسخه" }));
    await waitFor(() => expect(screen.getByText(/مبنای مقایسه بارگیری نشد/)).toBeTruthy());
    expect(screen.queryByText("پیش‌فرض داخلی (مرجع)")).toBeNull();
    expect(screen.queryByText("متن نسخهٔ انتخابی")).toBeNull();
    expect(screen.getByRole("button", { name: "تلاش دوباره" })).toBeTruthy();
  });
});
