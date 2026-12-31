"use client";

/**
 * Shamsi (Jalali) date picker — a drop-in replacement for the native
 * <input type="date">, which renders a Gregorian calendar. Same contract as
 * that input: `value` is an ISO/Gregorian date string (YYYY-MM-DD) or "" and
 * `onChange` reports the same, so callers keep storing ISO while the user only
 * ever sees a Jalali calendar. Fully RTL: the popover, the month header, the
 * weekday row (شنبه → جمعه) and the day grid all flow right-to-left.
 */
import { CalendarIcon, ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import {
  isoDateToJalali,
  JALALI_MONTHS,
  jalaliMonthLength,
  jalaliToIsoDate,
  jalaliWeekdayColumn,
  todayJalali,
} from "@/lib/jalali";
import { popoverPanelClass } from "./page-chrome";

// The control class, kept here (not imported from ./ui) so this component stays
// theme-agnostic and can be dropped into the super-admin/platform console as
// well as the dashboard without dragging ./ui's API layer along. It is the same
// recipe as the dashboard `inputClass`, written from the theme tokens
// (`border-input`, `bg-transparent`, `ring-ring`) so it flips with dark mode on
// its own. The platform passes its own dark-theme `inputClass` via `className`
// instead; a caller can always override with `className`.
const DEFAULT_INPUT_CLASS =
  "h-10 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-1 text-sm transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

// شنبه … جمعه — the Persian week, starting Saturday.
const WEEKDAY_SHORT = ["ش", "ی", "د", "س", "چ", "پ", "ج"] as const;

function pad2(n: number): string {
  return toPersianDigits(String(n).padStart(2, "0"));
}

export function JalaliDatePicker({
  value,
  onChange,
  id,
  ariaLabel,
  className,
  placeholder = "انتخاب تاریخ",
  clearable = true,
  phoneTouch = false,
  disabled = false,
  popoverClass,
  labelledBy,
  timeZone = "Asia/Tehran",
}: {
  value: string;
  onChange: (iso: string) => void;
  /** Connect a visible FieldLabel to the calendar trigger. */
  id?: string;
  /** Accessible name when a visible label is not available. */
  ariaLabel?: string;
  className?: string;
  placeholder?: string;
  clearable?: boolean;
  /** Opt into a touch-sized calendar on phones; keep compact desktop placement. */
  phoneTouch?: boolean;
  disabled?: boolean;
  /** Override the popover's background/text token classes (e.g. the dark
   *  super-admin console, where the shadcn `--popover` tokens are light). */
  popoverClass?: string;
  /** Branch-local wall-clock zone used to determine the current Jalali day. */
  timeZone?: string;
  /**
   * id of an existing visible label, when the form renders its own `<label>`
   * element rather than passing text through `ariaLabel`. `id` above wires the
   * label to the trigger from the label's side; this is the same association
   * written from the trigger's, for callers whose label is not a FieldLabel.
   */
  labelledBy?: string;
}) {
  const selected = isoDateToJalali(value);
  const selectedYear = selected?.jy;
  const selectedMonth = selected?.jm;
  const [open, setOpen] = useState(false);
  const today = todayJalali(timeZone);
  // The month the calendar is currently showing (independent of the selection).
  const [view, setView] = useState({
    jy: selected?.jy ?? today.jy,
    jm: selected?.jm ?? today.jm,
  });
  const rootRef = useRef<HTMLDivElement>(null);
  // `role="dialog"` promises the ARIA Authoring Practices' date-picker-dialog
  // contract: opening it moves focus in (onto the current day, per the
  // pattern's own example), Tab is trapped inside while it is open, and
  // closing it (Escape, «امروز», «پاک کردن», or picking a day) returns focus
  // to the field that opened it. Before this, the panel only ever gained
  // focus if a person kept tabbing forward into it by chance, and a screen
  // reader had no way to know a dialog had appeared at all.
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const gridId = useId();
  /**
   * The popover floats in the viewport, not in the document flow. A fixed
   * 256px panel anchored under a trigger near the right edge used to run off
   * the screen on a 375px phone, and a trigger near the bottom of a table
   * opened a panel below the fold. Both are calculated here once on open.
   */
  const [placement, setPlacement] = useState<{ top: number; left: number; width: number } | "phone" | null>(null);
  const phone = placement === "phone";
  // The unlayered V18 button reset overrides utility padding.
  const touchTarget = phone ? {
    minWidth: 44, minHeight: 44, display: "flex", alignItems: "center", justifyContent: "center",
  } : undefined;

  useLayoutEffect(() => {
    if (!open) {
      setPlacement(null);
      return;
    }
    const trigger = triggerRef.current;
    if (!trigger) return;
    const width = Math.min(288, Math.max(240, window.innerWidth - 16));
    const height = 344;
    const gap = 6;
    const margin = 8;
    const root = document.documentElement;
    let restoreGutter: (() => void) | undefined;
    const update = () => {
      if (restoreGutter && window.innerWidth >= 340) {
        restoreGutter();
        restoreGutter = undefined;
      }
      if (phoneTouch && window.innerWidth <= 769) {
        // Seven 44px columns plus padding and borders need 314px. A classic
        // scrollbar can reserve 15px even when the drawer locks body scroll.
        const rootWidth = root.getBoundingClientRect().width || root.clientWidth || window.innerWidth;
        if (!restoreGutter && window.innerWidth >= 314 && rootWidth < 314) {
          const previous = root.style.scrollbarWidth;
          root.style.scrollbarWidth = "none";
          restoreGutter = () => { root.style.scrollbarWidth = previous; };
        }
        setPlacement("phone");
        return;
      }
      const rect = trigger.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const openUp = below < height + margin && rect.top > below;
      const top = openUp
        ? Math.max(margin, rect.top - height - gap)
        : Math.min(window.innerHeight - height - margin, rect.bottom + gap);
      // RTL: the panel's right edge follows the trigger, then clamps into the
      // viewport so neither edge can clip.
      const preferredLeft = rect.right - width;
      const left = Math.max(margin, Math.min(preferredLeft, window.innerWidth - width - margin));
      setPlacement({ top, left, width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      restoreGutter?.();
    };
  }, [open, phoneTouch]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const preferred = panel.querySelector<HTMLButtonElement>(
      '[aria-pressed="true"], [aria-current="date"]',
    );
    (preferred ?? panel.querySelector<HTMLButtonElement>("button"))?.focus();
  }, [open]);

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  function focusableInPanel(): HTMLButtonElement[] {
    return Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("button:not([disabled])") ?? []);
  }

  function trapTab(event: React.KeyboardEvent) {
    if (event.key !== "Tab") return;
    const focusable = focusableInPanel();
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // When the value or branch timezone changes from outside, follow it into view.
  useEffect(() => {
    if (selectedYear !== undefined && selectedMonth !== undefined) {
      setView({ jy: selectedYear, jm: selectedMonth });
    } else {
      setView({ jy: today.jy, jm: today.jm });
    }
  }, [value, timeZone, today.jy, today.jm, selectedYear, selectedMonth]);

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      // Something above us (a Radix layer) already handled this Escape.
      if (e.defaultPrevented) return;
      // The popover is the topmost layer: consume the key so the press closes
      // the calendar alone — not the calendar *and* whatever hand-rolled panel
      // it floats above (useOverlayEscape listens on window, after this
      // document-level handler). One press of Escape, one layer.
      e.preventDefault();
      e.stopPropagation();
      close();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);

  function shiftMonth(delta: number) {
    setView((v) => {
      const total = (v.jy * 12 + (v.jm - 1)) + delta;
      return { jy: Math.floor(total / 12), jm: (total % 12) + 1 };
    });
  }

  function pick(jd: number) {
    onChange(jalaliToIsoDate(view.jy, view.jm, jd));
    close();
  }

  function goToday() {
    setView({ jy: today.jy, jm: today.jm });
    onChange(jalaliToIsoDate(today.jy, today.jm, today.jd));
    close();
  }

  const monthLen = jalaliMonthLength(view.jy, view.jm);
  const leadingBlanks = jalaliWeekdayColumn(view.jy, view.jm, 1);
  const label = selected
    ? `${toPersianDigits(selected.jy)}/${pad2(selected.jm)}/${pad2(selected.jd)}`
    : "";

  return (
    <div ref={rootRef} className="relative inline-block w-full" dir="rtl">
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={`${className ?? DEFAULT_INPUT_CLASS} ${clearable && value ? (phoneTouch ? "pe-16 max-[770px]:pe-20" : "pe-16") : "pe-3"} flex items-center justify-between gap-2 text-start`}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabel ? undefined : labelledBy}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className={label ? "" : "text-muted-foreground"}>{label || placeholder}</span>
        <CalendarIcon className="size-4 shrink-0 text-muted-foreground" />
      </button>
      {clearable && value ? (
        <button
          type="button"
          disabled={disabled}
          className={`absolute end-8 top-1/2 -translate-y-1/2 rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring focus-visible:ring-ring/50 disabled:pointer-events-none ${phoneTouch ? "max-[770px]:min-h-[44px] max-[770px]:min-w-[44px] max-[770px]:grid max-[770px]:place-items-center" : ""}`}
          aria-label="پاک کردن تاریخ"
          onClick={() => {
            // This button removes itself from the DOM the instant `value`
            // becomes "" (it only renders `clearable && value`). Left
            // focused, that strands keyboard focus at <body> — move it to
            // the trigger it sits beside before the unmount, same as
            // closing the calendar already does.
            onChange("");
            setOpen(false);
            triggerRef.current?.focus();
          }}
        >
          <XIcon className="size-4" />
        </button>
      ) : null}

      {open ? (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="انتخاب تاریخ شمسی"
          aria-modal="true"
          onKeyDown={trapTab}
          style={placement === "phone" ? {
            // Center inside the drawer's viewport; only the panel scrolls on short screens.
            position: "fixed", inset: 0, margin: "auto", width: "calc(100% - 6px)", minWidth: 314, maxWidth: 352,
            height: "fit-content", maxHeight: "calc(100dvh - 16px)", padding: "8px 2px",
            overflow: "auto", overscrollBehavior: "contain", scrollbarWidth: "none",
          } : placement ? { position: "fixed", top: placement.top, left: placement.left, width: placement.width } : undefined}
          className={
            popoverClass ??
            `z-50 ${popoverPanelClass} p-3`
          }
        >
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              onClick={() => shiftMonth(-1)}
              aria-label="ماه قبل"
              style={touchTarget}
              className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronRightIcon className="size-4" />
            </button>
            <span id={gridId} className="text-sm font-semibold">
              {JALALI_MONTHS[view.jm - 1]} {toPersianDigits(view.jy)}
            </span>
            <button
              type="button"
              onClick={() => shiftMonth(1)}
              aria-label="ماه بعد"
              style={touchTarget}
              className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ChevronLeftIcon className="size-4" />
            </button>
          </div>

          <div className={`mb-1 grid grid-cols-7 ${phone ? "gap-y-1" : "gap-1"} text-center text-xs text-muted-foreground`}>
            {WEEKDAY_SHORT.map((w, i) => (
              <span key={i} className="py-1">
                {w}
              </span>
            ))}
          </div>

          <div className={`grid grid-cols-7 ${phone ? "gap-y-1" : "gap-1"}`} role="grid" aria-labelledby={gridId}>
            {Array.from({ length: leadingBlanks }).map((_, i) => (
              <span key={`b${i}`} />
            ))}
            {Array.from({ length: monthLen }, (_, i) => i + 1).map((d) => {
              const isSelected = selected && selected.jy === view.jy && selected.jm === view.jm && selected.jd === d;
              const isToday = today.jy === view.jy && today.jm === view.jm && today.jd === d;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => pick(d)}
                  aria-label={`${toPersianDigits(d)} ${JALALI_MONTHS[view.jm - 1]} ${toPersianDigits(view.jy)}`}
                  aria-current={isToday ? "date" : undefined}
                  aria-pressed={isSelected || undefined}
                  style={touchTarget}
                  className={`flex ${phone ? "h-[44px]" : "h-8"} items-center justify-center rounded-lg text-sm transition-colors ${
                    isSelected
                      ? "bg-primary font-semibold text-primary-foreground"
                      : isToday
                        ? "border border-primary/50 text-primary hover:bg-muted"
                        : "hover:bg-muted"
                  }`}
                >
                  {toPersianDigits(d)}
                </button>
              );
            })}
          </div>

          <div className="mt-2 flex items-center justify-between border-t border-border pt-2 text-xs">
            <button type="button" onClick={goToday} style={touchTarget} className="font-medium text-primary hover:underline">
              امروز
            </button>
            {clearable ? (
              <button
                type="button"
                onClick={() => {
                  onChange("");
                  close();
                }}
                style={touchTarget}
                className="text-muted-foreground hover:text-foreground"
              >
                پاک کردن
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
