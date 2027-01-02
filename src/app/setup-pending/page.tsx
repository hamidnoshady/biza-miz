import { redirect } from "next/navigation";
import { Building2Icon, LogOutIcon } from "lucide-react";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { isSetupComplete } from "@/lib/setup-state";
import { SetupPublicShell } from "@/app/setup/public-shell";
import { LinkButton } from "@/app/setup/ui";

export const metadata = {
  title: "در انتظار تکمیل راه‌اندازی",
  robots: { index: false, follow: false },
};

/**
 * Issue #1580 / #1581 — the narrow landing page for an invited member whose
 * new business has not finished the first-run wizard yet. `/setup` is
 * owner/manager-only, so sending staff there would be a redirect loop; the
 * dashboard and other operational screens are off-limits until the owner
 * finishes setup. The one action explicitly switches accounts: `/login` alone
 * would bounce a live session straight back to `/dashboard` and loop here.
 */
export default async function SetupPendingPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  if (!access?.isActive) redirect("/login");
  if (await isSetupComplete(session.businessId)) redirect("/dashboard");
  if (access.permissions.has("settings.manage")) redirect("/setup");

  return (
    <SetupPublicShell badge="راه‌اندازی فضای کار">
      <div className="space-y-4 text-center">
        <span
          className="mx-auto flex size-12 items-center justify-center rounded-lg border border-border bg-muted text-primary"
          aria-hidden="true"
        >
          <Building2Icon size={22} />
        </span>
        <h1 className="text-xl font-bold text-foreground">
          فضای کار در حال راه‌اندازی است
        </h1>
        <p className="text-sm leading-6 text-muted-foreground">
          عضویت شما ثبت شده است، اما مدیر کسب‌وکار هنوز راه‌اندازی اولیه را کامل
          نکرده است. پس از تکمیل راه‌اندازی می‌توانید وارد میز کار شوید.
        </p>
        <p className="text-xs leading-5 text-muted-foreground">
          پس از تکمیل راه‌اندازی، از همین حساب وارد می‌شوید.
        </p>
        <LinkButton href="/login?changeAccount=1" className="w-full gap-2">
          <LogOutIcon size={16} aria-hidden="true" />
          خروج و ورود با حساب دیگر
        </LinkButton>
      </div>
    </SetupPublicShell>
  );
}
