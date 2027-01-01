"use client";

import { SetupDataSkeleton } from "../ui";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toPersianDigits } from "@/lib/digits";
import { roleLabel } from "@/lib/role-labels";
import type { StaffRoleCatalog } from "@/lib/staff-roles";
import type { Role } from "@/lib/auth-edge";
import {
  api,
  ErrorBox,
  errorMessage,
  Field,
  InfoBox,
  inputClass,
  PrimaryButton,
  StepShell,
} from "../ui";
import { nextPath } from "../steps";
import { useSetupIndustry } from "../industry-context";
import { SetupInlineAssistant } from "../setup-inline-assistant";
import type { SetupFieldMeta } from "@/lib/setup-fields";

interface UserRow {
  id: string;
  role: string;
  full_name: string;
  phone: string | null;
  is_active: boolean;
  status: string;
}

interface InvitationRow {
  id: string;
  fullName: string;
  role: string;
  maskedPhone: string;
  status:
    | "pending"
    | "sent"
    | "delivery_failed"
    | "accepted"
    | "active"
    | "expired"
    | "revoked";
  deliveryError: string | null;
  expiresAt: string;
}

interface InviteResponse {
  error?: string;
  ok?: boolean;
  invitationId?: string;
  status?: InvitationRow["status"];
  maskedPhone?: string;
  ttlMinutes?: number;
  delivery?: { outcome: string; error?: string };
}

const STATUS_LABELS: Record<InvitationRow["status"], string> = {
  pending: "در انتظار ارسال",
  sent: "ارسال‌شده",
  delivery_failed: "ارسال‌ناموفق",
  accepted: "پذیرفته‌شده",
  active: "فعال",
  expired: "منقضی‌شده",
  revoked: "لغوشده",
};

function deliveryNotice(res: InviteResponse): string {
  if (res.delivery?.outcome === "sent") {
    return `دعوت پیامکی برای ${res.maskedPhone ?? "شمارهٔ ثبت‌شده"} ارسال شد. لینک تا ${toPersianDigits(
      res.ttlMinutes ?? 15,
    )} دقیقه معتبر است.`;
  }
  if (res.delivery?.outcome === "sms_not_configured") {
    return "سامانهٔ پیامک هنوز تنظیم نشده است؛ دعوت به‌صورت «در انتظار ارسال» ذخیره شد. پس از تنظیم پیامک، از فهرست پایین «ارسال دوباره» را بزنید.";
  }
  if (res.delivery?.outcome === "delivery_failed") {
    return "ارسال پیامک ناموفق بود؛ دعوت در انتظار باقی ماند و می‌توانید دوباره ارسال کنید.";
  }
  return "دعوت ذخیره شد.";
}

