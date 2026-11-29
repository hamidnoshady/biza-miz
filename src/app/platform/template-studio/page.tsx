"use client";

/**
 * Superadmin Template Studio — review + simulation surface (issue #1590 / ESH-233).
 *
 * This wave exposes the **governance** half of the Studio over the canonical
 * typed catalog: per-template publish validation, requirement/measurement
 * disclosure, and the synthetic targeting matrix (solo/small/large × industry ×
 * restricted role × no-messaging × no-customers × disabled app).
 *
 * It is deliberately a *review* surface, not a fake builder: the catalog lives
 * in typed code today, so there is no create/publish persistence here and no
 * button that pretends to. Simulation writes nothing, sends nothing and never
 * touches tenant data. The next wave adds the persisted draft/version/publish
 * flow behind the same validation contract.
 */
import { useMemo, useState } from "react";
import { Card, Button } from "../ui";
import { PLAYBOOK_CATALOG } from "@/lib/playbooks/catalog";
import { simulateTemplate, validateForPublish, standardScenarios } from "@/lib/playbooks/studio";
import { toPersianDigits } from "@/lib/digits";

export default function TemplateStudioPage() {
  const [selected, setSelected] = useState<string>(PLAYBOOK_CATALOG[0]?.key ?? "");
  const template = PLAYBOOK_CATALOG.find((t) => t.key === selected) ?? PLAYBOOK_CATALOG[0];
  const problems = useMemo(() => (template ? validateForPublish(template) : []), [template]);
  const rows = useMemo(() => (template ? simulateTemplate(template, standardScenarios()) : []), [template]);
  const ready = rows.filter((r) => r.launchable).length;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">استودیوی قالب‌های آماده</h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
          بازبینی، اعتبارسنجی و شبیه‌سازی قالب‌های CRM و Growth روی سناریوهای مصنوعی. شبیه‌سازی هیچ
          داده‌ای نمی‌نویسد و هیچ پیامی نمی‌فرستد. ویرایش/انتشار نسخه‌دار در گام بعدی روی همین قرارداد
          اضافه می‌شود؛ این صفحه ادعای انتشار نمی‌کند.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <Card>
          <h2 className="px-1 pb-2 text-sm font-semibold">کاتالوگ ({toPersianDigits(PLAYBOOK_CATALOG.length)})</h2>
          <ul className="max-h-[70vh] space-y-1 overflow-y-auto" aria-label="فهرست قالب‌ها">
            {PLAYBOOK_CATALOG.map((t) => (
              <li key={t.key}>
                <button
                  type="button"
                  onClick={() => setSelected(t.key)}
                  aria-pressed={t.key === selected}
                  className={`w-full rounded-lg px-2.5 py-2 text-start text-sm transition-colors ${
                    t.key === selected ? "bg-amber-100 text-amber-950 dark:bg-amber-500/20 dark:text-amber-200" : "hover:bg-muted"
                  }`}
                >
                  <span className="block font-medium">{t.localized.titleFa}</span>
                  <span className="block text-xs text-muted-foreground" dir="ltr">{t.key} · v{t.version} · {t.owningApp}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>

        {template ? (
          <div className="space-y-4">
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold">{template.localized.titleFa}</h2>
                  <p className="mt-1 text-sm text-muted-foreground">{template.localized.summaryFa}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${problems.length === 0 ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200" : "bg-destructive/10 text-destructive"}`}>
                  {problems.length === 0 ? "قابل انتشار" : "نیازمند اصلاح"}
                </span>
              </div>

              <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                <div><dt className="text-muted-foreground">وضعیت انتشار</dt><dd>{template.publicationState}</dd></div>
                <div><dt className="text-muted-foreground">دسترس‌پذیری پایه</dt><dd>{template.availability}</dd></div>
                <div><dt className="text-muted-foreground">مجری</dt><dd dir="ltr">{template.executionBinding.executor} · {template.executionBinding.action}</dd></div>
                <div><dt className="text-muted-foreground">تأیید لازم</dt><dd>{template.executionBinding.requiresApproval ? "بله" : "خیر"}</dd></div>
                <div><dt className="text-muted-foreground">مجوز اجرا</dt><dd dir="ltr">{template.launchPermission}</dd></div>
                <div><dt className="text-muted-foreground">زمان راه‌اندازی</dt><dd>{template.setupMinutes === null ? "نامشخص" : `${toPersianDigits(template.setupMinutes)} دقیقه`}</dd></div>
              </dl>

              {problems.length > 0 ? (
                <ul className="mt-3 space-y-1 text-xs text-destructive" role="alert">
                  {problems.map((p, i) => <li key={i}>{p.messageFa}</li>)}
                </ul>
              ) : null}

              <div className="mt-4 flex flex-wrap gap-2">
                <Button type="button" variant="ghost" disabled title="در گام بعدی: ویرایش نسخه‌دار">ویرایش (به‌زودی)</Button>
                <Button type="button" variant="ghost" disabled title="در گام بعدی: پیش‌نویس/انتشار">انتشار نسخه (به‌زودی)</Button>
              </div>
            </Card>

            <Card>
              <h3 className="text-sm font-semibold">شبیه‌سازی هدف‌گیری (بدون نوشتن داده)</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {toPersianDigits(rows.length)} سناریو · {toPersianDigits(ready)} قابل اجرا
              </p>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[36rem] text-start text-xs">
                  <thead>
                    <tr className="border-b border-border/80 text-muted-foreground">
                      <th className="px-2 py-1.5 text-start font-medium">سناریو</th>
                      <th className="px-2 py-1.5 text-start font-medium">وضعیت</th>
                      <th className="px-2 py-1.5 text-start font-medium">قابل مشاهده</th>
                      <th className="px-2 py-1.5 text-start font-medium">قابل اجرا</th>
                      <th className="px-2 py-1.5 text-start font-medium">دلایل</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.scenarioId} className="border-b border-border/60">
                        <td className="px-2 py-1.5">{r.labelFa}</td>
                        <td className="px-2 py-1.5">{r.state}</td>
                        <td className="px-2 py-1.5">{r.visible ? "بله" : "خیر"}</td>
                        <td className="px-2 py-1.5">{r.launchable ? "بله" : "خیر"}</td>
                        <td className="px-2 py-1.5 text-muted-foreground" dir="ltr">{r.reasonsFa.join(", ") || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card>
              <h3 className="text-sm font-semibold">سنجه‌ها</h3>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {template.measurement.map((m) => (
                  <li key={m.key}>
                    <span className="font-medium text-foreground">{m.labelFa}</span> — {m.definitionFa}
                    {m.revenueClass ? ` (${m.revenueClass})` : ""}
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        ) : null}
      </div>
    </div>
  );
}
