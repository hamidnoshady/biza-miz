"use client";

/**
 * Issue #903 §3 — per-artifact verify, download and retention delete.
 *
 * Deleting needs a second click, and the server refuses to cross the protected
 * recovery floor regardless of what this button offers. Sensitive deletion is
 * also gated by recent authentication: a stale session answers
 * `403 recent_auth_required`, which opens the shared platform step-up panel
 * and replays the exact same delete request after re-verification instead of
 * being reported as a storage failure.
 */
import { useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import { V18Alert, V18Button } from "@/app/dashboard/v18/v18-ui";
import { api, errorMessage } from "../../../ui";
import { PlatformStepUpPanel, useStepUp } from "./step-up";

const ARTIFACT_ERROR_LABELS: Record<string, string> = {
  protected_copies:
    "حذف انجام نشد: این آخرین نسخهٔ بازیابی‌شدهٔ محافظت‌شدهٔ این کسب‌وکار است.",
  artifact_not_found: "این نسخه پیدا نشد یا پیش‌تر حذف شده است.",
  artifact_missing: "فایل این نسخه روی مقصد نیست.",
  bad_request: "درخواست حذف نامعتبر بود.",
  recent_auth_required: "برای حذف نسخه، هویت خود را دوباره تأیید کنید.",
};

function isRecentAuthRequired(status: number, data: { error?: string }): boolean {
  return status === 403 && data.error === "recent_auth_required";
}

function artifactErrorText(code: string | undefined, fallback: string): string {
  if (code && ARTIFACT_ERROR_LABELS[code]) return ARTIFACT_ERROR_LABELS[code];
  if (code) {
    const shared = errorMessage(code);
    if (shared !== "خطای غیرمنتظره. دوباره تلاش کنید.") return shared;
  }
  return fallback;
}

export function ArtifactActions({
  id,
  artifactRef,
  onChanged,
}: {
  id: string;
  artifactRef: string;
  onChanged: () => void;
}) {
  const base = `/api/platform/businesses/${id}/backups/artifacts/${encodeURIComponent(artifactRef)}`;
  const [busy, setBusy] = useState<"verify" | "delete" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ tone: "positive" | "danger"; text: string } | null>(null);
  const stepUp = useStepUp();

  async function verify() {
    setBusy("verify");
    setMessage(null);
    const res = await api<{ tables?: number; error?: string }>(`${base}/verify`, { method: "POST" });
    setBusy(null);
    setMessage(
      res.ok
        ? {
            tone: "positive",
            text: `بررسی موفق بود؛ ${toPersianDigits(String(res.data.tables ?? 0))} مجموعهٔ داده تأیید شد.`,
          }
        : {
            tone: "danger",
            text:
              res.data.error === "artifact_missing"
                ? "فایل این نسخه روی مقصد نیست."
                : "بررسی ناموفق بود؛ این نسخه قابل بازگردانی نیست.",
          },
    );
    onChanged();
  }

  async function remove(afterStepUp = false): Promise<void> {
    setBusy("delete");
    setMessage(null);
    const res = await api<{ deletedBytes?: boolean; error?: string }>(base, { method: "DELETE" });
    setBusy(null);
    setConfirming(false);
    if (!res.ok) {
      if (isRecentAuthRequired(res.status, res.data)) {
        if (afterStepUp) {
          setMessage({
            tone: "danger",
            text: "نشست شما همچنان قدیمی است؛ صفحه را تازه کنید و دوباره وارد شوید.",
          });
          return;
        }
        stepUp.request(() => remove(true));
        return;
      }
      setMessage({
        tone: "danger",
        text: artifactErrorText(res.data.error, "حذف انجام نشد؛ خطای ذخیره‌سازی رخ داد."),
      });
      return;
    }
    setMessage({ tone: "positive", text: "نسخه حذف شد؛ ردیف آن برای تاریخچه باقی می‌ماند." });
    onChanged();
  }

  return (
    <div className="space-y-2">
      {stepUp.open ? (
        <PlatformStepUpPanel onVerified={() => void stepUp.verified()} onCancel={stepUp.cancel} />
      ) : null}
      <div className="flex flex-wrap gap-1">
        <V18Button
          size="sm"
          variant="ghost"
          onClick={() => void verify()}
          busy={busy === "verify"}
          busyLabel="…"
          disabled={busy !== null && busy !== "verify"}
        >
          بررسی
        </V18Button>
        <a className="v18-btn is-ghost is-sm" href={base} download>
          دانلود
        </a>
        {confirming ? (
          <>
            <V18Button
              size="sm"
              variant="danger"
              onClick={() => void remove()}
              busy={busy === "delete"}
              busyLabel="…"
              disabled={busy !== null && busy !== "delete"}
            >
              تأیید حذف
            </V18Button>
            <V18Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirming(false)}
              disabled={busy !== null}
            >
              انصراف
            </V18Button>
          </>
        ) : (
          <V18Button
            size="sm"
            variant="ghost"
            onClick={() => setConfirming(true)}
            disabled={busy !== null}
          >
            حذف
          </V18Button>
        )}
      </div>
      {message ? (
        <V18Alert
          tone={message.tone === "danger" ? "danger" : "positive"}
          title={message.text}
        />
      ) : null}
    </div>
  );
}
