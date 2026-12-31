"use client";

/**
 * Superadmin runtime-mode settings: Persian-first, clearable overrides and
 * truthful persistence feedback. LiteLLM still owns upstream routing, budgets,
 * retries and model deployments; this page only selects an existing alias.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "../../ui";
import { useCan } from "../../_lib/capability-context";
import { V18Alert, V18Button, V18Field, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { formatPersianNumber } from "@/lib/digits";
import { AiConsoleNav } from "../ai-console-nav";
import { PersianNumberInput } from "@/components/ui/persian-number-input";
import {
  AI_MODE_HINTS,
  AI_MODE_LABELS,
  AI_CHAT_MODES,
  type AiRuntimeMode,
} from "@/lib/ai-runtime-modes-shared";

interface ModeRow {
  mode: AiRuntimeMode;
  modelAlias: string;
  isActive: boolean;
  temperature: number | null;
  maxOutputTokens: number | null;
  promptScopeKey: string;
  updatedBy: string;
}

interface ModeDraft extends Omit<ModeRow, "temperature" | "maxOutputTokens"> {
  temperatureInput: string;
  maxOutputTokensInput: string;
}

interface ModesResponse {
  modes?: ModeRow[];
  mode?: ModeRow;
  defaultChatModel?: string;
  availableModelAliases?: string[];
  error?: string;
}

function toDraft(row: ModeRow): ModeDraft {
  return {
    mode: row.mode,
    modelAlias: row.modelAlias,
    isActive: row.isActive,
    temperatureInput: row.temperature === null ? "" : String(row.temperature),
    maxOutputTokensInput: row.maxOutputTokens === null ? "" : String(row.maxOutputTokens),
    promptScopeKey: row.promptScopeKey,
    updatedBy: row.updatedBy,
  };
}

function modeError(code?: string): string {
  switch (code) {
    case "mode_unknown": return "حالت اجرای انتخاب‌شده شناخته نشد.";
    case "mode_temperature_invalid": return "مقدار دما معتبر نیست.";
    case "mode_tokens_invalid": return "تعداد توکن‌های خروجی معتبر نیست.";
    case "mode_update_failed": return "ذخیره تنظیمات ناموفق بود. نام مستعار مدل و محدودیت‌های عددی را بررسی کنید.";
    case "forbidden": return "مجوز تغییر تنظیمات هوش مصنوعی را ندارید.";
    default: return "ارتباط با سرور یا ذخیره تنظیمات ناموفق بود. دوباره تلاش کنید.";
  }
}

function validateDraft(row: ModeDraft): string | null {
  const alias = row.modelAlias.trim();
  if (alias.length > 120 || /[^\w.:/-]/.test(alias)) {
    return "نام مستعار باید حداکثر ۱۲۰ نویسه باشد و فقط شامل حروف لاتین، عدد، خط تیره، نقطه، دونقطه، اسلش یا زیرخط باشد.";
  }
  if (row.temperatureInput.trim() !== "") {
    const temperature = Number(row.temperatureInput);
    if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
      return "دما باید عددی بین ۰ و ۲ باشد.";
    }
  }
  if (row.maxOutputTokensInput.trim() !== "") {
    const tokens = Number(row.maxOutputTokensInput);
    if (!Number.isInteger(tokens) || tokens < 1 || tokens > 200000) {
      return "حداکثر توکن خروجی باید یک عدد صحیح بین ۱ تا ۲۰۰٬۰۰۰ باشد.";
    }
  }
  return null;
}

export default function PlatformAiModesPage() {
  const canManage = useCan()("ai.config.manage");
  const [modes, setModes] = useState<ModeDraft[]>([]);
  const [savedModes, setSavedModes] = useState<ModeRow[]>([]);
  const [availableAliases, setAvailableAliases] = useState<string[]>([]);
  const [defaultChatModel, setDefaultChatModel] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<AiRuntimeMode | null>(null);
  const [pageError, setPageError] = useState("");
  const [modeErrors, setModeErrors] = useState<Partial<Record<AiRuntimeMode, string>>>({});
  const [successMode, setSuccessMode] = useState<AiRuntimeMode | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const result = await api<ModesResponse>("/api/platform/ai/modes");
    if (result.ok) {
      const rows = result.data.modes ?? [];
      setSavedModes(rows);
      setModes(rows.map(toDraft));
      setAvailableAliases(result.data.availableModelAliases ?? []);
      setDefaultChatModel(result.data.defaultChatModel ?? "");
      setPageError("");
    } else {
      setPageError(modeError(result.data.error));
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function change(mode: AiRuntimeMode, patch: Partial<ModeDraft>) {
    setModes((current) => current.map((row) => row.mode === mode ? { ...row, ...patch } : row));
    setModeErrors((current) => ({ ...current, [mode]: "" }));
    setSuccessMode(null);
  }

  function isDirty(row: ModeDraft): boolean {
    const original = savedModes.find((entry) => entry.mode === row.mode);
    if (!original) return false;
    return row.modelAlias !== original.modelAlias ||
      row.isActive !== original.isActive ||
      row.temperatureInput !== (original.temperature === null ? "" : String(original.temperature)) ||
      row.maxOutputTokensInput !== (original.maxOutputTokens === null ? "" : String(original.maxOutputTokens));
  }

  async function save(row: ModeDraft) {
    const validation = validateDraft(row);
    if (validation) {
      setModeErrors((current) => ({ ...current, [row.mode]: validation }));
      return;
    }
    setSaving(row.mode);
    setPageError("");
    const result = await api<ModesResponse>("/api/platform/ai/modes", {
      method: "PUT",
      body: JSON.stringify({
        mode: row.mode,
        modelAlias: row.modelAlias.trim(),
        isActive: row.isActive,
        temperature: row.temperatureInput.trim() === "" ? null : Number(row.temperatureInput),
        maxOutputTokens: row.maxOutputTokensInput.trim() === "" ? null : Number(row.maxOutputTokensInput),
      }),
    });
    setSaving(null);
    if (!result.ok || !result.data.mode) {
      setModeErrors((current) => ({ ...current, [row.mode]: modeError(result.data.error) }));
      return;
    }
    const saved = result.data.mode;
    setSavedModes((current) => current.map((entry) => entry.mode === row.mode ? saved : entry));
    setModes((current) => current.map((entry) => entry.mode === row.mode ? toDraft(saved) : entry));
    setModeErrors((current) => ({ ...current, [row.mode]: "" }));
    setSuccessMode(row.mode);
  }

  function revert(key: AiRuntimeMode) {
    const original = savedModes.find((entry) => entry.mode === key);
    if (original) change(key, toDraft(original));
  }

  const activeCount = modes.filter((row) => row.isActive).length;

  return (
    <div className="min-w-0 space-y-4" dir="rtl">
      <div className="v19-command">
        <div className="v19-command-top">
          <div className="v19-command-title">
            <div className="flex flex-wrap items-center gap-2">
              <h1>حالت‌های اجرای دستیار هوش مصنوعی</h1>
              <V18Pill tone={activeCount > 0 ? "positive" : "warn"}>{formatPersianNumber(activeCount)} حالت فعال</V18Pill>
            </div>
            <p>برای هر حالت، مدل و تنظیمات پاسخ را مشخص کنید. تغییرات هر حالت جداگانه ذخیره می‌شود.</p>
          </div>
        </div>
        <div className="v19-command-bottom">
          <AiConsoleNav />
        </div>
      </div>
      <V18Alert tone="info" title="راهنما">
        نام مستعار مدل را از مدل‌های ثبت‌شده در دروازهٔ هوش مصنوعی انتخاب کنید. خالی گذاشتن آن یعنی استفاده از مدل پیش‌فرض دروازه.
        دما و سقف توکن در صورت خالی بودن از تنظیمات پیش‌فرض استفاده می‌کنند.
        مدیریت ارائه‌دهندگان، مسیریابی و محدودیت‌های دروازه در این صفحه انجام نمی‌شود.
      </V18Alert>
      {pageError ? <V18Alert tone="danger" title={pageError} /> : null}
      {loading ? (
        <V18Panel>
          <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال دریافت تنظیمات حالت‌های اجرا" className="space-y-2">
            {[0, 1, 2].map((item) => <V18Skeleton key={item} style={{ height: 120 }} />)}
          </div>
        </V18Panel>
      ) : modes.length === 0 ? (
        <V18Panel>
          <V18Alert tone="warn" title="تنظیمات حالت‌های اجرا در دسترس نیست" action={<V18Button variant="primary" onClick={() => void load()} className="platform-touch">تلاش دوباره</V18Button>} />
        </V18Panel>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {AI_CHAT_MODES.map((key) => {
            const row = modes.find((item) => item.mode === key);
            if (!row) return null;
            const busy = saving !== null;
            const dirty = isDirty(row);
            const alias = row.modelAlias.trim();
            const effectiveAlias = alias || defaultChatModel.trim();
            const unknownAlias = availableAliases.length > 0 && effectiveAlias !== "" && !availableAliases.includes(effectiveAlias);
            return (
              <V18Panel key={key} title={AI_MODE_LABELS[key]} description={AI_MODE_HINTS[key]} actions={<V18Pill tone={row.isActive ? "positive" : "neutral"}>{row.isActive ? "فعال" : "غیرفعال"}</V18Pill>}>
                <div className="mt-4 space-y-2">
                  <V18Field label="نام مستعار مدل در دروازهٔ هوش مصنوعی" htmlFor={`ai-mode-alias-${key}`} hint="در صورت خالی بودن، مدل پیش‌فرض دروازه استفاده می‌شود.">
                    <input
                      id={`ai-mode-alias-${key}`}
                      className="v18-input"
                      dir="ltr"
                      autoComplete="off"
                      list={"ai-mode-aliases-" + key}
                      value={row.modelAlias}
                      disabled={!canManage || busy}
                      onChange={(event) => change(key, { modelAlias: event.target.value })}
                      placeholder={defaultChatModel || "نام مستعار مدل"}
                    />
                    <datalist id={"ai-mode-aliases-" + key}>
                      {availableAliases.map((item) => <option key={item} value={item} />)}
                    </datalist>
                  </V18Field>
                  <div className="platform-box text-sm">
                    <span className="platform-muted">مدل مؤثر: </span>
                    <span dir="ltr" className="inline-block font-medium">{effectiveAlias || "تنظیم نشده"}</span>
                    {!alias ? <span className="platform-muted mr-2 text-xs">(پیش‌فرض)</span> : null}
                  </div>
                  {unknownAlias ? <p className="text-xs platform-warn-text" role="status">این نام مستعار در فهرست فعلی مدل‌های دروازه یافت نشد؛ قبل از استفاده، آن را بررسی کنید.</p> : null}
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <V18Field label="دما" htmlFor={`ai-mode-temperature-${key}`} hint="بین ۰ و ۲؛ خالی = پیش‌فرض">
                    <PersianNumberInput
                      id={`ai-mode-temperature-${key}`}
                      inputMode="decimal"
                      min="0"
                      max="2"
                      step="0.01"
                      className="v18-input"
                      dir="ltr"
                      value={row.temperatureInput}
                      disabled={!canManage || busy}
                      onChange={(event) => change(key, { temperatureInput: event.target.value })}
                      placeholder="پیش‌فرض"
                    />
                  </V18Field>
                  <V18Field label="حداکثر توکن خروجی" htmlFor={`ai-mode-tokens-${key}`} hint="عدد صحیح ۱ تا ۲۰۰٬۰۰۰؛ خالی = پیش‌فرض">
                    <PersianNumberInput
                      id={`ai-mode-tokens-${key}`}
                      inputMode="numeric"
                      min="1"
                      max="200000"
                      step="1"
                      className="v18-input"
                      dir="ltr"
                      value={row.maxOutputTokensInput}
                      disabled={!canManage || busy}
                      onChange={(event) => change(key, { maxOutputTokensInput: event.target.value })}
                      placeholder="پیش‌فرض"
                    />
                  </V18Field>
                </div>
                <details className="platform-box px-3 py-2">
                  <summary className="platform-summary text-xs">مشاهده جزئیات فنی حالت</summary>
                  <p className="platform-muted mt-2 text-xs">
                    دامنه راهنمای سیستمی:
                    <code dir="ltr" className="mr-2 inline-block">{row.promptScopeKey}</code>
                  </p>
                </details>
                {modeErrors[key] ? <div className="mt-3"><V18Alert tone="danger" title={modeErrors[key]} /></div> : null}
                {successMode === key && !dirty ? <div className="mt-3"><V18Alert tone="positive" title="تنظیمات این حالت با موفقیت ذخیره شد." /></div> : null}
                <div className="mt-4 flex flex-wrap items-center gap-3 pt-4" style={{ borderTop: "1px solid var(--v18-border)" }}>
                  <label className="platform-check-row text-sm">
                    <input
                      className="platform-check"
                      type="checkbox"
                      checked={row.isActive}
                      disabled={!canManage || busy}
                      onChange={(event) => change(key, { isActive: event.target.checked })}
                    />
                    فعال‌سازی حالت
                  </label>
                  <div className="flex-1" />
                  {dirty && <span className="text-xs platform-warn-text">تغییرات ذخیره‌نشده</span>}
                  {canManage && dirty ? <V18Button variant="ghost" className="platform-touch" disabled={busy} onClick={() => revert(key)}>انصراف</V18Button> : null}
                  {canManage ? (
                    <V18Button variant="primary" className="platform-touch" busy={saving === key} busyLabel="در حال ذخیره…" disabled={busy || !dirty} onClick={() => void save(row)}>
                      ذخیره تغییرات
                    </V18Button>
                  ) : null}
                </div>
              </V18Panel>
            );
          })}
        </div>
      )}
    </div>
  );
}