export default function UsersStep() {
  const router = useRouter();
  const industry = useSetupIndustry();
  const [users, setUsers] = useState<UserRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [catalog, setCatalog] = useState<StaffRoleCatalog | null>(null);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [smsReady, setSmsReady] = useState(true);
  const [role, setRole] = useState<Role>("manager");
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [locationId, setLocationId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [fieldMeta, setFieldMeta] = useState<Record<string, SetupFieldMeta>>({});

  const load = useCallback(() => {
    api<{
      users: UserRow[];
      invitations: InvitationRow[];
      catalog: StaffRoleCatalog;
      locations: { id: string; name: string }[];
      sms: { ready: boolean };
    }>("/api/setup/users")
      .then(({ data }) => {
        if (data.users) setUsers(data.users);
        if (data.invitations) setInvitations(data.invitations);
        if (data.locations) setLocations(data.locations);
        if (data.catalog) {
          setCatalog(data.catalog);
          setRole((current) =>
            data.catalog.allowedRoles.includes(current)
              ? current
              : data.catalog.defaultRole,
          );
        }
        if (data.sms) setSmsReady(Boolean(data.sms.ready));
      })
      .finally(() => setLoaded(true));
  }, []);
  useEffect(load, [load]);

  const allowedRoles = useMemo(() => catalog?.allowedRoles ?? [], [catalog]);

  async function addInvitation(): Promise<boolean> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { ok, data, status } = await api<InviteResponse>("/api/setup/users", {
        method: "POST",
        body: JSON.stringify({
          role,
          fullName,
          phone,
          ...(locationId ? { locationId } : {}),
        }),
      });
      if (!ok) {
        const message =
          data.error === "invitation_already_pending"
            ? "برای این شماره یک دعوت در انتظار وجود دارد؛ از فهرست پایین «ارسال دوباره» را بزنید."
            : data.error === "phone_taken"
              ? "این شمارهٔ موبایل از قبل به یک کاربر این کسب‌وکار متصل است."
              : data.error === "role_not_available_for_industry"
                ? "این نقش برای نوع کسب‌وکار شما در دسترس نیست."
                : errorMessage(data.error, undefined, status);
        setError(message);
        return false;
      }
      setNotice(deliveryNotice(data));
      return true;
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await addInvitation();
    if (!ok) return;
    setFullName("");
    setPhone("");
    setLocationId("");
    load();
  }

  async function saveAndContinue(): Promise<boolean> {
    const ok = await addInvitation();
    if (!ok) return false;
    router.push(nextPath("users"));
    return true;
  }

  async function resend(id: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { ok, data, status } = await api<InviteResponse>(
        `/api/setup/invitations/${id}`,
        { method: "POST" },
      );
      if (!ok) {
        setError(errorMessage(data.error, undefined, status));
        return;
      }
      setNotice(deliveryNotice(data));
      load();
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const { ok, data, status } = await api<{ error?: string }>(
        `/api/setup/invitations/${id}`,
        { method: "DELETE" },
      );
      if (!ok) {
        setError(errorMessage(data.error, undefined, status));
        return;
      }
      setNotice("دعوت لغو شد و لینک قبلی دیگر کار نمی‌کند.");
      load();
    } finally {
      setBusy(false);
    }
  }

  function applyAssistantPatch(
    fields: Record<string, unknown>,
    meta: Record<string, SetupFieldMeta>,
  ) {
    if (
      typeof fields.role === "string" &&
      allowedRoles.includes(fields.role as Role)
    ) {
      setRole(fields.role as Role);
    }
    if ("fullName" in fields) setFullName(String(fields.fullName ?? ""));
    if ("phone" in fields) setPhone(String(fields.phone ?? ""));
    setFieldMeta((current) => ({ ...current, ...meta }));
  }

  if (!loaded) return <SetupDataSkeleton rows={4} />;

  return (
    <StepShell
      step="users"
      description="کاربران را با شمارهٔ موبایل دعوت کنید. لینک دعوت کوتاه‌مدت و یک‌بارمصرف با پیامک ارسال می‌شود؛ عضو پس از تأیید شماره، پین یا گذرواژهٔ خودش را تعیین می‌کند. این مرحله اختیاری است و می‌توانید بعداً آن را کامل کنید."
      showSkip
      showNext
    >
      <div className="grid gap-8 lg:grid-cols-2">
        <form onSubmit={submit}>
          <ErrorBox>{error}</ErrorBox>
          {notice ? <InfoBox>{notice}</InfoBox> : null}
          {!smsReady ? (
            <InfoBox>
              سامانهٔ پیامک هنوز تنظیم نشده است. می‌توانید دعوت‌ها را ذخیره کنید؛
              وضعیت آن‌ها «در انتظار ارسال» می‌ماند و پس از تنظیم پیامک قابل ارسال
              دوباره هستند.
            </InfoBox>
          ) : null}
          {catalog?.unknownIndustry ? (
            <InfoBox>
              نوع کسب‌وکار مشخص نیست؛ فقط نقش‌های مدیریتی و مالی نمایش داده
              می‌شوند.
            </InfoBox>
          ) : null}
          <Field label="نقش *">
            <div data-setup-field="role" data-provenance={fieldMeta.role?.source}>
              <select
                className={inputClass}
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
              >
                {(catalog?.groups ?? []).map((group) => (
                  <optgroup key={group.id} label={group.label}>
                    {group.roles.map((option) => (
                      <option key={option.role} value={option.role}>
                        {option.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            {catalog?.presets?.length ? (
              <span className="mt-2 flex flex-wrap gap-2">
                {catalog.presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className="rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted"
                    onClick={() => setRole(preset.roles[0] as Role)}
                  >
                    {preset.label}
                  </button>
                ))}
              </span>
            ) : null}
          </Field>
          <Field label="نام و نام خانوادگی *">
            <input
              className={inputClass}
              data-setup-field="fullName"
              data-provenance={fieldMeta.fullName?.source}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              required
            />
          </Field>
          <Field
            label="شمارهٔ موبایل *"
            hint="دعوت با پیامک به همین شماره ارسال می‌شود و عضو با کد تأیید مالکیت آن را اثبات می‌کند."
          >
            <input
              className={inputClass}
              data-setup-field="phone"
              data-provenance={fieldMeta.phone?.source}
              dir="ltr"
              inputMode="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="09121234567"
              required
            />
          </Field>
          {locations.length > 1 ? (
            <Field label="شعبه (اختیاری)" hint="اگر انتخاب نشود، شعبهٔ پیش‌فرض استفاده می‌شود.">
              <select
                className={inputClass}
                value={locationId}
                onChange={(e) => setLocationId(e.target.value)}
              >
                <option value="">شعبهٔ پیش‌فرض</option>
                {locations.map((loc) => (
                  <option key={loc.id} value={loc.id}>
                    {loc.name}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
          <div className="mt-4">
            <PrimaryButton
              disabled={busy || !fullName.trim() || !phone.trim() || !role}
            >
              ثبت و ارسال دعوت پیامکی
            </PrimaryButton>
          </div>
        </form>

        <div className="space-y-6">
          <div>
            <p className="mb-2 text-sm font-medium text-foreground">
              کاربران فعلی ({toPersianDigits(users.length)})
            </p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {users.map((u) => (
                <li
                  key={u.id}
                  className="flex items-center justify-between px-4 py-2.5 text-sm"
                >
                  <span>
                    <span className="font-medium">{u.full_name}</span>
                    <span className="ms-2 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                      {roleLabel(u.role as Role)}
                    </span>
                  </span>
                  <span className="text-xs text-muted-foreground" dir="ltr">
                    {u.phone ?? ""}
                  </span>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="mb-2 text-sm font-medium text-foreground">
              دعوت‌های پیامکی ({toPersianDigits(invitations.length)})
            </p>
            {invitations.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
                هنوز دعوتی ثبت نشده است.
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-lg border border-border">
                {invitations.map((inv) => {
                  const canAct =
                    inv.status === "pending" ||
                    inv.status === "sent" ||
                    inv.status === "delivery_failed" ||
                    inv.status === "expired";
                  return (
                    <li key={inv.id} className="space-y-2 px-4 py-3 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span>
                          <span className="font-medium">{inv.fullName}</span>
                          <span className="ms-2 rounded bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                            {roleLabel(inv.role as Role)}
                          </span>
                        </span>
                        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">
                          {STATUS_LABELS[inv.status]}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground" dir="ltr">
                          {inv.maskedPhone}
                        </span>
                        {canAct ? (
                          <span className="flex gap-2 text-xs">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => resend(inv.id)}
                              className="text-primary underline-offset-4 hover:underline disabled:opacity-50"
                            >
                              ارسال دوباره
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => revoke(inv.id)}
                              className="text-destructive underline-offset-4 hover:underline disabled:opacity-50"
                            >
                              لغو
                            </button>
                          </span>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
      <SetupInlineAssistant
        step="users"
        values={{ role, fullName, phone }}
        fieldMeta={fieldMeta}
        onApplyPatch={applyAssistantPatch}
        onConfirmedSave={saveAndContinue}
        canSave={!busy}
        saveLabel="تأیید، ثبت دعوت و ادامه"
        schemaContext={{ industry }}
      />
    </StepShell>
  );
}
