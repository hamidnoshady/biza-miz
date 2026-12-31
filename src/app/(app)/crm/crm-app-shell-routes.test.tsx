// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePathname } from "next/navigation";
import { CrmAppShell } from "./crm-app-shell";

vi.mock("next/navigation", () => ({ usePathname: vi.fn() }));
vi.mock("@/app/dashboard/knowledge-help", () => ({ KnowledgeHelpButton: () => null }));
vi.mock("@/components/ai/ask-assistant", () => ({ AskAssistant: () => null }));
vi.mock("./crm-command-field", () => ({ CrmCommandField: () => <input aria-label="فرمان ارتباط با مشتری"/> }));

afterEach(cleanup);

it.each([
  ["/crm/appointments", true, false],
  ["/crm/appointments", false, true],
  ["/crm/settings", true, true],
] as const)("renders route %s with V18=%s and legacy chrome=%s", (pathname, v18Enabled, legacy) => {
  vi.mocked(usePathname).mockReturnValue(pathname);
  render(<CrmAppShell v18Enabled={v18Enabled}><p>محتوای صفحه</p></CrmAppShell>);
  expect(screen.getByText("محتوای صفحه")).toBeTruthy();
  expect(!!screen.queryByRole("heading", { level: 1 })).toBe(legacy);
  expect(!!screen.queryByRole("textbox", { name: "فرمان ارتباط با مشتری" })).toBe(legacy);
});
