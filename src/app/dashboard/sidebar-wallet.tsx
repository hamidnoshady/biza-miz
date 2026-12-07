"use client";

/**
 * The rail's wallet control — a real read of `/api/billing/wallet`, not a
 * decorative balance.
 *
 * V16 keeps branch and wallet as two independent actions. The expanded rail
 * gets the V13 credit card, the compact rail a 36px tile beside the branch,
 * and the mobile drawer a tinted row inside the branch/wallet group. The
 * three shapes share this one fetch and its state machine:
 *
 *   loading      → no number is claimed yet;
 *   ready        → the server's balance, including a true ۰;
 *   unavailable  → 401/403/contract failure, never a fake zero;
 *   error        → a network failure, still never a fake zero.
 *
 * Identity changes (tenant or branch) reset the value before the next fetch so
 * a previous tenant's balance cannot flash under a new name.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeftIcon, WalletIcon } from "lucide-react";
import { useMoney } from "@/components/money/money-context";
import { BRANCH_CHANGED_EVENT } from "./branch-switcher";
import styles from "./v10-shell.module.css";

type WalletState =
  | { status: "loading" }
  | { status: "ready"; balanceRial: number }
  | { status: "unavailable"; reason: "permission" | "contract" }
  | { status: "error" };

interface WalletResponse {
  wallet?: { balanceRial?: unknown };
}

export function SidebarWallet({
  identity,
  compact = false,
}: {
  identity: string;
  compact?: boolean;
}) {
  const money = useMoney();
  const [state, setState] = useState<WalletState>({ status: "loading" });
  const abortRef = useRef<AbortController | null>(null);
  const identityRef = useRef(identity);
  identityRef.current = identity;

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ status: "loading" });
    try {
      const response = await fetch("/api/billing/wallet?ledger=0", {
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) {
        setState({ status: "unavailable", reason: "permission" });
        return;
      }
      const payload = (await response.json().catch(() => ({}))) as WalletResponse;
      const balance = payload.wallet?.balanceRial;
      if (!response.ok || typeof balance !== "number" || !Number.isFinite(balance)) {
        setState({ status: "unavailable", reason: "contract" });
        return;
      }
      // Integer rial only. A zero is a real, printable zero.
      setState({ status: "ready", balanceRial: Math.trunc(balance) });
    } catch {
      if (!controller.signal.aborted) setState({ status: "error" });
    }
  }, []);

  useEffect(() => {
    setState({ status: "loading" });
    void load();
    const onBranch = () => void load();
    const onFocus = () => void load();
    window.addEventListener(BRANCH_CHANGED_EVENT, onBranch);
    window.addEventListener("focus", onFocus);
    return () => {
      abortRef.current?.abort();
      window.removeEventListener(BRANCH_CHANGED_EVENT, onBranch);
      window.removeEventListener("focus", onFocus);
    };
  }, [load, identity]);

  const amount =
    state.status === "ready"
      ? `${money.formatText(String(state.balanceRial), { withUnit: false })} ${money.unitLabel}`
      : state.status === "loading"
        ? "در حال خواندن"
        : state.status === "unavailable" && state.reason === "permission"
          ? "بدون دسترسی"
          : "نامشخص";
  const label = `اعتبار حساب: ${amount}`;

  return (
    <Link
      href="/settings/billing"
      aria-label={label}
      title={label}
      data-identity={identityRef.current}
      data-wallet-state={state.status}
      className={`${styles.credit} ${compact ? styles.creditCompact : ""}`}
    >
      <span className={styles.creditIcon} aria-hidden="true">
        <WalletIcon className="size-4" />
      </span>
      {compact ? null : (
        <>
          <span className={styles.creditCopy}>
            <span className={styles.creditLabel}>اعتبار حساب</span>
            {state.status === "loading" ? (
              <span className={styles.creditSkeleton} aria-hidden="true" />
            ) : (
              <strong className={styles.creditAmount}>{amount}</strong>
            )}
          </span>
          <ArrowLeftIcon className={styles.creditArrow} aria-hidden="true" />
        </>
      )}
    </Link>
  );
}
