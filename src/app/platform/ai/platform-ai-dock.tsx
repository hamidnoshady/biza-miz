"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { SparklesIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { V18IconButton, V18SlideOver } from "@/app/dashboard/v18/v18-ui";
import { PlatformAiChatPanel } from "./platform-ai-chat-session";

/**
 * Persistently mounted in the authenticated platform layout (never in tenant
 * routes). Shares the same test session with /platform/ai/playground.
 * No tenant action tools or credentials enter this UI.
 *
 * V18/V19/V20: the wide dock is a hairline side panel on V18 surfaces; the
 * narrow-viewport dock is the left-edge `V18SlideOver` (inert/aria-hidden
 * when closed, Escape and focus trap/restore built in) — never a center
 * modal. The floating opener is a 44px primary fab pairing `--v18-primary`
 * with `--v18-on-primary` (dark: #3ea654 on #0a0a0a).
 */
export function PlatformAiDock() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [isWide, setWide] = useState(true);
  const [width, setWidth] = useState(420);
  const drag = useRef<{ x: number; width: number } | null>(null);
  const panel = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px)");
    const update = () => setWide(mq.matches);
    update(); mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    try {
      setOpen(window.localStorage.getItem("biza:platform:ai-open") === "yes");
      const value = Number(window.localStorage.getItem("biza:platform:ai-width"));
      if (Number.isFinite(value) && value >= 320 && value <= 720) setWidth(value);
    } catch { /* private browsers may disable storage */ }
  }, []);

  function toggle(value: boolean) {
    setOpen(value);
    try { window.localStorage.setItem("biza:platform:ai-open", value ? "yes" : "no"); } catch { /* optional */ }
  }
  function setBoundedWidth(value: number) {
    const next = Math.max(320, Math.min(720, Math.min(window.innerWidth - 400, Math.round(value))));
    setWidth(next);
    try { window.localStorage.setItem("biza:platform:ai-width", String(next)); } catch { /* optional */ }
  }
  // Full playground shares this session and renders it at page width.
  if (pathname === "/platform/ai/playground") return null;

  return <>
    {isWide && open ? <aside ref={panel} aria-label="دستیار مدیر پلتفرم"
      style={{
        width,
        background: "var(--v18-elevated)",
        color: "var(--v18-text)",
        borderRight: "1px solid var(--v18-border)",
      }}
      className="sticky top-0 z-30 flex h-dvh min-w-[320px] max-w-[calc(100vw-400px)] shrink-0 flex-col p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-sm font-semibold"><SparklesIcon size={16} aria-hidden="true" /> دستیار مدیر پلتفرم</span>
        <V18IconButton label="جمع کردن دستیار" icon={PanelLeftCloseIcon} className="platform-touch" onClick={() => toggle(false)} />
      </div>
      <PlatformAiChatPanel compact />
      <div role="separator" aria-label="تغییر عرض دستیار مدیر پلتفرم" tabIndex={0} aria-orientation="vertical"
        aria-valuemin={320} aria-valuemax={720} aria-valuenow={width}
        className="absolute inset-y-0 right-0 w-2 translate-x-1/2 cursor-col-resize touch-none focus-visible:outline"
        style={{ background: "transparent" }}
        onPointerDown={(e) => { if (!panel.current || e.button !== 0) return; e.preventDefault(); drag.current = { x: e.clientX, width: panel.current.getBoundingClientRect().width }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => { if (drag.current) setBoundedWidth(drag.current.width + e.clientX - drag.current.x); }}
        onPointerUp={(e) => { drag.current = null; if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
        onPointerCancel={() => { drag.current = null; }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); setBoundedWidth(width + (e.key === "ArrowRight" ? 20 : -20)); }
        }}
      />
    </aside> : null}
    {isWide && !open ? <button type="button"
      className="platform-fab fixed bottom-5 left-5 z-30" title="باز کردن دستیار پلتفرم"
      aria-label="باز کردن دستیار پلتفرم" onClick={() => toggle(true)}>
      <PanelLeftOpenIcon size={18} aria-hidden="true" />
    </button> : null}
    {!isWide ? <>
      <button type="button" className="platform-fab fixed bottom-5 left-5 z-40"
        aria-label="باز کردن دستیار پلتفرم" onClick={() => setMobile(true)}><SparklesIcon size={18} aria-hidden="true" /></button>
      <V18SlideOver
        open={mobile}
        onClose={() => setMobile(false)}
        title="دستیار مدیر پلتفرم"
        description="فقط آزمایش مدل و پرامپت؛ بدون دسترسی به داده‌های کسب‌وکار"
        width="sm"
      >
        <PlatformAiChatPanel compact />
      </V18SlideOver>
    </> : null}
  </>;
}
