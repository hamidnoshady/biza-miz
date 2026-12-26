"use client";

/**
 * The console chrome (V18/V19/V20): a desktop sidebar and a mobile navigation
 * drawer, rendered inside `.v18-surface-root` so every platform page —
 * including the non-AI sections — inherits the V18 tokens, the hairline
 * `--v18-border` edges and the dark gutter (`--v18-bg: #0a0a0a` in dark mode)
 * without any page having to restate them. The layout owns auth/data; this
 * owns the responsive frame around the page.
 *
 * The mobile navigation mirrors the sidebar edge (start/right in RTL) and
 * keeps the Radix Sheet's focus trap/Escape handling; it is navigation
 * chrome, not a record form, so it is not a center modal and it does not use
 * the left-edge record slide-over. Record drawers elsewhere (the AI console)
 * use `V18SlideOver`.
 */
import { useState } from "react";
import { MenuIcon, LogOutIcon } from "lucide-react";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ThemeToggle } from "@/components/theme-toggle";
import { V18Button, V18IconButton } from "@/app/dashboard/v18/v18-ui";
import type { PlatformCapability } from "@/lib/platform-admin";
import { PLATFORM_ROLE_LABELS, type PlatformAdminRole } from "@/lib/platform-admin";
import { ConsoleNav } from "./console-nav";
import type { BusinessSection } from "../businesses/[id]/sections";

export function ConsoleShell({
  admin,
  caps,
  workspace,
  aiDock,
  onLogout,
  children,
}: {
  admin: { fullName: string; role: PlatformAdminRole };
  caps: PlatformCapability[];
  workspace?: { name: string; sections: BusinessSection[] } | null;
  /** Authenticated platform AI panel, rendered as a layout sibling (not an overlay). */
  aiDock?: React.ReactNode;
  onLogout: () => void;
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const brand = (
    <div className="flex min-w-0 items-center gap-2">
      <span className="v18-avatar" aria-hidden="true">
        ب
      </span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-bold">کنسول مدیریت سکو</span>
        <span className="platform-muted truncate text-xs">مدیریت یکپارچهٔ پلتفرم</span>
      </span>
    </div>
  );

  const footer = (
    <div
      className="p-4 text-sm"
      style={{ borderTop: "1px solid var(--v18-border)", background: "var(--v18-surface)" }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="v18-avatar" aria-hidden="true">
          {admin.fullName.trim().charAt(0) || "م"}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-semibold">{admin.fullName}</span>
          <span className="platform-muted block truncate text-xs">
            {PLATFORM_ROLE_LABELS[admin.role] ?? "مدیر پلتفرم"}
          </span>
        </span>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2">
        <V18Button variant="ghost" icon={LogOutIcon} onClick={onLogout} className="platform-touch">
          خروج
        </V18Button>
        <span className="platform-touch inline-flex items-center justify-center [&>button]:size-11">
          <ThemeToggle />
        </span>
      </div>
    </div>
  );

  return (
    <div
      className="v18-surface-root flex min-h-dvh w-full min-w-0"
      dir="rtl"
      style={{ background: "var(--v18-bg)", color: "var(--v18-text)" }}
    >
      {/* Desktop sidebar */}
      <aside
        className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col md:flex"
        style={{
          background: "var(--v18-surface)",
          borderInlineEnd: "1px solid var(--v18-border)",
        }}
        aria-label="کنار کنسول مدیریت سکو"
      >
        <div className="p-4" style={{ borderBottom: "1px solid var(--v18-border)" }}>
          {brand}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <ConsoleNav caps={caps} workspace={workspace} />
        </div>
        {footer}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar with drawer trigger */}
        <header
          className="sticky top-0 z-40 flex min-h-[60px] items-center justify-between gap-2 px-3 py-2 md:hidden"
          style={{
            background: "var(--v18-elevated)",
            borderBottom: "1px solid var(--v18-border)",
          }}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
              <SheetTrigger asChild>
                <V18IconButton label="باز کردن منو" icon={MenuIcon} className="platform-touch" />
              </SheetTrigger>
              <SheetContent
                side="right"
                dir="rtl"
                className="v18-popover flex w-[min(304px,calc(100vw-44px))] max-w-none flex-col gap-0 p-0"
                style={{
                  background: "var(--v18-elevated)",
                  color: "var(--v18-text)",
                  borderColor: "var(--v18-border)",
                }}
              >
                <SheetHeader
                  className="p-4 text-start"
                  style={{ borderBottom: "1px solid var(--v18-border)" }}
                >
                  <SheetTitle>{brand}</SheetTitle>
                </SheetHeader>
                <div className="min-h-0 flex-1 overflow-y-auto p-3">
                  <ConsoleNav caps={caps} workspace={workspace} onNavigate={() => setDrawerOpen(false)} />
                </div>
                {footer}
              </SheetContent>
            </Sheet>
            <span className="min-w-0 truncate font-bold">کنسول سکو</span>
          </span>
          <span className="platform-touch inline-flex shrink-0 items-center justify-center [&>button]:size-11">
            <ThemeToggle />
          </span>
        </header>

        {/*
          144px bottom clearance keeps every card and CTA clear of the
          floating AI dock button at 375px/360px, per the V19 shell rule.
          `overflow-x: clip` contains wide tables/code without creating a
          scroll container (sticky chrome above keeps working).
        */}
        <main
          className="min-w-0 flex-1 px-3 py-4 sm:px-4 md:px-6"
          style={{ paddingBottom: "144px", overflowX: "clip" }}
        >
          <div className="min-w-0 w-full">{children}</div>
        </main>
      </div>
      {aiDock}
    </div>
  );
}
