"use client";

import { useState } from "react";
import { MediaPickerDialog, type PickedMedia } from "@/app/dashboard/media/media-picker";
import { api } from "@/app/dashboard/ui";
import { V18Button, V18Panel } from "@/app/dashboard/v18/v18-ui";
import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import { EVIDENCE_LIMIT } from "@/lib/journal-evidence";
import { toPersianDigits } from "@/lib/digits";

export type DraftFile = PickedMedia;
type Link = { id: string; assetId: string; title: string; mimeType: string; fileName: string };
type Access = { canUpload: boolean; disabled: boolean };

function ChooseFiles({ canUpload, disabled, existing, onAdd }: Access & {
  existing: string[];
  onAdd: (files: DraftFile[]) => void;
}) {
  const [kind, setKind] = useState<"image" | "document" | null>(null);
  const remaining = EVIDENCE_LIMIT - existing.length;
  if (remaining <= 0) return <p>ظرفیت پیوست‌ها تکمیل شده است.</p>;
  return (
    <div className="flex flex-wrap gap-2">
      <V18Button disabled={disabled} onClick={() => setKind("document")}>افزودن فایل</V18Button>
      <V18Button disabled={disabled} onClick={() => setKind("image")}>افزودن تصویر</V18Button>
      {kind && !disabled ? (
        <MediaPickerDialog
          title={canUpload ? "انتخاب یا بارگذاری پیوست" : "انتخاب پیوست از کتابخانه"}
          kind={kind}
          canUpload={canUpload}
          multiple
          maxSelect={remaining}
          onClose={() => setKind(null)}
          onPickMultiple={(picked) => {
            setKind(null);
            const seen = new Set(existing);
            const fresh = picked.filter(({ id }) => {
              if (seen.has(id)) return false;
              seen.add(id);
              return true;
            });
            if (fresh.length) onAdd(fresh);
          }}
        />
      ) : null}
    </div>
  );
}

// The draft POST owns the association. Until it succeeds these are only library selections.
export function NewDraftEvidence({ files, onChange, ...access }: Access & {
  files: DraftFile[];
  onChange: (files: DraftFile[]) => void;
}) {
  return (
    <section dir="rtl" aria-label="پیوست‌های سند جدید">
      <V18Panel title="پیوست‌های سند" description="فایل‌ها هنگام ثبت پیش‌نویس به سند پیوند می‌خورند. حذف پیوند، فایل کتابخانه را پاک نمی‌کند.">
        <ChooseFiles {...access} existing={files.map(f => f.id)} onAdd={added => onChange([...files, ...added])} />
        {files.map(file => (
          <div key={file.id} className="flex flex-wrap items-center gap-3 py-2">
            <a className="min-w-0 break-all underline" href={`/api/media/${encodeURIComponent(file.id)}/file`} target="_blank" rel="noopener noreferrer"><bdi>{file.fileName}</bdi></a>
            <V18Button variant="ghost" disabled={access.disabled} aria-label={`حذف پیوند ${file.fileName}`}
              onClick={() => onChange(files.filter(f => f.id !== file.id))}>حذف پیوند</V18Button>
          </div>
        ))}
      </V18Panel>
    </section>
  );
}

// Keep server links (not media IDs) as the only file handles on the review card.
export function DraftEvidence({ draftId, editable, canUpload, disabled }: Access & {
  draftId: string;
  editable: boolean;
}) {
  const url = `/api/ledger/evidence/draft/${encodeURIComponent(draftId)}`;
  const [items, setItems] = useState<Link[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function refresh(mutation?: { method: "POST" | "DELETE"; suffix?: string; body?: string }) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      if (mutation) {
        const { suffix, ...init } = mutation;
        const result = await api(url + (suffix ?? ""), init);
        if (!result.ok) setError("تغییر پیوست‌ها تأیید نشد. فهرست را بررسی کنید.");
      }
      const result = await api<{ items: Link[] }>(url, { cache: "no-store" });
      if (!result.ok || !Array.isArray(result.data?.items)) throw new Error();
      setItems(result.data.items);
    } catch {
      setItems(null);
      setError("دریافت پیوست‌ها ممکن نشد. دسترسی و اتصال را بررسی کنید.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section dir="rtl" aria-label="پیوست‌های پیش‌نویس" aria-busy={pending} className="mt-3">
      <V18Panel title="پیوست‌های پیش‌نویس" actions={
        <V18Button disabled={disabled || pending} onClick={() => void refresh()}>
          {items ? "بازخوانی پیوست‌ها" : error ? "تلاش دوباره" : "مشاهده پیوست‌ها"}
        </V18Button>
      }>
        {error ? <p role="alert">{error}</p> : null}
        {pending ? <V18Skeleton className="h-10" /> : items ? (
          <>
            <p role="status">{items.length ? `${toPersianDigits(items.length)} پیوست` : "پیوستی ثبت نشده است."}</p>
            {items.map(item => {
              const href = `${url}?file=${encodeURIComponent(item.id)}`;
              const preview = /^(image\/(jpeg|png|webp)|application\/pdf)$/.test(item.mimeType);
              return (
                <div key={item.id} className="flex flex-wrap items-center gap-3 py-2">
                  <bdi className="min-w-0 break-all">{item.title}</bdi>
                  {preview ? <a className="inline-flex min-h-11 items-center underline" href={href} target="_blank" rel="noopener noreferrer" aria-label={`نمایش ${item.title}`}>نمایش</a> : null}
                  <a className="inline-flex min-h-11 items-center underline" href={`${href}&download=1`} download aria-label={`دریافت ${item.title}`}>دریافت</a>
                  {editable ? <V18Button variant="ghost" disabled={disabled} aria-label={`حذف پیوند ${item.title}`}
                    onClick={() => void refresh({ method: "DELETE", suffix: `?link=${encodeURIComponent(item.id)}` })}>حذف پیوند</V18Button> : null}
                </div>
              );
            })}
            {editable ? <ChooseFiles canUpload={canUpload} disabled={disabled} existing={items.map(i => i.assetId)}
              onAdd={files => void refresh({ method: "POST", body: JSON.stringify({ files: files.map(f => ({ assetId: f.id })) }) })} /> : null}
          </>
        ) : null}
      </V18Panel>
    </section>
  );
}
