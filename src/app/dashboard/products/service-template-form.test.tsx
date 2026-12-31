// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ServiceTemplateForm } from "./service-template-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("reveals the full amount field above the sticky actions and keyboard and restores the scroll owner", () => {
  let resize = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
  const viewport = Object.assign(new EventTarget(), { offsetTop: 0, height: 640 });
  vi.stubGlobal("visualViewport", viewport);
  const { rerender } = render(
    <main id="products-page-scroll" style={{ scrollPaddingBottom: "4px" }}>
      <ServiceTemplateForm canEdit locationId="demo" locationName="test" />
    </main>,
  );
  const owner = screen.getByRole("main");
  const footer = screen.getByRole("button", { name: "ذخیرهٔ الگو" }).closest(".sticky")!;
  const amount = screen.getByLabelText(/مبلغ پیشنهادی/);
  const field = screen.getByText(/صفر یعنی رایگان/).closest(".v18-field")!;
  let barTop = 555;
  owner.getBoundingClientRect = () => new DOMRect(0, 60, 360, 580);
  footer.getBoundingClientRect = () => new DOMRect(0, barTop, 360, 640 - barTop);
  field.getBoundingClientRect = () => new DOMRect(0, 508 - owner.scrollTop, 320, 96);
  fireEvent.change(screen.getByLabelText("نام الگو"), { target: { value: "آزمایش" } });
  amount.focus();
  fireEvent.change(amount, { target: { value: "0" } });
  expect(owner.style.scrollPaddingBottom).toBe("93px");
  expect(field.getBoundingClientRect().bottom).toBe(547);
  barTop = 485;
  resize();
  expect(field.getBoundingClientRect().bottom).toBe(477);
  viewport.height = 360;
  viewport.dispatchEvent(new Event("resize"));
  expect(field.getBoundingClientRect().bottom).toBe(352);
  rerender(<main id="products-page-scroll" style={{ scrollPaddingBottom: "4px" }} />);
  expect(owner.style.scrollPaddingBottom).toBe("4px");
});
