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

  it("shows the products V20 chrome across /accounting/products/* and restores standard chrome outside", () => {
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
    for (const nextPath of [
      "/accounting/products",
      "/accounting/products/attributes",
      "/accounting/products/prices",
      "/accounting/products/barcode-templates",
      "/accounting/products/reports",
    ]) {
      hoisted.pathname = nextPath;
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
      expect(screen.getByText("V20 products chrome")).toBeTruthy();
    }
    hoisted.pathname = "/accounting/overview";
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

  it("shows the special V20 chrome across all 9 special-business routes and restores standard chrome outside", () => {
    const specialRoutes = [
      "/accounting/jewelry",
      "/accounting/watch",
      "/accounting/automotive",
      "/accounting/cosmetics",
      "/accounting/tailoring",
      "/accounting/size-packs",
      "/accounting/consignment",
      "/accounting/production-orders",
      "/accounting/client-costs",
    ];
    hoisted.pathname = specialRoutes[0];
    const { rerender } = render(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        initialSpecial
        special={<div>V20 special chrome</div>}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    for (const nextPath of specialRoutes) {
      hoisted.pathname = nextPath;
      rerender(
        <WorkspaceChromeSwitch
          initialInventory={false}
          inventory={<div>V20 inventory chrome</div>}
          initialSpecial
          special={<div>V20 special chrome</div>}
          standard={<div>V18 standard chrome</div>}
        />,
      );
      expect(screen.getByText("V20 special chrome")).toBeTruthy();
      expect(screen.queryByText("V18 standard chrome")).toBeNull();
    }
    hoisted.pathname = "/accounting/overview";
    rerender(
      <WorkspaceChromeSwitch
        initialInventory={false}
        inventory={<div>V20 inventory chrome</div>}
        initialSpecial
        special={<div>V20 special chrome</div>}
        standard={<div>V18 standard chrome</div>}
      />,
    );
    expect(screen.getByText("V18 standard chrome")).toBeTruthy();
  });
});
