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

const draft = {
  id: "fixture-draft", version: 2, state: "draft", text: "Synthetic draft", notes: "",
  createdBy: "fixture@example.test", createdAt: date, publishedBy: null, publishedAt: null,
};

async function openPicker({ legacyRegistered = false } = {}) {
  const scopes = (legacyRegistered ? [...activeKeys, legacyKey] : activeKeys)
    .map((key) => ({ key, label: key, hint: "" }));
  const versions = [
    { ...draft, id: "legacy-draft", scopeKey: legacyKey },
    {
      ...draft, id: "legacy-history", scopeKey: legacyKey, version: 1, state: "retired",
      publishedAt: date, publishedBy: "fixture@example.test",
    },
    { ...draft, id: "custom-agent-draft", scopeKey: agentKey },
  ];
  const fetchMock = vi.fn(async () => Response.json({ scopes, versions }));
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

describe("#1365 active prompt scope eligibility", () => {
  it("keeps existing active modes and a custom agent from version history editable", async () => {
    const { picker, fetchMock } = await openPicker();
    expect(optionValues(picker)).toEqual(expect.arrayContaining([...activeKeys, agentKey]));
    fireEvent.change(picker, { target: { value: agentKey } });
    expect(picker.value).toBe(agentKey);
    expect(screen.getByRole("button", { name: "ویرایش" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("excludes historical retired scope from active choices (registered=%s)", async (legacyRegistered) => {
    const { picker } = await openPicker({ legacyRegistered });
    expect(optionValues(picker)).not.toContain(legacyKey);
  });
});
