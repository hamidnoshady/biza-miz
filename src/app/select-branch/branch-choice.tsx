"use client";

/**
 * Issue #1573 — the post-login branch step's client half.
 *
 * The server already validated the session and `next`; this component reads
 * the live branch list from `/api/locations/active` and either continues
 * straight in (one branch), reuses the remembered branch (when it is still in
 * the live list), shows the picker, or explains why there is no usable branch.
 * Nothing here is an authority: `/api/auth/switch-location` re-checks the
 * membership, branch assignment, open shift and site pairing on every move.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { branchColorStyle } from "@/lib/branch-color";
import {
  forgetRememberedBranch,
  planPostLoginBranch,
  readRememberedBranch,
  rememberBranch,
} from "@/lib/branch-preference";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

interface Branch {
  id: string;
  name: string;
  color: string;
}

interface ActiveResponse {
  active: Branch | null;
  locations: Branch[];
  canSwitch?: boolean;
  sitePinned?: boolean;
  siteBranchError?: string | null;
}

interface BaseView {
  locations: Branch[];
  active: Branch | null;
  sitePinned: boolean;
}

type BlockReason =
  | "no_accessible_branch"
  | "branch_unresolved"
  | "branch_not_local"
  | "branch_not_accessible";

type View =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "blocked"; reason: BlockReason }
  | ({ phase: "choosing"; error: string | null } & BaseView)
  | ({ phase: "switching"; switchingId: string; error: string | null } & BaseView);

const BLOCKED_MESSAGES: Record<BlockReason, string> = {
  no_accessible_branch: "برای این حساب هیچ شعبهٔ فعالی در دسترس نیست. با مدیر کسب‌وکار تماس بگیرید.",
  branch_unresolved: "شعبهٔ اتصال این دستگاه مشخص نیست. دستگاه را دوباره به کسب‌وکار متصل کنید.",
  branch_not_local: "شعبهٔ اتصال این دستگاه فعال نیست یا روی این نصب پیدا نشد. دستگاه را دوباره متصل کنید.",
  branch_not_accessible:
    "شما به شعبه‌ای که این دستگاه به آن متصل است دسترسی ندارید. از مدیر بخواهید دسترسی را اصلاح کند.",
};

const SWITCH_ERRORS: Record<string, string> = {
  shift_open_at_branch:
    "شیفت شما در شعبهٔ فعلی باز است. برای تغییر شعبه، ابتدا شیفت را ببندید یا از مدیر بخواهید آن را ببندد.",
  forbidden: "دسترسی به این شعبه برای شما مجاز نیست.",
  site_branch_mismatch:
    "این دستگاه به یک شعبهٔ مشخص متصل است و عملیات محلی فقط در همان شعبه انجام می‌شود.",
  site_branch_unresolved: BLOCKED_MESSAGES.branch_unresolved,
};

export function BranchChoice({ account, next }: { account: string; next: string }) {
  const router = useRouter();
  const [view, setView] = useState<View>({ phase: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const finish = useCallback(() => {
    router.replace(next);
    router.refresh();
  }, [next, router]);

  const switchTo = useCallback(
    async (base: BaseView, locationId: string) => {
      setView({ ...base, phase: "switching", switchingId: locationId, error: null });
      let data: { error?: string } = {};
      try {
        const res = await fetch("/api/auth/switch-location", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ locationId }),
        });
        if (res.ok) {
          rememberBranch(window.localStorage, account, locationId);
          finish();
          return;
        }
        data = (await res.json().catch(() => ({}))) as { error?: string };
      } catch {
        setView({
          ...base,
          phase: "choosing",
          error: "ارتباط با سرور برقرار نشد. دوباره تلاش کنید.",
        });
        return;
      }
      if (data.error === "forbidden") forgetRememberedBranch(window.localStorage, account);
      setView({
        ...base,
        phase: "choosing",
        error: SWITCH_ERRORS[data.error ?? ""] ?? "تغییر شعبه انجام نشد. دوباره تلاش کنید.",
      });
    },
    [account, finish],
  );

  useEffect(() => {
    let cancelled = false;
    async function load() {
      let data: ActiveResponse;
      try {
        const res = await fetch("/api/locations/active", { cache: "no-store" });
        if (!res.ok) throw new Error("failed");
        const parsed = (await res.json()) as ActiveResponse;
        if (!parsed || !Array.isArray(parsed.locations)) throw new Error("bad_shape");
        data = parsed;
      } catch {
        if (!cancelled) setView({ phase: "error", message: "دریافت فهرست شعبه‌ها ناموفق بود." });
        return;
      }
      if (cancelled) return;
      const remembered = readRememberedBranch(window.localStorage, account);
      if (remembered && !data.locations.some((location) => location.id === remembered)) {
        // The remembered branch was removed, deactivated or unassigned: drop
        // it so it can never resurface even if it is later reactivated.
        forgetRememberedBranch(window.localStorage, account);
      }
      const plan = planPostLoginBranch({
        locations: data.locations,
        sitePinned: data.sitePinned,
        siteBranchError: data.siteBranchError,
        remembered,
      });
      if (plan.kind === "continue") {
        rememberBranch(window.localStorage, account, data.locations[0].id);
        finish();
        return;
      }
      if (plan.kind === "blocked") {
        setView({ phase: "blocked", reason: plan.reason });
        return;
      }
      const base: BaseView = {
        locations: data.locations,
        active: data.active,
        sitePinned: Boolean(data.sitePinned),
      };
      const initialSelection =
        data.active && data.locations.some((location) => location.id === data.active!.id)
          ? data.active.id
          : data.locations[0].id;
      setSelectedId(initialSelection);
      if (plan.kind === "switch") {
        void switchTo(base, plan.locationId);
        return;
      }
      setView({ ...base, phase: "choosing", error: null });
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [account, finish, reloadKey, switchTo]);

  if (view.phase === "loading") {
    return (
      <div role="status" aria-live="polite" aria-busy="true" aria-label="در حال خواندن شعبه‌ها">
        <Skeleton aria-hidden="true" className="mx-auto mb-2 h-6 w-40" />
        <Skeleton aria-hidden="true" className="mx-auto mb-6 h-4 w-52" />
        <div className="space-y-2">
          <Skeleton aria-hidden="true" className="h-12 rounded-xl" />
          <Skeleton aria-hidden="true" className="h-12 rounded-xl" />
          <Skeleton aria-hidden="true" className="h-12 rounded-xl" />
        </div>
      </div>
    );
  }

  if (view.phase === "error") {
    return (
      <div className="space-y-4 text-center">
        <h1 className="text-lg font-bold">انتخاب شعبه</h1>
        <p role="alert" className="text-sm text-destructive">
          {view.message}
        </p>
        <Button variant="outline" className="w-full" onClick={() => setReloadKey((key) => key + 1)}>
          تلاش دوباره
        </Button>
      </div>
    );
  }

  if (view.phase === "blocked") {
    return (
      <div className="space-y-4 text-center">
        <h1 className="text-lg font-bold">شعبهٔ فعال در دسترس نیست</h1>
        <p role="alert" className="text-sm leading-7 text-destructive">
          {BLOCKED_MESSAGES[view.reason]}
        </p>
        <Button variant="outline" className="w-full" onClick={() => setReloadKey((key) => key + 1)}>
          بررسی دوباره
        </Button>
        <Link
          href="/login?changeAccount=1"
          className="block text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
        >
          ورود با حساب دیگر
        </Link>
      </div>
    );
  }

  const busy = view.phase === "switching";
  const activeInList = Boolean(
    view.active && view.locations.some((branch) => branch.id === view.active!.id),
  );
  const resolvedSelectedId =
    selectedId && view.locations.some((branch) => branch.id === selectedId)
      ? selectedId
      : activeInList
        ? view.active!.id
        : view.locations[0].id;

  function submitChoice(event: FormEvent) {
    event.preventDefault();
    if (view.phase !== "choosing" && view.phase !== "switching") return;
    if (!resolvedSelectedId || busy) return;
    if (resolvedSelectedId === view.active?.id) {
      rememberBranch(window.localStorage, account, resolvedSelectedId);
      finish();
      return;
    }
    void switchTo(view, resolvedSelectedId);
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-bold">انتخاب شعبه</h1>
        <p className="mt-1 text-sm leading-7 text-muted-foreground">
          در کدام شعبه کار می‌کنید؟ انتخاب شما دفعهٔ بعد برای همین حساب یادآوری می‌شود.
        </p>
      </div>
      {view.error ? (
        <p role="alert" className="text-sm leading-6 text-destructive">
          {view.error}
        </p>
      ) : null}
      <form onSubmit={submitChoice} className="space-y-4">
        <fieldset disabled={busy} aria-busy={busy} className="min-w-0 space-y-2 border-0 p-0">
          <legend className="sr-only">شعبه‌های فعال</legend>
          <ul className="space-y-2">
            {view.locations.map((branch, index) => {
              const style = branchColorStyle(branch.color);
              const isActive = view.active?.id === branch.id;
              const isSelected = resolvedSelectedId === branch.id;
              return (
                <li key={branch.id}>
                  <label
                    className={cn(
                      "flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-input px-3 py-2.5 text-sm font-semibold transition hover:bg-primary/10 focus-within:ring-2 focus-within:ring-ring/50",
                      isSelected && "border-primary/60 bg-primary/5",
                      busy && "cursor-default opacity-60",
                    )}
                  >
                    <input
                      type="radio"
                      name="branch"
                      value={branch.id}
                      checked={isSelected}
                      autoFocus={index === 0}
                      onChange={() => setSelectedId(branch.id)}
                      className="sr-only"
                    />
                    <span className={cn("size-2.5 shrink-0 rounded-full", style.dot)} aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate">{branch.name}</span>
                    {isActive ? (
                      <span className="shrink-0 text-[11px] font-medium text-muted-foreground">شعبهٔ فعلی</span>
                    ) : null}
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        <Button type="submit" className="w-full" disabled={busy || !resolvedSelectedId}>
          {busy ? "در حال تغییر شعبه…" : "ادامه"}
        </Button>
      </form>
    </div>
  );
}
