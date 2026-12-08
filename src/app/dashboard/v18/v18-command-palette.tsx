"use client";

/**
 * V18 command palette (Ctrl/Cmd+K).
 *
 * The palette is a *view* over real, permission-scoped endpoints:
 *   - pages come from the server-built navigation (`navItems`), already
 *     filtered for the member's role, trade, features and permissions;
 *   - customers come from `/api/parties?role=Customer&q=…` — the one party
 *     directory;
 *   - workspace entities come from `/api/workspace/search`, which reuses the
 *     same access-scoped list functions as the sections;
 *   - conversations come from `/api/ai/conversations?mode=dashboard&q=…`.
 *
 * A group that answers 403/404 is omitted rather than filled with a mock. The
 * palette never invents a product, order or customer row.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeftIcon,
  BriefcaseIcon,
  CheckSquareIcon,
  FileSignatureIcon,
  FileTextIcon,
  HistoryIcon,
  SearchIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { V18_SEARCH_EVENT } from "@/lib/ui-v18";
import { V18Skeleton } from "./v18-skeleton";

export interface V18PaletteNavItem {
  label: string;
  href: string;
}

interface PartyHit {
  id?: string;
  name?: string | null;
  displayName?: string | null;
  phone?: string | null;
}

interface WorkspaceHit {
  kind: "project" | "task" | "document" | "contract";
  id: string;
  title: string;
  subtitle?: string | null;
}

interface ConversationHit {
  id: string;
  title?: string | null;
  lastMessageAt?: string | null;
}

interface Result {
  key: string;
  group: string;
  title: string;
  subtitle: string;
  href: string;
  icon: typeof SearchIcon;
}

const WORKSPACE_ICONS: Record<WorkspaceHit["kind"], typeof SearchIcon> = {
  project: BriefcaseIcon,
  task: CheckSquareIcon,
  document: FileTextIcon,
  contract: FileSignatureIcon,
};

function normalize(value: string): string {
  return value.toLocaleLowerCase("fa").replace(/ي/g, "ی").replace(/ك/g, "ک");
}

function areaFor(href: string): string {
  if (href.startsWith("/accounting")) return "حسابداری";
  if (href.startsWith("/crm")) return "ارتباط با مشتری";
  if (href.startsWith("/growth")) return "رشد و بازاریابی";
  if (href.startsWith("/websites")) return "مدیریت وب‌سایت";
  if (href.startsWith("/workspace")) return "میز کار";
  if (href.startsWith("/settings")) return "تنظیمات";
  if (href.startsWith("/media")) return "کتابخانهٔ رسانه";
  if (href.startsWith("/knowledge")) return "پایگاه دانش";
  if (href.startsWith("/support")) return "پشتیبانی";
  return "داشبورد هوشمند";
}

export function V18CommandPalette({
  navItems,
  workspaceAvailable,
  workspaceSections,
}: {
  navItems: readonly V18PaletteNavItem[];
  workspaceAvailable: boolean;
  workspaceSections: readonly { key: string; label: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focus, setFocus] = useState(0);
  const [hits, setHits] = useState<Result[]>([]);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const requestRef = useRef<AbortController | null>(null);

  const pageHits = useMemo<Result[]>(() => {
    const pages: V18PaletteNavItem[] = [
      { label: "داشبورد هوشمند", href: "/dashboard" },
      ...navItems,
      ...(workspaceAvailable
        ? workspaceSections.map((section) => ({
            label: section.label,
            href: `/workspace/${section.key}`,
          }))
        : []),
    ];
    const seen = new Set<string>();
    return pages
      .filter((page) => {
        if (!page.href || seen.has(page.href)) return false;
        seen.add(page.href);
        return true;
      })
      .map((page) => ({
        key: `page:${page.href}`,
        group: "صفحه‌ها",
        title: page.label,
        subtitle: `صفحه · ${areaFor(page.href)}`,
        href: page.href,
        icon: FileTextIcon,
      }));
  }, [navItems, workspaceAvailable, workspaceSections]);

  const visiblePages = useMemo(() => {
    const term = normalize(query.trim());
    if (!term) return pageHits.slice(0, 7);
    return pageHits
      .filter((page) => normalize(`${page.title} ${page.subtitle}`).includes(term))
      .slice(0, 7);
  }, [pageHits, query]);

  const results = useMemo(() => [...visiblePages, ...hits], [visiblePages, hits]);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setFocus(0);
    requestRef.current?.abort();
    requestRef.current = null;
  }, []);

  const openPalette = useCallback(() => {
    setOpen(true);
    setQuery("");
    setFocus(0);
    window.requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "k") return;
      const target = event.target as HTMLElement | null;
      if (
        target?.isContentEditable ||
        (target instanceof HTMLElement && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
      ) {
        return;
      }
      event.preventDefault();
      openPalette();
    };
    const onOpen = () => openPalette();
    window.addEventListener("keydown", onKey);
    window.addEventListener(V18_SEARCH_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(V18_SEARCH_EVENT, onOpen);
    };
  }, [openPalette]);

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    requestRef.current?.abort();
    if (term.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    requestRef.current = controller;
    setSearching(true);
    const encoded = encodeURIComponent(term.slice(0, 80));

    async function load() {
      const [customers, workspace, conversations] = await Promise.allSettled([
        fetch(`/api/parties?role=Customer&q=${encoded}&limit=5`, {
          cache: "no-store",
          signal: controller.signal,
        }).then(async (response) => (response.ok ? ((await response.json()) as { parties?: PartyHit[] }) : null)),
        workspaceAvailable
          ? fetch(`/api/workspace/search?q=${encoded}`, {
              cache: "no-store",
              signal: controller.signal,
            }).then(async (response) =>
              response.ok ? ((await response.json()) as { results?: WorkspaceHit[] }) : null,
            )
          : Promise.resolve(null),
        fetch(`/api/ai/conversations?mode=dashboard&q=${encoded}&limit=5`, {
          cache: "no-store",
          signal: controller.signal,
        }).then(async (response) =>
          response.ok ? ((await response.json()) as { conversations?: ConversationHit[] }) : null,
        ),
      ]);

      if (controller.signal.aborted) return;
      const next: Result[] = [];

      if (customers.status === "fulfilled" && customers.value?.parties) {
        for (const party of customers.value.parties) {
          if (!party.id) continue;
          const title = party.displayName || party.name || "مشتری";
          next.push({
            key: `customer:${party.id}`,
            group: "مشتریان",
            title,
            subtitle: party.phone ? `مشتری · ${party.phone}` : "مشتری · پروندهٔ ارتباط با مشتری",
            href: `/crm/customers/${party.id}`,
            icon: UsersIcon,
          });
        }
      }

      if (workspace.status === "fulfilled" && workspace.value?.results) {
        for (const item of workspace.value.results) {
          next.push({
            key: `workspace:${item.kind}:${item.id}`,
            group: "میز کار",
            title: item.title,
            subtitle: item.subtitle ?? "میز کار",
            href:
              item.kind === "task"
                ? `/workspace/tasks`
                : item.kind === "document"
                  ? `/workspace/documents`
                  : item.kind === "contract"
                    ? `/workspace/contracts`
                    : `/workspace/projects/${item.id}`,
            icon: WORKSPACE_ICONS[item.kind] ?? BriefcaseIcon,
          });
        }
      }

      if (conversations.status === "fulfilled" && conversations.value?.conversations) {
        for (const conversation of conversations.value.conversations) {
          next.push({
            key: `conversation:${conversation.id}`,
            group: "گفتگوها",
            title: conversation.title?.trim() || "گفتگوی بدون عنوان",
            subtitle: "دستیار بیزامیز",
            href: `/dashboard?conversation=${conversation.id}`,
            icon: HistoryIcon,
          });
        }
      }

      setHits(next);
      setSearching(false);
    }

    void load();
    return () => controller.abort();
  }, [open, query, workspaceAvailable]);

  useEffect(() => {
    if (focus >= results.length) setFocus(0);
  }, [focus, results.length]);

  function choose(result: Result | undefined) {
    if (!result) return;
    close();
    router.push(result.href);
  }

  if (!open) return null;

  let lastGroup = "";
  let index = -1;

  return (
    <div
      className="v18-search-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="جستجوی سریع بیزامیز"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div className="v18-search-modal">
        <div className="v18-searchbar">
          <SearchIcon size={18} className="v18-muted" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            autoComplete="off"
            placeholder="جستجوی صفحه، مشتری، گفتگو یا کار میز کار..."
            aria-label="عبارت جستجو"
            onChange={(event) => {
              setQuery(event.target.value);
              setFocus(0);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                close();
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                if (results.length) setFocus((current) => (current + 1) % results.length);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                if (results.length) setFocus((current) => (current - 1 + results.length) % results.length);
              } else if (event.key === "Enter") {
                event.preventDefault();
                choose(results[focus]);
              }
            }}
          />
          <button type="button" className="v18-icon-btn is-ghost" aria-label="بستن جستجو" onClick={close}>
            <XIcon size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="v18-search-results" role="listbox">
          {results.length === 0 ? (
            searching ? (
              <div style={{ display: "grid", gap: 6, padding: 8 }} aria-label="در حال جستجو">
                {[0, 1, 2].map((index) => (
                  <V18Skeleton key={index} style={{ height: 44, width: "100%" }} />
                ))}
              </div>
            ) : (
              <p className="v18-muted" style={{ padding: "28px 12px", textAlign: "center", fontSize: 12.5 }}>
                {query.trim().length >= 2 ? "نتیجه‌ای پیدا نشد." : "برای دیدن همهٔ صفحه‌ها تایپ کنید."}
              </p>
            )
          ) : (
            results.map((result) => {
              index += 1;
              const itemIndex = index;
              const Icon = result.icon;
              const header = result.group !== lastGroup ? result.group : "";
              lastGroup = result.group;
              return (
                <div key={result.key}>
                  {header ? <div className="v18-search-group">{header}</div> : null}
                  <button
                    type="button"
                    className={`v18-search-result ${itemIndex === focus ? "is-focused" : ""}`}
                    role="option"
                    aria-selected={itemIndex === focus}
                    onMouseEnter={() => setFocus(itemIndex)}
                    onClick={() => choose(result)}
                  >
                    <span className="v18-result-icon">
                      <Icon size={15} aria-hidden="true" />
                    </span>
                    <span className="v18-result-copy">
                      <strong>{result.title}</strong>
                      <small>{result.subtitle}</small>
                    </span>
                    <ArrowLeftIcon size={14} className="v18-muted" aria-hidden="true" />
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="v18-search-foot">
          <span>حرکت با ↑ ↓ · انتخاب با Enter</span>
          <span className="v18-kbd">ESC</span>
        </div>
      </div>
    </div>
  );
}
