// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CustomerPicker } from "./customer-picker";

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ customers: [] }),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CustomerPicker popover stacking", () => {
  it("renders the portaled popover content with z-[200] so it stacks above z-160 SpecialDrawer offcanvas drawers", async () => {
    render(<CustomerPicker customer={null} onChange={vi.fn()} idPrefix="test-picker" />);
    const trigger = screen.getByRole("button");
    fireEvent.click(trigger);

    const searchInput = await screen.findByPlaceholderText(/جستجوی مشتری|نام یا شماره/i);
    const popoverContent = searchInput.closest("[data-radix-popper-content-wrapper]")?.firstElementChild ?? searchInput.closest("div[dir='rtl']");
    expect(popoverContent).not.toBeNull();
    expect(popoverContent?.className).toContain("z-[200]");
    expect(popoverContent?.className).not.toContain("z-50");
  });
});
