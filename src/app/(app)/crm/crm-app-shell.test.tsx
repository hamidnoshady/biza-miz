// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantLinkProvider } from "@/components/ai/ask-assistant";
import { CrmAppShell } from "./crm-app-shell";

vi.mock("next/navigation", () => ({
  usePathname: vi.fn(),
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(cleanup);

describe("CRM overview shell", () => {
  it.each([false, true])("keeps one page heading and only supplies legacy actions when needed (V18: %s)", (v18Enabled) => {
    vi.mocked(usePathname).mockReturnValue("/crm/overview");
    render(
      <AssistantLinkProvider enabled>
        <CrmAppShell v18Enabled={v18Enabled} permissions={["crm.view", "parties.view"]}>
          <h1>ارتباط با مشتری</h1>
        </CrmAppShell>
      </AssistantLinkProvider>,
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    if (v18Enabled) {
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.queryByRole("link", { name: /دستیار/ })).toBeNull();
    } else {
      const link = screen.getByRole<HTMLAnchorElement>("link", { name: /دستیار/ });
      const params = new URL(link.href).searchParams;
      expect(params.get("app")).toBe("crm");
      expect(params.get("ctx")).toContain("وضعیت مشتریان");
      fireEvent.keyDown(document, { key: "k", metaKey: true });
      expect(document.activeElement).toBe(screen.getByRole("combobox"));
    }
  });
});
