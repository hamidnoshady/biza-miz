"use client";

/**
 * Data hook for the Torob workspace's verified analytics endpoints.
 *
 * The click endpoint accepts one Tehran date per request. A 7/30-day view is
 * therefore fetched as a bounded sequence of single-day reads — one at a time,
 * with a short pause between them — rather than a burst against the provider's
 * per-shop limit. Every day keeps its own state, and a 403 stops the sequence so
 * no further request is attempted without permission.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/app/dashboard/ui";
import {
  latestTorobClickDate,
  summarizeTorobPeriod,
  torobPeriodDates,
  type TorobClickPeriod,
  type TorobClickResponse,
  type TorobPeriodDay,
  type TorobPeriodSummary,
  type TorobPriceReportResponse,
} from "@/lib/torob/workspace";

const CLICK_PAGE_SIZE = 500;
const BETWEEN_DAYS_MS = 130;

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}

export interface TorobAnalyticsState {
  periodSummary: TorobPeriodSummary | null;
  periodLoading: boolean;
  periodDenied: boolean;
  periodRequestError: string | null;
  dayProgress: { done: number; total: number } | null;
  priceReports: TorobPriceReportResponse | null;
  priceReportsLoading: boolean;
  priceReportsDenied: boolean;
  priceReportsRequestError: string | null;
  refreshPeriod: () => void;
  refreshPriceReports: () => void;
}

export function useTorobAnalytics(input: {
  shopId: string;
  period: TorobClickPeriod;
  enabled: boolean;
}): TorobAnalyticsState {
  const { shopId, period, enabled } = input;
  const [periodSummary, setPeriodSummary] = useState<TorobPeriodSummary | null>(null);
  const [periodLoading, setPeriodLoading] = useState(false);
  const [periodDenied, setPeriodDenied] = useState(false);
  const [periodRequestError, setPeriodRequestError] = useState<string | null>(null);
  const [dayProgress, setDayProgress] = useState<{ done: number; total: number } | null>(null);

  const [priceReports, setPriceReports] = useState<TorobPriceReportResponse | null>(null);
  const [priceReportsLoading, setPriceReportsLoading] = useState(false);
  const [priceReportsDenied, setPriceReportsDenied] = useState(false);
  const [priceReportsRequestError, setPriceReportsRequestError] = useState<string | null>(null);

  const [periodNonce, setPeriodNonce] = useState(0);
  const [reportsNonce, setReportsNonce] = useState(0);
  const periodAbort = useRef<AbortController | null>(null);
  const reportsAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!enabled) {
      periodAbort.current?.abort();
      setPeriodLoading(false);
      setDayProgress(null);
      return;
    }
    periodAbort.current?.abort();
    const controller = new AbortController();
    periodAbort.current = controller;
    let cancelled = false;
    setPeriodLoading(true);
    setPeriodDenied(false);
    setPeriodRequestError(null);
    setDayProgress({ done: 0, total: period });

    const endDate = latestTorobClickDate();
    const dates = torobPeriodDates(period, endDate);
    const days: TorobPeriodDay[] = [];

    async function run() {
      for (let index = 0; index < dates.length; index += 1) {
        if (cancelled || controller.signal.aborted) return;
        const date = dates[index];
        const { ok, status, data, aborted } = await api<TorobClickResponse & { error?: string }>(
          `/api/growth/torob/shops/${shopId}/clicks?date=${date}&page=1&page_size=${CLICK_PAGE_SIZE}`,
          { signal: controller.signal },
        );
        if (cancelled || aborted || controller.signal.aborted) return;
        if (status === 403) {
          setPeriodDenied(true);
          setPeriodLoading(false);
          setDayProgress(null);
          setPeriodSummary(null);
          return;
        }
        if (!ok) {
          const body = data as (Partial<TorobClickResponse> & { error?: string }) | null;
          if (status === 429 || body?.error === "rate_limited") {
            // A rate limit is a provider state; stop rather than retrying every
            // remaining day in a burst.
            if (body?.state) {
              days.push({ date, state: body.state, response: body as TorobClickResponse });
            } else {
              days.push({ date, state: "unavailable", response: null, errorCode: "rate_limited" });
            }
            for (let rest = index + 1; rest < dates.length; rest += 1) {
              days.push({ date: dates[rest], state: "unavailable", response: null, errorCode: "rate_limited" });
            }
            setDayProgress({ done: dates.length, total: period });
            const summary = summarizeTorobPeriod({ period, endDate, days });
            setPeriodSummary({ ...summary, errorCode: "rate_limited" });
            setPeriodRequestError("rate_limited");
            setPeriodLoading(false);
            return;
          }
          if (body?.state) {
            days.push({ date, state: body.state, response: body as TorobClickResponse });
          } else {
            days.push({ date, state: "error", response: null, errorCode: body?.error ?? "unavailable" });
            if (!periodRequestError) setPeriodRequestError(body?.error ?? "unavailable");
          }
        } else {
          days.push({ date, state: data.state, response: data });
        }
        setDayProgress({ done: index + 1, total: period });
        // Progressive display: the first completed day already replaces the
        // skeleton, and each later day sharpens the same period summary.
        setPeriodSummary(summarizeTorobPeriod({ period, endDate, days: [...days] }));
        if (index < dates.length - 1) await sleep(BETWEEN_DAYS_MS, controller.signal);
      }
      if (cancelled || controller.signal.aborted) return;
      const summary = summarizeTorobPeriod({ period, endDate, days });
      setPeriodSummary(summary);
      setPeriodLoading(false);
      setDayProgress(null);
    }

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
    // periodRequestError is deliberately read once inside the run; it is not a trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, period, enabled, periodNonce]);

  useEffect(() => {
    if (!enabled) {
      reportsAbort.current?.abort();
      setPriceReportsLoading(false);
      return;
    }
    reportsAbort.current?.abort();
    const controller = new AbortController();
    reportsAbort.current = controller;
    let cancelled = false;
    setPriceReportsLoading(true);
    setPriceReportsDenied(false);
    setPriceReportsRequestError(null);

    async function run() {
      const { ok, status, data, aborted } = await api<TorobPriceReportResponse & { error?: string }>(
        `/api/growth/torob/shops/${shopId}/price-reports?page=1&page_size=${CLICK_PAGE_SIZE}&active_reports=active`,
        { signal: controller.signal },
      );
      if (cancelled || aborted || controller.signal.aborted) return;
      if (status === 403) {
        setPriceReportsDenied(true);
        setPriceReports(null);
        setPriceReportsLoading(false);
        return;
      }
      if (ok || status === 429) {
        if (data && typeof data === "object" && "state" in data) {
          setPriceReports(data as TorobPriceReportResponse);
        } else {
          setPriceReportsRequestError((data as { error?: string } | null)?.error ?? "unavailable");
        }
      } else {
        setPriceReportsRequestError((data as { error?: string } | null)?.error ?? "unavailable");
      }
      setPriceReportsLoading(false);
    }

    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [shopId, enabled, reportsNonce]);

  const refreshPeriod = useCallback(() => setPeriodNonce((value) => value + 1), []);
  const refreshPriceReports = useCallback(() => setReportsNonce((value) => value + 1), []);

  return {
    periodSummary,
    periodLoading,
    periodDenied,
    periodRequestError,
    dayProgress,
    priceReports,
    priceReportsLoading,
    priceReportsDenied,
    priceReportsRequestError,
    refreshPeriod,
    refreshPriceReports,
  };
}
