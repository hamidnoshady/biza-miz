// @vitest-environment jsdom

/**
 * The calendar popover renders `role="dialog"`, which promises the ARIA
 * date-picker-dialog contract: opening it moves focus onto a day, Tab stays
 * inside it while it's open, and closing it returns focus to the field that
 * opened it. None of that used to happen — the panel just appeared wherever
 * the DOM put it, with no attention paid to focus at all. These tests pin
 * the fix down.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { JalaliDatePicker } from "./jalali-date-picker";
import { todayJalali } from "@/lib/jalali";
import { toPersianDigits } from "@/lib/digits";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function openPicker(): { trigger: HTMLButtonElement } {
  const trigger = screen.getByRole("button", { name: "انتخاب تاریخ" }) as HTMLButtonElement;
  fireEvent.click(trigger);
  return { trigger };
}

describe("JalaliDatePicker — opt-in phone layout", () => {
  it("keeps compact callers compact even on a phone", () => {
    vi.stubGlobal("innerWidth", 320);
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" />);
    openPicker();
    const panel = screen.getByRole("dialog");
    expect(panel.style.width).toBe("288px");
    expect(panel.querySelector('[role="grid"] button')?.classList.contains("h-8")).toBe(true);
    expect(screen.getByRole("button", { name: "ماه قبل" }).style.minWidth).toBe("");
  });

  it("restores the compact desktop layout and root scrollbar on resize or dismissal", () => {
    vi.stubGlobal("innerWidth", 320);
    const root = document.documentElement;
    const previous = root.style.scrollbarWidth;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(15, 0, 305, 560));
    const onChange = vi.fn();
    render(<JalaliDatePicker value="2024-03-20" onChange={onChange} ariaLabel="انتخاب تاریخ" phoneTouch />);
    const { trigger } = openPicker();
    expect(root.style.scrollbarWidth).toBe("none");
    const next = screen.getByRole("button", { name: "ماه بعد" });
    expect(next.style.minWidth).toBe("44px");
    vi.stubGlobal("innerWidth", 1280);
    fireEvent.resize(window);
    expect(root.style.scrollbarWidth).toBe(previous);
    expect(screen.getByRole("dialog").style.width).toBe("288px");
    expect(next.style.minWidth).toBe("");
    vi.stubGlobal("innerWidth", 320);
    fireEvent.resize(window);
    expect(root.style.scrollbarWidth).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "پاک کردن" }));
    expect(onChange).toHaveBeenCalledWith("");
    expect(document.activeElement).toBe(trigger);
    expect(root.style.scrollbarWidth).toBe(previous);
  });
});

describe("JalaliDatePicker — dialog focus behaviour", () => {
  it("moves focus onto today's cell when it opens with no value selected", () => {
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" />);
    openPicker();

    const dialog = screen.getByRole("dialog", { name: "انتخاب تاریخ شمسی" });
    expect(dialog).not.toBe(null);
    expect(document.activeElement?.getAttribute("aria-current")).toBe("date");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("returns focus to the trigger when Escape closes the calendar", () => {
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" />);
    const { trigger } = openPicker();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBe(null);
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to the trigger after picking a day", () => {
    const onChange = vi.fn();
    render(<JalaliDatePicker value="" onChange={onChange} ariaLabel="انتخاب تاریخ" />);
    const { trigger } = openPicker();

    const today = todayJalali();
    const dayLabel = toPersianDigits(String(today.jd));
    const dayButton = screen.getByRole("button", { name: new RegExp(`^${dayLabel} `) });
    fireEvent.click(dayButton);

    expect(onChange).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBe(null);
    expect(document.activeElement).toBe(trigger);
  });

  it("traps Tab inside the panel: forward from the last control wraps to the first", () => {
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" clearable={false} />);
    openPicker();

    const dialog = screen.getByRole("dialog");
    const focusable = dialog.querySelectorAll("button:not([disabled])");
    const first = focusable[0] as HTMLElement;
    const last = focusable[focusable.length - 1] as HTMLElement;

    last.focus();
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it("does not strand focus at <body> when the top clear button unmounts itself", () => {
    const onChange = vi.fn();
    render(<JalaliDatePicker value="1403-01-01" onChange={onChange} ariaLabel="انتخاب تاریخ" />);

    const trigger = screen.getByRole("button", { name: "انتخاب تاریخ" });
    const clear = screen.getByRole("button", { name: "پاک کردن تاریخ" });
    clear.focus();
    fireEvent.click(clear);

    expect(onChange).toHaveBeenCalledWith("");
    expect(document.activeElement).toBe(trigger);
  });
});

describe("JalaliDatePicker — appointment touch sizing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([true, false])("sizes only touch month and footer actions inline (touchSize=%s)", (touchSize) => {
    render(<JalaliDatePicker value="2024-03-20" onChange={() => {}} ariaLabel="انتخاب تاریخ" touchSize={touchSize} />);
    openPicker();
    // The unlayered V18 reset wins over utility padding; test the actual button styles.
    for (const name of ["ماه قبل", "ماه بعد", "امروز", "پاک کردن"]) {
      const button = screen.getByRole("button", { name });
      expect(button.style.minWidth).toBe(touchSize ? "44px" : "");
      expect(button.style.minHeight).toBe(touchSize ? "44px" : "");
    }
  });

  it("keeps the default non-portaled calendar and compact cells", () => {
    const { container } = render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" />);
    openPicker();

    const dialog = screen.getByRole("dialog");
    expect(container.contains(dialog)).toBe(true);
    expect(dialog.style.width).toBe("288px");
    expect(dialog.style.zIndex).toBe("");
    expect(dialog.style.padding).toBe("");
    const day = screen.getByRole("grid").querySelector("button");
    expect(day?.classList.contains("h-8")).toBe(true);
  });

  it.each([[320, 314, 3], [390, 352, 30]])(
    "clamps the portaled calendar inside a %ipx viewport without shrinking the day cells",
    (viewportWidth, panelWidth, left) => {
      vi.stubGlobal("innerWidth", viewportWidth);
      vi.stubGlobal("innerHeight", 340);
      const onChange = vi.fn();
      render(<JalaliDatePicker value="2024-03-20" onChange={onChange} ariaLabel="انتخاب تاریخ" touchSize />);
      const trigger = screen.getByRole("button", { name: "انتخاب تاریخ" });
      vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(viewportWidth - 44, 240, 44, 44));
      fireEvent.click(trigger);

      const dialog = screen.getByRole("dialog");
      expect(dialog.parentElement).toBe(document.body);
      expect(dialog.dir).toBe("rtl");
      expect(dialog.style.width).toBe(`${panelWidth}px`);
      expect(dialog.style.left).toBe(`${left}px`);
      expect(dialog.style.top).toBe("8px");
      expect(dialog.style.maxHeight).toBe("324px");
      // Inline values must outrank the unlayered V18 popover defaults. Utility
      // classes alone leave the calendar behind the drawer and narrow its grid.
      expect(dialog.style.zIndex).toBe("200");
      expect(dialog.style.padding).toBe("8px 2px");
      expect(dialog.classList.contains("overflow-auto")).toBe(true);

      const grid = screen.getByRole("grid");
      expect(grid.classList.contains("grid-cols-7")).toBe(true);
      expect(grid.classList.contains("min-w-[308px]")).toBe(true);
      const day = screen.getByRole("button", { name: "۲ فروردین ۱۴۰۳" });
      expect(day.classList.contains("h-[44px]")).toBe(true);
      fireEvent.mouseDown(day);
      expect(screen.getByRole("dialog")).toBe(dialog);
      fireEvent.click(day);
      expect(onChange).toHaveBeenCalledWith("2024-03-21");
      expect(document.activeElement).toBe(trigger);
    },
  );

  it.each(["close", "unmount", "resize"])("reclaims the 320px drawer gutter and restores it on %s", (exit) => {
    const root = document.documentElement;
    vi.stubGlobal("innerWidth", 320);
    vi.spyOn(root, "clientWidth", "get").mockImplementation(() => window.innerWidth);
    const before = root.style.cssText;
    root.style.setProperty("scrollbar-width", "thin");
    // A locked drawer reports the full viewport, but the right gutter still
    // swallows pointer events until the root scrollbar is actually removed.
    vi.spyOn(root, "getBoundingClientRect").mockImplementation(() =>
      new DOMRect(0, 0, window.innerWidth - (root.style.getPropertyValue("scrollbar-width") === "none" ? 0 : 15), 715));
    try {
      const { unmount } = render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" touchSize />);
      const { trigger } = openPicker();
      const dialog = screen.getByRole("dialog");
      expect(root.style.getPropertyValue("scrollbar-width")).toBe("none");
      expect(dialog.style.width).toBe("314px");
      expect(dialog.style.left).toBe("3px");
      expect(parseFloat(dialog.style.left) + parseFloat(dialog.style.width)).toBeLessThanOrEqual(root.getBoundingClientRect().right);
      if (exit === "close") {
        fireEvent.keyDown(document, { key: "Escape" });
        expect(document.activeElement).toBe(trigger);
      } else if (exit === "unmount") {
        unmount();
      } else {
        vi.stubGlobal("innerWidth", 390);
        fireEvent(window, new Event("resize"));
        expect(dialog.style.width).toBe("352px");
      }
      expect(root.style.getPropertyValue("scrollbar-width")).toBe("thin");
    } finally {
      root.style.cssText = before;
    }
  });

  it.each([[0, 15], [15, 30]])("respects the usable root edges with a gutter and left offset %ipx", (start, left) => {
    vi.stubGlobal("innerWidth", 390);
    const root = document.documentElement;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(start, 0, 375, 715));
    const before = root.style.getPropertyValue("scrollbar-width");
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" touchSize />);
    const trigger = screen.getByRole("button", { name: "انتخاب تاریخ" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(346, 100, 44, 44));
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.width).toBe("352px");
    expect(dialog.style.left).toBe(`${left}px`);
    expect(root.style.getPropertyValue("scrollbar-width")).toBe(before);
  });

  it("does not add the RTL scrollbar twice when fixed panels already start after the gutter", () => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), { offsetLeft: 0, offsetTop: 0, width: 375, height: 715 }));
    const root = document.documentElement;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(15, 0, 375, 715));
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) {
      return 15 + (parseFloat(this.style.left) || 0);
    });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(344);
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" touchSize />);
    const trigger = screen.getByRole("button", { name: "انتخاب تاریخ" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(346, 100, 44, 44));
    fireEvent.click(trigger);
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.left).toBe("8px");
    expect(dialog.offsetLeft + parseFloat(dialog.style.width)).toBeLessThanOrEqual(375);
    fireEvent(window, new Event("resize"));
    expect(dialog.style.left).toBe("8px");
  });

  it("uses the visible viewport and updates when it resizes", () => {
    vi.stubGlobal("innerWidth", 390);
    const visual = Object.assign(new EventTarget(), { offsetLeft: 20, offsetTop: 60, width: 320, height: 260 });
    vi.stubGlobal("visualViewport", visual);
    render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" touchSize />);
    openPicker();

    const dialog = screen.getByRole("dialog");
    expect(dialog.style.left).toBe("23px");
    expect(dialog.style.top).toBe("68px");
    expect(dialog.style.maxHeight).toBe("244px");
    visual.height = 200;
    act(() => { visual.dispatchEvent(new Event("resize")); });
    expect(dialog.style.maxHeight).toBe("184px");
  });

  it("handles Escape before the underlying drawer's document listener", () => {
    const closeDrawer = vi.fn();
    document.addEventListener("keydown", closeDrawer);
    try {
      render(<JalaliDatePicker value="" onChange={() => {}} ariaLabel="انتخاب تاریخ" touchSize />);
      const { trigger } = openPicker();

      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      expect(closeDrawer).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBe(null);
      expect(document.activeElement).toBe(trigger);
    } finally {
      document.removeEventListener("keydown", closeDrawer);
    }
  });
});
