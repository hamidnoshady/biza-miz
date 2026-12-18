"use client";

/**
 * «تنظیمات نوشتن با هوش مصنوعی» — the product-level AI writing rules from
 * `docs/design/bizamiz-products-new-v20.html`, in the shared left-edge
 * offcanvas (`V18SlideOver`).
 *
 * The rules belong to this device and are saved separately from the product
 * form and its drafts; they shape the instruction the existing describe
 * endpoint receives when the owner presses «نوشتن با هوش مصنوعی».
 */
import { useEffect, useState } from "react";
import { SaveIcon, SettingsIcon } from "lucide-react";
import { V18SlideOver } from "../../v18/v18-ui";
import {
  AI_AUDIENCE_OPTIONS,
  AI_CTA_OPTIONS,
  AI_EMOJI_OPTIONS,
  AI_LANGUAGE_OPTIONS,
  AI_LENGTH_OPTIONS,
  AI_TONE_OPTIONS,
  DEFAULT_AI_WRITING_SETTINGS,
  describeAiWritingSettings,
  type AiWritingSettings,
} from "./ai-settings";
import styles from "./products-v20.module.css";

export function AiSettingsDrawer({
  open,
  onClose,
  settings,
  saved,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  settings: AiWritingSettings;
  saved: boolean;
  onSave: (next: AiWritingSettings) => void;
}) {
  const [draft, setDraft] = useState<AiWritingSettings>(settings);

  // Every open starts from the saved rules; cancelling never leaves edits behind.
  useEffect(() => {
    if (open) setDraft(settings);
  }, [open, settings]);

  const set = <K extends keyof AiWritingSettings>(key: K, value: AiWritingSettings[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const select = (
    key: keyof AiWritingSettings,
    label: string,
    options: readonly string[],
    allowEmpty = false,
    emptyLabel = "انتخاب کنید…",
  ) => (
    <label className={styles.field}>
      <span className={styles.fieldLabel}>{label}</span>
      <select
        className={styles.input}
        value={draft[key]}
        onChange={(event) => set(key, event.target.value)}
        aria-label={label}
      >
        {allowEmpty ? <option value="">{emptyLabel}</option> : null}
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      width="sm"
      eyebrow="تنظیمات محصول"
      title="تنظیمات نوشتن با هوش مصنوعی"
      description="این‌ها قواعد ثابت نوشتن توضیحات‌اند. یک بار اینجا تنظیم کنید تا دکمهٔ «نوشتن با هوش مصنوعی» و همهٔ محصول‌های بعدی از همین‌ها استفاده کنند."
      footer={
        <div className={styles.drawerFootRow}>
          <button type="button" className={`${styles.btn} ${styles.btnGhost}`} onClick={onClose}>
            انصراف
          </button>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            onClick={() => onSave(draft)}
          >
            <SaveIcon size={15} aria-hidden="true" />
            ذخیرهٔ تنظیمات
          </button>
        </div>
      }
    >
      <div className={styles.root}>
        <p className={styles.aiCurrent} id="aiSettingsCurrent">
          {saved
            ? `تنظیمات ذخیره‌شده: ${describeAiWritingSettings(settings)}`
            : "هنوز تنظیمی ذخیره نشده؛ متن‌ها با تنظیمات پیش‌فرض نوشته می‌شوند."}
        </p>
        <div className={styles.grid2}>
          <label className={`${styles.field} ${styles.span2}`}>
            <span className={styles.fieldLabel}>دستور برای هوش مصنوعی (اختیاری)</span>
            <input
              className={styles.input}
              maxLength={200}
              placeholder="مثلاً لحن رسمی یا برای خریدار عمده"
              value={draft.instruction}
              onChange={(event) => set("instruction", event.target.value)}
              aria-label="دستور برای هوش مصنوعی (اختیاری)"
            />
            <span className={styles.fieldHint}>
              همین دستور به هوش مصنوعی داده می‌شود تا توضیح کوتاه و کامل را بنویسد. هر وقت دستور دیگری خواستید اینجا عوضش کنید.
            </span>
          </label>
          {select("tone", "لحن نوشتن", AI_TONE_OPTIONS, true)}
          {select("audience", "مخاطب هدف", AI_AUDIENCE_OPTIONS, true)}
          {select("length", "طول توضیح کامل", AI_LENGTH_OPTIONS, true)}
          {select("language", "زبان خروجی", AI_LANGUAGE_OPTIONS)}
          {select("emoji", "شکل نوشتن", AI_EMOJI_OPTIONS)}
          {select("cta", "دعوت به خرید در پایان", AI_CTA_OPTIONS)}
          <label className={`${styles.field} ${styles.span2}`}>
            <span className={styles.fieldLabel}>قواعد اختصاصی برند</span>
            <textarea
              className={styles.input}
              rows={3}
              maxLength={400}
              placeholder="مثلاً قیمت ننویس، از واژه‌های اغراق‌آمیز استفاده نکن، همیشه به ضمانت اصالت کالا اشاره کن"
              value={draft.rules}
              onChange={(event) => set("rules", event.target.value)}
              aria-label="قواعد اختصاصی برند"
            />
            <span className={styles.fieldHint}>این قواعد روی همهٔ توضیحاتی که با هوش مصنوعی نوشته می‌شوند اعمال می‌شوند.</span>
          </label>
        </div>
        <div className={styles.drawerNote}>
          <SettingsIcon size={14} aria-hidden="true" />
          <span>
            <b>جدا از فرم محصول:</b> تغییرهای این پنل فقط با «ذخیرهٔ تنظیمات» ثبت می‌شوند و پیش‌نویس‌های محصول را عوض نمی‌کنند.
          </span>
        </div>
      </div>
    </V18SlideOver>
  );
}

export { DEFAULT_AI_WRITING_SETTINGS };
