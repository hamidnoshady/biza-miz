"use client";

/**
 * The full-page version of the one Superadmin AI test session.
 * Switching to another platform page keeps the same conversation in the
 * authorized left dock, without mounting a second provider or tenant tools.
 *
 * V18/V19/V20: canonical two-row command header (title + inline status pill,
 * then the AI console sub-navigation), V18Alert for guidance, and a
 * V18Skeleton reservation while the chat mounts — no legacy boxes.
 */
import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { AI_CHAT_MODES, type AiRuntimeMode } from "@/lib/ai-runtime-modes-shared";
import { V18Alert, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { AiConsoleNav } from "../ai-console-nav";
import { useCan } from "../../_lib/capability-context";
import { PlatformAiChatPanel, PlatformAiChatProvider } from "../platform-ai-chat-session";

export default function PlatformAiPlaygroundPage() {
  const canManage = useCan()("ai.config.manage");
  if (!canManage) return <V18Alert tone="warn" title="دسترسی لازم برای آزمایش دستیار را ندارید." />;
  return <div className="min-w-0 space-y-4" dir="rtl">
    <div className="v19-command">
      <div className="v19-command-top">
        <div className="v19-command-title">
          <div className="flex flex-wrap items-center gap-2">
            <h1>آزمایش مدل‌ها و پرامپت‌های دستیار</h1>
            <V18Pill tone="positive">گفتگو در همهٔ صفحه‌های کنسول ادامه دارد</V18Pill>
          </div>
          <p>مدل و پرامپت منتشرشده آزمایش می‌شوند؛ ابزارهای کسب‌وکار و اجرای عملیات در این حالت فعال نیستند.</p>
        </div>
      </div>
      <div className="v19-command-bottom">
        <AiConsoleNav />
      </div>
    </div>
    <V18Alert tone="info" title="راهنما">
      این گفتگو در صفحه‌های دیگر مدیر پلتفرم هم ادامه دارد.
      مدل و پرامپت منتشرشده آزمایش می‌شوند؛ ابزارهای کسب‌وکار و اجرای عملیات در این حالت فعال نیستند.
    </V18Alert>
    <Suspense fallback={
      <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال آماده‌سازی گفتگو" className="space-y-2">
        <V18Skeleton style={{ height: 120 }} />
        <V18Skeleton style={{ height: 72 }} />
      </div>
    }><PlaygroundChat /></Suspense>
  </div>;
}

function PlaygroundChat() {
  const params = useSearchParams();
  const id = params.get("draft");
  const mode = params.get("mode");
  if (!id) return <PlatformAiChatPanel />;
  if (!mode || !(AI_CHAT_MODES as readonly string[]).includes(mode)) {
    return <V18Alert tone="warn" title="حالت آزمایش پیش‌نویس معتبر نیست." />;
  }
  return <PlatformAiChatProvider key={`${id}:${mode}`} draftTest={{ id, mode: mode as AiRuntimeMode }}>
    <PlatformAiChatPanel />
  </PlatformAiChatProvider>;
}
