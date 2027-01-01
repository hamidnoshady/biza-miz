"use client";

/**
 * V18/V19 reusable primitives.
 *
 * The shell and the Accounting cockpit share one visual language, so they also
 * share one implementation of the things that language is made of: buttons,
 * panels, KPI tiles, pills, form fields, alerts, dialogs and the RTL
 * slide-over. Pages compose these instead of spelling a new button or card
 * every time — the same reason `page-chrome.tsx` exists for the V16 surfaces.
 *
 * All styling comes from `tokens.css`; this file owns behaviour only
 * (disabled/busy state, focus return, Escape, scroll lock, aria wiring).
 */

import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { AlertTriangleIcon, CheckCircle2Icon, InfoIcon, XIcon, type LucideIcon } from "lucide-react";

type Tone = "neutral" | "positive" | "warn" | "danger" | "info";

const TONE_CLASS: Record<Tone, string> = {
  neutral: "",
  positive: "is-success",
  warn: "is-warn",
  danger: "is-danger",
  info: "is-info",
};

export function V18Button({
  variant = "default",
  size = "md",
  busy = false,
  busyLabel,
  icon: Icon,
  children,
  className = "",
  disabled,
  buttonRef,
  ...rest
}: {
  variant?: "default" | "primary" | "soft" | "danger" | "ghost";
  size?: "sm" | "md";
  busy?: boolean;
  busyLabel?: string;
  icon?: LucideIcon;
  buttonRef?: Ref<HTMLButtonElement>;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  const variantClass =
    variant === "primary"
      ? "is-primary"
      : variant === "soft"
        ? "is-soft"
        : variant === "danger"
          ? "is-danger"
          : variant === "ghost"
            ? "is-ghost"
            : "";
  return (
    <button
      ref={buttonRef}
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`v18-btn ${variantClass} ${size === "sm" ? "is-sm" : ""} ${className}`.trim()}
    >
      {busy ? <span className="v18-spinner" aria-hidden="true" /> : Icon ? <Icon size={15} aria-hidden="true" /> : null}
      {busy ? busyLabel ?? "در حال ثبت…" : children}
    </button>
  );
}

export function V18IconButton({
  label,
  icon: Icon,
  className = "",
  buttonRef,
  ...rest
}: {
  label: string;
  icon: LucideIcon;
  buttonRef?: Ref<HTMLButtonElement>;
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      ref={buttonRef}
      type="button"
      {...rest}
      aria-label={label}
      title={label}
      className={`v18-icon-btn ${className}`.trim()}
    >
      <Icon size={15} aria-hidden="true" />
    </button>
  );
}

export function V18Panel({
  title,
  titleId,
  titleLevel = "h3",
  description,
  actions,
  children,
  className = "",
  as: Tag = "section",
}: {
  title?: ReactNode;
  /** Id for the heading, so a wrapping landmark can point at it (`aria-labelledby`). */
  titleId?: string;
  /**
   * Heading level for the panel title. Defaults to `h3` (a panel under a
   * page `h1`); a page whose sections are `h2`s passes `"h2"` instead of
   * hand-rolling panel markup to keep its outline.
   */
  titleLevel?: "h2" | "h3";
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  as?: "section" | "div" | "article";
}) {
  const Heading = titleLevel;
  return (
    <Tag className={`v18-panel ${className}`.trim()}>
      {title || actions ? (
        <div className="v18-panel-head">
          <div>
            {title ? <Heading id={titleId}>{title}</Heading> : null}
            {description ? <p>{description}</p> : null}
          </div>
          {actions ? <div className="v18-panel-actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className="v18-panel-body">{children}</div>
    </Tag>
  );
}

export function V18Kpi({
  label,
  value,
  unit,
  hint,
  icon: Icon,
  tone = "neutral",
  emphasis = false,
  className = "",
}: {
  label: string;
  value: ReactNode;
  unit?: string;
  hint?: ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  emphasis?: boolean;
  className?: string;
}) {
  return (
    <article className={`v18-kpi ${emphasis ? "is-emphasis" : ""} ${TONE_CLASS[tone]} ${className}`.trim()}>
      <div className="v18-kpi-top">
        <span>{label}</span>
        {Icon ? (
          <span className="v18-kpi-ico">
            <Icon size={15} aria-hidden="true" />
          </span>
        ) : null}
      </div>
      <div className="v18-kpi-mid">
        <div className="v18-kpi-value">
          {value}
          {unit ? <small>{unit}</small> : null}
        </div>
      </div>
      {hint ? <div className="v18-kpi-bottom">{hint}</div> : null}
    </article>
  );
}

export function V18Pill({
  tone = "neutral",
  icon: Icon,
  children,
}: {
  tone?: Tone;
  icon?: LucideIcon;
  children: ReactNode;
}) {
  return (
    <span className={`v18-pill ${TONE_CLASS[tone]}`.trim()}>
      {Icon ? <Icon size={12} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}

export function V18Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  className = "",
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`v18-field ${className}`.trim()}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? (
        <p id={htmlFor ? `${htmlFor}-error` : undefined} className="v18-field-error" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p id={htmlFor ? `${htmlFor}-hint` : undefined} className="v18-field-hint">{hint}</p>
      ) : null}
    </div>
  );
}

export function V18Alert({
  tone = "info",
  title,
  children,
  action,
}: {
  tone?: Tone;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const Icon =
    tone === "danger" || tone === "warn"
      ? AlertTriangleIcon
      : tone === "positive"
        ? CheckCircle2Icon
        : InfoIcon;
  return (
    <div className={`v18-alert ${TONE_CLASS[tone]}`.trim()} role={tone === "danger" ? "alert" : "status"}>
      <span className="v18-alert-icon">
        <Icon size={16} aria-hidden="true" />
      </span>
      <div className="v18-alert-copy">
        <strong>{title}</strong>
        {children ? <div>{children}</div> : null}
      </div>
      {action ? <div className="v18-alert-action">{action}</div> : null}
    </div>
  );
}

/**
 * A modal dialog. The caller owns the open state; this owns Escape, the
 * scroll lock and returning focus to whatever opened it.
 */
export function V18Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: "sm" | "md";
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const previous = useRef<Element | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    previous.current = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close.current();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", onKey);
      if (previous.current instanceof HTMLElement) previous.current.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="v18-overlay" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`v18-modal ${size === "sm" ? "is-sm" : ""}`}
      >
        <header className="v18-modal-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {description ? <p>{description}</p> : null}
          </div>
          <V18IconButton buttonRef={closeRef} label="بستن" icon={XIcon} className="is-ghost" onClick={onClose} />
        </header>
        <div className="v18-modal-body">{children}</div>
        {footer ? <footer className="v18-modal-foot">{footer}</footer> : null}
      </div>
    </div>
  );
}

