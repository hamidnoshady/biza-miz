// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TabBar } from "./tab-bar";

afterEach(cleanup);

/**
 * The V19 tab badge is a *count*, not part of the tab's name. It was rendered
 * inline, which made the accessible name «دسته‌ها ۳» and timed out the media
 * e2e run that waits for `getByRole("tab", { name: "دسته‌ها" })`.
 * These assertions keep the count visible on screen and available as the tab's
 * description, while the name stays exactly the label.
 */
describe("TabBar count badge", () => {
  const tabs = [
    { key: "items", label: "آیتم‌های منو", count: 12 },
    { key: "categories", label: "دسته‌ها", count: 3 },
  ] as const;

  function renderBar() {
    return render(
      <TabBar
        idPrefix="menu"
        label="بخش‌های منو"
        tabs={tabs}
        active="items"
        onChange={() => undefined}
      />,
    );
  }

  it("keeps the count out of the accessible name", () => {
    renderBar();
    // The exact-name contract the e2e suite (and screen-reader users) rely on.
    expect(screen.getByRole("tab", { name: "دسته‌ها" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "آیتم‌های منو" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: /دسته‌ها ۳/ })).toBeNull();
  });

  it("still shows the real count visually and as the tab description", () => {
    renderBar();
    const tab = screen.getByRole("tab", { name: "دسته‌ها" });
    expect(tab.textContent).toContain("۳");
    const describedBy = tab.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain("۳ مورد");
  });

  it("does not describe a tab that has no count", () => {
    render(
      <TabBar
        idPrefix="plain"
        label="بخش‌ها"
        tabs={[{ key: "a", label: "الف" }] as const}
        active="a"
        onChange={() => undefined}
      />,
    );
    const tab = screen.getByRole("tab", { name: "الف" });
    expect(tab.getAttribute("aria-describedby")).toBeNull();
  });
});
