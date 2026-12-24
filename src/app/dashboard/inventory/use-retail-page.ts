"use client";

import { useEffect, useState } from "react";
import type { RetailInventoryPage } from "@/lib/retail-inventory-page";
import { api } from "../ui";

/** Include branch and filters in the key so a superseded page can never populate a different view. */
export function useRetailPage<T extends { pagination: RetailInventoryPage }>(
  endpoint: string,
  params: URLSearchParams,
  fallbackError: string,
  describeError?: (code?: string) => string,
) {
  const [selection, setSelection] = useState({ criteria: "", page: 1 });
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string } | null>(null);
  const enabled = Boolean(params.get("locationId"));
  const delay = params.get("search") || params.get("category") ? 200 : 0;
  const criteria = `${endpoint}?${params.toString()}`;
  const page = selection.criteria === criteria ? selection.page : 1;
  const url = `${criteria}&page=${page}`;
  const key = `${url}:${revision}`;

  useEffect(() => {
    if (selection.criteria !== criteria) setSelection({ criteria, page: 1 });
  }, [criteria, selection.criteria]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api<T & { error?: string }>(url, { signal: controller.signal })
        .then(({ ok, data }) => {
          if (controller.signal.aborted) return;
          if (ok && data?.pagination) setResult({ key, data });
          else setResult({ key, error: describeError?.(data?.error) || fallbackError });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResult({ key, error: fallbackError });
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, key, delay, url, describeError, fallbackError]);

  const current = enabled && result?.key === key ? result : undefined;
  const { page: currentPage = 1, pageCount = 1, totalCount = 0 } = current?.data?.pagination ?? {};
  return {
    data: current?.data,
    error: current?.error,
    loading: enabled && !current,
    currentPage, pageCount, totalCount,
    choosePage: (next: number) => setSelection({ criteria, page: next }),
    refresh: () => setRevision((previous) => previous + 1),
  };
}
