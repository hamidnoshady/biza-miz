import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { safeLoginNextPath } from "@/lib/login-contract";
import { cardClass } from "@/app/dashboard/page-chrome";
import { BranchChoice } from "./branch-choice";

export const dynamic = "force-dynamic";

/**
 * Issue #1573 — the post-login branch step.
 *
 * Every tenant sign-in door lands here with the session already minted. A
 * single reachable branch continues straight through; several branches either
 * reuse the member's remembered choice (validated against the live access set)
 * or ask once. A paired Hybrid / Full-Offline site answers with its one pinned
 * branch and also continues, so the desktop never shows a choice it cannot
 * honour.
 */
export default async function SelectBranchPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");
  const params = await searchParams;
  const requested = typeof params.next === "string" ? params.next : null;
  const safe = safeLoginNextPath(requested, "/dashboard");
  // Never send the member back into this step — that is a loop, not a target.
  const next =
    safe === "/select-branch" || safe.startsWith("/select-branch?") || safe.startsWith("/select-branch/")
      ? "/dashboard"
      : safe;
  return (
    <main className="flex min-h-screen items-center justify-center p-4" dir="rtl">
      <div className={`w-full max-w-sm ${cardClass} p-8`}>
        <BranchChoice account={`${session.businessId}:${session.sub}`} next={next} />
      </div>
    </main>
  );
}
