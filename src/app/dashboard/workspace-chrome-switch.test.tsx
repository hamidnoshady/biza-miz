// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceChromeSwitch } from "./workspace-chrome-switch";

const hoisted = vi.hoisted(() => ({ pathname: "/accounting/overview" }));
vi.mock("next/navigation", () => ({ usePathname: () => hoisted.pathname }));

afterEach(() => cleanup());
beforeEach(() => {
  hoisted.pathname = "/accounting/overview";
});

describe("WorkspaceChromeSwitch", () => {
  it("shows the standard chrome on an ordinary workspace route", () => {
    render(
      <WorkspaceChromeSwitch
        initialInventory
        inventory={<div>V20 inventory chrome</div>}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V18 standard chrome")).toBeTruthy();
    expect(screen.queryByText("V20 inventory chrome")).toBeNull();
  });

  it("shows the inventory chrome on /accounting/inventory", () => {
    hoisted.pathname = "/accounting/inventory";
    render(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V20 inventory chrome")).toBeTruthy();
    expect(screen.queryByText("V18 standard chrome")).toBeNull();
  });

  it("follows a client-side navigation between the two", () => {
    hoisted.pathname = "/accounting/inventory";
    const { rerender } = render(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V20 inventory chrome")).toBeTruthy();
    hoisted.pathname = "/accounting/overview";
    rerender(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V18 standard chrome")).toBeTruthy();
  });

  it("shows the products studio chrome only when enabled on /accounting/products/new", () => {
    hoisted.pathname = "/accounting/products/new";
    const { rerender } = render(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        initialProductsStudio
        productsStudio={<div>V20 products chrome</div>}
        productsStudioEnabled
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V20 products chrome")).toBeTruthy();
    hoisted.pathname = "/accounting/products";
    rerender(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        initialProductsStudio
        productsStudio={<div>V20 products chrome</div>}
        productsStudioEnabled
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V18 standard chrome")).toBeTruthy();
  });

  it("keeps the standard chrome for a specialist trade even on the add-product route", () => {
    hoisted.pathname = "/accounting/products/new";
    render(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        productsStudio={<div>V20 products chrome</div>}
        productsStudioEnabled={false}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V18 standard chrome")).toBeTruthy();
    expect(screen.queryByText("V20 products chrome")).toBeNull();
  });
});
