// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AiWidgetTemplate } from "@/lib/ai-widget-admin";
import { CapabilityContext } from "../../_lib/capability-context";
import PlatformAiWidgetsPage from "./page";

vi.mock("../ai-console-nav", () => ({ AiConsoleNav: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps simulated eligibility local to one preview without any requests after the catalogue GET", async () => {
  const template: AiWidgetTemplate = {
    id: "60ef3504-26d7-47a2-9439-1bfb42f8b808", name: "ویجت نمونهٔ ارتباط با مشتری",
    description: "نمونهٔ آزمایشی", prompt: "پرسش ساختگی", industry: "all", sourceApp: "crm",
    outputFormat: "summary", requiredPermissions: [], defaultWidth: 1, defaultHeight: 1,
    enabled: false, version: 1, createdBy: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  };
  const requests = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ templates: [template] }));
  vi.stubGlobal("fetch", requests);
  render(<CapabilityContext.Provider value={["ai.read"]}>
    <PlatformAiWidgetsPage />
  </CapabilityContext.Provider>);

  const open = "پیش‌نمایش و شرایط نمایش";
  const inactive = "این قالب غیرفعال است و در فهرست پیشنهادها نمایش داده نمی‌شود.";
  const eligible = "این مخاطب در سناریوی بالا واجد شرایط است.";
  const disabledApp = "برنامهٔ «ارتباط با مشتری» در این سناریو غیرفعال است.";
  const assumeActive = () => screen.getByRole<HTMLInputElement>("checkbox", { name: /قالب را فعال فرض کن/ });
  const crm = () => screen.getByRole<HTMLInputElement>("checkbox", { name: /برنامهٔ «ارتباط با مشتری» فعال است/ });

  fireEvent.click(await screen.findByRole("button", { name: open }));
  expect(requests).toHaveBeenCalledTimes(1);
  const [url, init] = requests.mock.calls[0];
  expect(url).toBe("/api/platform/ai/widgets");
  expect(init?.method ?? "GET").toBe("GET");
  expect(init?.body).toBeUndefined();
  expect(screen.getByText(inactive)).toBeTruthy();
  fireEvent.click(assumeActive());
  expect(screen.queryByText(inactive)).toBeNull();
  expect(screen.getByText(eligible)).toBeTruthy();
  fireEvent.click(crm());
  expect(screen.queryByText(eligible)).toBeNull();
  expect(screen.getByText(disabledApp)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "بستن پیش‌نمایش" }));
  expect(screen.queryByText(disabledApp)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: open }));
  expect(assumeActive().checked).toBe(false);
  expect(crm().checked).toBe(true);
  expect(screen.getByText(inactive)).toBeTruthy();
  expect(screen.queryByText(disabledApp)).toBeNull();
  expect(requests).toHaveBeenCalledTimes(1);
});
