"use client";

/**
 * The console's grouped navigation, rendered from `NAV_GROUPS`. Shared by the
 * desktop sidebar and the mobile drawer so the two never drift. A business
 * workspace, when open, injects its own contextual section list under the
 * «کسب‌وکارها» item.
 *
 * V18/V19/V20: links are `.platform-nav-link` (tokens.css) — every row is a
 * 44px touch target, the current section pairs `--v18-primary` with
 * `--v18-on-primary` (dark mode: #3ea654 on #0a0a0a, 6.40:1), and hairlines
 * come from `--v18-border`.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { PlatformCapability } from "@/lib/platform-admin";
import { NAV_GROUPS, navItemActive, navItemVisible } from "../_lib/navigation";
import type { BusinessSection } from "../businesses/[id]/sections";

export function ConsoleNav({
  caps,
  onNavigate,
  workspace,
}: {
  caps: PlatformCapability[];
  /** Called when a link is followed — closes the mobile drawer. */
  onNavigate?: () => void;
  /** The open business workspace, to nest its sections under «کسب‌وکارها». */
  workspace?: { name: string; sections: BusinessSection[] } | null;
}) {
  const pathname = usePathname();

  return (
    <nav className="min-w-0 space-y-4" aria-label="ناوبری کنسول">
      {NAV_GROUPS.map((group, gi) => {
        const items = group.items.filter((item) => navItemVisible(item, caps));
        if (items.length === 0) return null;
        return (
          <div key={group.label ?? `group-${gi}`} className="min-w-0 space-y-1">
            {group.label ? (
              <p className="platform-muted px-3 pb-1 text-[11px] font-semibold">{group.label}</p>
            ) : null}
            {items.map((item) => {
              const active = navItemActive(item, pathname);
              const showWorkspace =
                item.href === "/platform/businesses" && active && workspace;
              return (
                <div key={item.href} className="min-w-0">
                  <Link
                    href={item.href}
                    onClick={onNavigate}
                    aria-current={active ? "page" : undefined}
                    className="platform-nav-link"
                  >
                    <span className="min-w-0 truncate">{item.label}</span>
                  </Link>
                  {showWorkspace ? (
                    <div
                      className="mt-1 space-y-0.5 p-1.5"
                      style={{
                        border: "1px solid var(--v18-border)",
                        borderRadius: "var(--v18-radius)",
                        background: "var(--v18-surface)",
                      }}
                    >
                      <p className="platform-muted truncate px-2 pt-1 text-[11px] font-medium">
                        {workspace!.name}
                      </p>
                      {workspace!.sections.map((s) => {
                        const sActive = pathname === s.href;
                        return (
                          <Link
                            key={s.href}
                            href={s.href}
                            onClick={onNavigate}
                            aria-current={sActive ? "page" : undefined}
                            className="platform-nav-link text-[13px]"
                          >
                            <span className="min-w-0 truncate">{s.label}</span>
                          </Link>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        );
      })}
    </nav>
  );
}
