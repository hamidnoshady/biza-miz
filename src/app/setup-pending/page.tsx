import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { memberAccessFor } from "@/lib/member-access";
import { isSetupComplete } from "@/lib/setup-state";

export const metadata = {
  title: "در انتظار تکمیل راه‌اندازی",
  robots: { index: false, follow: false },
};

/**
 * Issue #1580 / #1581 — the narrow landing page for an invited member whose
 * new business has not finished the first-run wizard yet. `/setup` is
 * owner/manager-only, so sending staff there would be a redirect loop; the
 * dashboard and other operational screens are off-limits until the owner
 * finishes setup. This page grants no workspace data and lets the member wait
 * or return to sign-in.
 */
export default async function SetupPendingPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const access = await memberAccessFor(session);
  if (!access?.isActive) redirect("/login");
  if (await isSetupComplete(session.businessId)) redirect("/dashboard");
  if (access.permissions.has("settings.manage")) redirect("/setup");

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-6 text-center">
        <h1 className="text-xl font-bold text-foreground">
          فضای کار در حال راه‌اندازی است
        </h1>
        <p className="text-sm leading-6 text-muted-foreground">
          عضویت شما ثبت شده است، اما مدیر کسب‌وکار هنوز راه‌اندازی اولیه را کامل
          نکرده است. پس از تکمیل راه‌اندازی می‌توانید وارد میز کار شوید.
        </p>
        <p className="text-xs text-muted-foreground">
          این صفحه هیچ اطلاعاتی از کسب‌وکار نمایش نمی‌دهد.
        </p>
        <Link
          href="/login"
          className="inline-flex h-10 items-center justify-center rounded-lg border border-border px-4 text-sm font-medium text-foreground hover:bg-muted"
        >
          بازگشت به صفحهٔ ورود
        </Link>
      </div>
    </main>
  );
}