/**
 * The RTL slide-over inspector. Enters from the inline-end edge, traps Escape,
 * locks the page and returns focus on close.
 */
export function V18SlideOver({
  open,
  onClose,
  title,
  eyebrow,
  description,
  tabs,
  children,
  footer,
  width = "md",
  returnFocusRef,
  initialFocus = "close",
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  eyebrow?: string;
  /** One line under the title — the inventory V20 drawers explain their rule here. */
  description?: string;
  /** Optional tab strip fixed under the header (the unified catalogue drawers). */
  tabs?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** `sm` is the inventory V20 500px drawer; the V19 operators use `md`/`lg`. */
  width?: "sm" | "md" | "lg";
  /** Fallback when the opener unmounted (e.g. opening a product from another tab). */
  returnFocusRef?: RefObject<HTMLElement | null>;
  /**
   * Where focus lands when the drawer opens. `body` lets a long drawer scroll
   * with PageDown/Arrow keys from the keyboard; `close` keeps the shared default.
   */
  initialFocus?: "close" | "body";
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const previous = useRef<Element | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    if (!open) return;
    previous.current = document.activeElement;
    const aside = asideRef.current;
    const fallbackFocus = returnFocusRef?.current ?? null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const initialTarget =
      initialFocus === "body" ? bodyRef.current ?? closeRef.current : closeRef.current;
    initialTarget?.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      // A nested Jalali picker consumes Escape at document level first.
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        // Nested popovers (Radix SearchableSelect, JalaliDatePicker) own the
        // first Escape. They listen on `document` before this `window`
        // listener and mark the event defaultPrevented; consume only the
        // Escape that belongs to the drawer itself.
        if (event.defaultPrevented) return;
        event.preventDefault();
        close.current();
        return;
      }
      // Keep Tab inside the open drawer. The page behind it is not inert, so
      // the loop is what actually traps focus for keyboard users.
      if (event.key !== "Tab" || !asideRef.current) return;
      const candidates = Array.from(
        asideRef.current.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      // `offsetParent` separates rendered controls from `display:none` ones in
      // a laid-out browser. In a layout-less DOM (jsdom) every node reports
      // null, which would empty the trap entirely; fall back to the raw list
      // there so the keyboard contract still holds under test.
      const rendered = candidates.filter((node) => node.offsetParent !== null);
      const focusable = rendered.length > 0 ? rendered : candidates;
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    // Listen on `window` so nested document-level popover handlers can consume
    // Escape first (and stop propagation or preventDefault).
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
      const opener = previous.current;
      if (
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected &&
        !aside?.contains(opener)
      ) {
        opener.focus({ preventScroll: true });
      } else if (fallbackFocus?.isConnected) {
        fallbackFocus.focus({ preventScroll: true });
      }
    };
  }, [open, returnFocusRef, initialFocus]);

  // Kept mounted so the closed drawer can carry `inert` and `aria-hidden`
  // itself — an absent node is inert by accident, a closed one has to say so.
  return (
    <div
      className="v18-overlay v18-slideover-overlay"
      role="presentation"
      aria-hidden={!open}
      inert={!open}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <aside
        ref={asideRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={`v18-slideover ${width === "lg" ? "is-lg" : width === "sm" ? "is-sm" : ""}`}
      >
        <header className="v18-slideover-head">
          <div className="min-w-0">
            {eyebrow ? <p className="v18-slideover-eyebrow">{eyebrow}</p> : null}
            <h2 id={titleId}>{title}</h2>
            {description ? <p className="v18-slideover-sub">{description}</p> : null}
          </div>
          <V18IconButton buttonRef={closeRef} label="بستن" icon={XIcon} className="is-ghost platform-touch" onClick={onClose} />
        </header>
        {tabs ? <div className="v18-slideover-tabs">{tabs}</div> : null}
        <div
          ref={bodyRef}
          className="v18-slideover-body"
          tabIndex={0}
          aria-label={`${title} — محتوای جزئیات`}
        >
          {children}
        </div>
        {footer ? <footer className="v18-slideover-foot">{footer}</footer> : null}
      </aside>
    </div>
  );
}
