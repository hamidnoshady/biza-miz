"use client";

/**
 * The sidebar footer's identity control — the member's name, and the drop-up
 * behind it.
 *
 * The menu it replaces was hand-rolled: an `absolute bottom-full z-50` panel
 * rendered inside the sidebar's own footer. That is fine in isolation and
 * wrong in place, because the footer sits inside the sidebar's scroll
 * container and, on a phone, inside the drawer's sheet — both of which clip
 * their overflow and both of which create their own stacking context, so a
 * `z-50` inside them cannot rise above anything outside them. The result was a
 * menu that opened (its `aria-expanded` flipped, the chevron turned) while
 * being visually cut off at the sidebar's edge, or hidden behind the page.
 *
 * A portal is the fix, so the panel is a child of `<body>` rather than of the
 * thing clipping it. Everything else the menu needed — Escape, outside click,
 * `aria-haspopup`, roving focus over `role="menuitem"` children, focus
 * returning to the trigger on close, positioning that flips when there is no
 * room above — is exactly what the app's Radix dropdown primitive already
 * gives every other menu in the product, so the menu now uses it instead of a
 * second, worse implementation of the same thing.
 *
 * Two behaviours are added on top:
 *
 *  - **close on route change.** Radix closes on item *select*, but not when the
 *    route changes some other way (the browser's back button, a redirect from
 *    the page underneath). Watching the pathname covers all of them.
 *  - **collapsed rail.** At 4rem there is no room for a name, so the trigger
 *    becomes the avatar button — and it must still open the menu rather than
 *    only widening the rail, since sign-out lives in here.
 *
 * RTL is also deliberate here rather than inherited-by-accident. Nothing wraps
 * the app in Radix's `DirectionProvider`, so the popper and its arrow-key
 * logic would compute logical alignment as LTR out of the box; `dir="rtl"` on
 * the root puts them on the document's real direction, and the portaled
 * content restates it so the panel renders as right-reading Persian even if
 * it is ever mounted where the document's `<html dir>` is not inherited.
 *
 * The entries themselves come from `platform-user-menu.ts`, framework-free and
 * unit-tested, so what the menu *contains* is checkable without mounting any
 * of this.
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ChevronDownIcon, UserRoundIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useBugReport } from "@/components/bug-report/bug-report-provider";
import { useNative } from "@/components/native/native-provider";
import { triggerNativeBackgroundSync } from "@/lib/native/capabilities-client";
import { platformUserMenuItems } from "@/lib/platform-user-menu";
import { clearRememberedLoginDoor } from "@/lib/login-door";
import { browserSignedOut, signOutDestination, useSignOut } from "@/components/auth/sign-out";
import { announceSignOutResult, retryUnconfirmedSignOut } from "@/components/auth/sign-out-feedback";
import { roleLabel } from "@/lib/role-labels";
import { BiometricSettingsButton } from "./biometric-settings";
import { LockButton } from "./lock-screen";
import { ShiftButton } from "./shift-panel";
import { BRANCH_CHANGED_EVENT } from "./branch-switcher";

const ITEM_CLASS =
  "min-h-10 cursor-pointer rounded-lg px-3 text-sm focus:bg-muted focus-visible:bg-muted";

export function PlatformUserMenu({
  role,
  fullName,
  /** The collapsed rail's icon-only trigger; the expanded rail shows the name. */
  compact = false,
  /** The V10 top bar's lime initials avatar. */
  v10 = false,
  /** The V18 rail's identity row (light surface, token skin). */
  v18 = false,
  canRunShift = false,
  isPinRole = false,
}: {
  role: string;
  fullName: string;
  compact?: boolean;
  v10?: boolean;
  v18?: boolean;
  canRunShift?: boolean;
  isPinRole?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { busy: signingOut, run: runSignOut } = useSignOut();
  const pathname = usePathname();
  const router = useRouter();
  const { openReport } = useBugReport();
  const { connection, request } = useNative();
  const label = roleLabel(role);
  const items = platformUserMenuItems(role);
  const [shiftActive, setShiftActive] = useState(false);

  // The V18 identity row's dot is a real shift read, not decoration. It is
  // omitted from the other skins, which already carry the full ShiftButton.
  useEffect(() => {
    if (!v18 || !canRunShift) return;
    let active = true;
    const load = () => {
      fetch("/api/shifts/active", { cache: "no-store" })
        .then(async (response) => (response.ok ? ((await response.json()) as { shift?: unknown }) : null))
        .then((data) => {
          if (active) setShiftActive(Boolean(data?.shift));
        })
        .catch(() => {
          if (active) setShiftActive(false);
        });
    };
    void load();
    window.addEventListener(BRANCH_CHANGED_EVENT, load);
    return () => {
      active = false;
      window.removeEventListener(BRANCH_CHANGED_EVENT, load);
    };
  }, [v18, canRunShift]);

  // A route change with the menu still open leaves it hanging over the new
  // page. Item clicks close it themselves; this covers the back button and any
  // navigation the page underneath starts.
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  /**
   * Sign out, and leave only once this browser really is signed out
   * (#854 follow-up). The menu used to navigate whatever the server answered —
   * a 5xx looked exactly like a sign-out — and to fail silently offline, with
   * the panel already closed. Its panel closes on select, so the outcome is
   * told in a toast (the root layout's `<Toaster>`, which survives the
   * navigation):
   *
   *  - confirmed → leave, clearing any earlier warning;
   *  - cookie cleared but the end of the session unconfirmed → leave (staying
   *    on a page whose session is gone helps nobody) with a warning whose
   *    «تلاش دوباره» finishes the job through the server's retry ticket;
   *  - no answer, or not the contract → stay signed in where they are, say so,
   *    and offer the same action again. The busy flag is released either way.
   *
   * Where it leaves to is the server's call when it makes one: a support
   * operator's sign-out closes the support session and goes back to the
   * console (`redirectTo`), not to this business's staff sign-in.
   *
   * `replace`, not `push`: Back must not return to a page that now belongs to
   * nobody.
   */
  async function finishSignOut(destination: string, again: () => void) {
    const result = await runSignOut();
    if (!result) return; // one already in flight
    if (browserSignedOut(result)) {
      if (connection === "connected") {
        await triggerNativeBackgroundSync(request, {
          action: "clear_all",
          businessId: null,
        });
      }
      announceSignOutResult(result, () => void retryUnconfirmedSignOut());
      router.replace(signOutDestination(result, destination));
      router.refresh();
      return;
    }
    announceSignOutResult(result, again);
  }

  async function logout(returnTo: string) {
    await finishSignOut(returnTo, () => void logout(returnTo));
  }

  /**
   * "Switch account": the same sign-out, but forgets this browser's
   * remembered login door first, so `/login` shows the chooser again instead
   * of jumping straight back into whichever door this device had settled on.
   */
  async function switchAccount() {
    clearRememberedLoginDoor();
    await finishSignOut("/login", () => void switchAccount());
  }

  return (
    <DropdownMenu dir="rtl" open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        {v18 ? (
          <button
            type="button"
            aria-label={`${fullName} — ${label} — منوی حساب کاربری`}
            title={`${fullName} — ${label}`}
            className="v18-profile-btn"
          >
            <span className="v18-avatar" aria-hidden="true">
              {fullName.trim().charAt(0) || "؟"}
              {canRunShift ? <span className={`v18-shift-dot ${shiftActive ? "is-on" : ""}`} /> : null}
            </span>
            <span className="v18-profile-copy">
              <strong>{fullName}</strong>
              <small>{label}</small>
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              className="v18-ctx-chevron"
              style={{ transition: "transform 100ms", transform: open ? "rotate(180deg)" : undefined }}
            />
          </button>
        ) : compact ? (
          <button
            type="button"
            aria-label={`${fullName} — ${label} — منوی حساب کاربری`}
            title={`${fullName} — ${label}`}
            className={
              v10
                ? "flex size-9 items-center justify-center rounded-full border border-emerald-200 bg-emerald-100 text-xs font-bold text-emerald-900 transition-colors hover:bg-emerald-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/45 dark:border-emerald-500/30 dark:bg-emerald-500/20 dark:text-emerald-100 dark:hover:bg-emerald-500/30"
                : "flex size-9 items-center justify-center rounded-full border border-border bg-muted/60 text-xs font-bold text-foreground transition-colors hover:border-amber-300/70 hover:bg-amber-50 hover:text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/45 dark:hover:border-amber-500/40 dark:hover:bg-amber-500/15 dark:hover:text-amber-300 dark:focus-visible:ring-amber-400/45"
            }
          >
            {v10 ? (
              <span aria-hidden="true">{fullName.trim().charAt(0) || "؟"}</span>
            ) : (
              <UserRoundIcon aria-hidden="true" className="size-4" />
            )}
          </button>
        ) : (
          <button
            type="button"
            className="flex w-full items-center justify-between gap-2.5 rounded-xl border border-border/80 bg-background px-3 py-2.5 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/50"
          >
            {v10 ? (
              <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-emerald-200 bg-emerald-100 text-sm font-black text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/20 dark:text-emerald-100">
                {fullName.trim().charAt(0) || "؟"}
              </span>
            ) : null}
            <span className="min-w-0 flex-1">
              <span className="block truncate font-semibold text-foreground">{fullName}</span>
              <span className="block text-xs text-muted-foreground">{label}</span>
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      </DropdownMenuTrigger>

      {/*
        `side="top"` is the drop-*up* the footer wants; Radix flips it to the
        bottom by itself when the trigger is too close to the top of the
        viewport, which is what a short mobile drawer does. The width follows
        the trigger in the expanded rail and needs a floor of its own next to
        the 36px avatar.

        `align="start"` is the RTL-correct choice, and it only means anything
        because the root above carries `dir="rtl"`: with the rail on the
        physical right edge of the viewport, logical start IS the physical
        right, so the panel's right edge sits flush with the rail and the menu
        opens leftward into the screen — nothing hangs past the right edge of
        the viewport. Kept blindly as `align="end"`, the same geometry would
        pin the panel's physical-left edge instead and could project it past
        the right side on a narrow screen. The restated `dir` on the portaled
        content is the half of this that the popper logic does not already
        get from the root.
      */}
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={8}
        dir="rtl"
        className={v18 ? "v18-popover v18-menu" : "min-w-56 p-1.5 text-right"}
        aria-label="منوی حساب کاربری"
      >
        {v18 ? (
          <div className="v18-menu-head">
            <span>{fullName}</span>
            <span className="v18-pill is-success">{label}</span>
          </div>
        ) : v10 ? (
          <div className="mb-1 border-b border-border/70 px-3 pb-2.5 pt-1.5">
            <strong className="block truncate text-sm font-semibold text-foreground">{fullName}</strong>
            <span className="block truncate text-[11px] text-muted-foreground">{label}</span>
          </div>
        ) : null}
        {(v18 || v10) && (canRunShift || isPinRole) ? (
          <div
            className={v18 ? "v18-menu-section" : "mb-1 border-b border-border/70 pb-1"}
            onClickCapture={() => setOpen(false)}
          >
            {canRunShift ? <ShiftButton menu /> : null}
            {isPinRole ? <div className={v18 ? "v18-menu-tools" : "px-1"}><BiometricSettingsButton /></div> : null}
            {isPinRole ? <div className={v18 ? "v18-menu-tools" : "px-1"}><LockButton /></div> : null}
          </div>
        ) : null}
        {items.map((item) => {
          const itemClass = v18 ? "v18-menu-item" : ITEM_CLASS;
          if (item.kind === "link") {
            return (
              <DropdownMenuItem key={item.key} asChild className={itemClass}>
                <Link href={item.href}>{item.label}</Link>
              </DropdownMenuItem>
            );
          }
          if (item.kind === "bug-report") {
            return (
              <DropdownMenuItem
                key={item.key}
                className={itemClass}
                // A dialog, not a route: the report captures the page the
                // member is standing on, so navigating away would lose it.
                onSelect={() => openReport()}
              >
                {item.label}
              </DropdownMenuItem>
            );
          }
          if (item.kind === "switch-account") {
            return (
              <DropdownMenuItem
                key={item.key}
                className={itemClass}
                disabled={signingOut}
                onSelect={() => void switchAccount()}
              >
                {signingOut ? "در حال خروج…" : item.label}
              </DropdownMenuItem>
            );
          }
          return (
            <div key={item.key}>
              {v18 ? <div style={{ height: 1, background: "var(--v18-border)", margin: "4px 0" }} /> : <DropdownMenuSeparator />}
              <DropdownMenuItem
                className={itemClass}
                disabled={signingOut}
                onSelect={() => void logout(item.returnTo)}
              >
                {signingOut ? "در حال خروج…" : item.label}
              </DropdownMenuItem>
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
