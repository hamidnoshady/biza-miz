"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BarChart3Icon, LayersIcon, PackageCheckIcon } from "lucide-react";
import { toPersianDigits } from "@/lib/digits";
import { api } from "../ui";
import { KnowledgeHelpButton } from "../knowledge-help";
import { reportsTabHref } from "../reports/reports-nav";
import {
  SpecialCommandHeader,
  SpecialHero,
  SpecialStatusPill,
  SpecialTableSkeleton,
  SpecialWorkspaceTabs,
  specialStyles as styles,
} from "../special-v20/special-primitives";
import { BatchesSection } from "./batches-section";
import { MerchandisingSection } from "./merchandising-section";

type TabKey = "batches" | "merchandising";

interface CosmeticsSummary {
  itemCount: number;
  brandCount: number;
  nearExpiryCount: number;
  expiredCount: number;
}

export function CosmeticsManager() {
  const [tab, setTab] = useState<TabKey>("batches");
  const [summary, setSummary] = useState<CosmeticsSummary | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const loadSummary = useCallback(async () => {
    const [itemsRes, nearRes, brandsRes] = await Promise.allSettled([
      api<{ items: { id: string }[] }>("/api/cosmetics/items"),
      api<{ rows: { bucket?: "expired" | "under30" | "under90" }[] }>("/api/cosmetics/reports/near-expiry"),
      api<{ brands: { id: string }[] }>("/api/cosmetics/brands"),
    ]);
    const itemCount =
      itemsRes.status === "fulfilled" && itemsRes.value.ok ? (itemsRes.value.data.items ?? []).length : 0;
    const nearRows =
      nearRes.status === "fulfilled" && nearRes.value.ok ? (nearRes.value.data.rows ?? []) : [];
    const brandCount =
      brandsRes.status === "fulfilled" && brandsRes.value.ok ? (brandsRes.value.data.brands ?? []).length : 0;
    const expiredCount = nearRows.filter((r) => r.bucket === "expired").length;
    setSummary({
      itemCount,
      brandCount,
      nearExpiryCount: nearRows.length,
      expiredCount,
    });
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, reloadKey]);

  const nearCount = summary?.nearExpiryCount ?? 0;
  const expiredCount = summary?.expiredCount ?? 0;
  const healthyRatio = useMemo(() => {
    const total = Math.max(1, summary?.itemCount ?? 0);
    return Math.max(0, Math.min(100, Math.round(((total - Math.min(total, nearCount)) / total) * 100)));
  }, [summary, nearCount]);

  return (
    <div className={styles.workspace}>
      <SpecialCommandHeader
        title="آرایشی و بهداشتی"
        subtitle="بچ و انقضای کالا، برندها، ماتریس تنوع‌ها و برچسب‌گذاری."
        syncPill={
          <span>
            بچ‌های نزدیک انقضا: <b className={styles.num}>{toPersianDigits(nearCount)} مورد</b>
          </span>
        }
        actions={
          <>
            <Link href={reportsTabHref("standard")} className={styles.btn}>
              <BarChart3Icon size={14} aria-hidden="true" />
              گزارش‌های آماده
            </Link>
            <KnowledgeHelpButton section="cosmetics" />
          </>
        }
        badges={
          <>
            <SpecialStatusPill tone={expiredCount > 0 ? "danger" : "success"}>
              منقضی: {toPersianDigits(expiredCount)}
            </SpecialStatusPill>
            <SpecialStatusPill tone={nearCount > 0 ? "warn" : "neutral"}>
              نزدیک انقضا: {toPersianDigits(nearCount)}
            </SpecialStatusPill>
          </>
        }
        onBranchChange={() => setReloadKey((k) => k + 1)}
      />

      <SpecialHero
        badges={[
          { text: "آرایشی و بهداشتی · کنترل بچ و تاریخ انقضا", tone: "primary" },
          ...(expiredCount > 0
            ? [{ text: `${toPersianDigits(expiredCount)} بچ منقضی نیازمند اقدام`, tone: "warn" as const }]
            : []),
        ]}
        title="اقلام آرایشی و بهداشتی فعال"
        amount={toPersianDigits(summary?.itemCount ?? 0)}
        unit="قلم کالا"
        meta={
          <span>
            برندهای ثبت‌شده: <b className={styles.num}>{toPersianDigits(summary?.brandCount ?? 0)} برند</b>
          </span>
        }
        stats={[
          {
            label: "بچ‌های نزدیک انقضا",
            value: `${toPersianDigits(nearCount)} مورد`,
            sub: `${toPersianDigits(expiredCount)} منقضی‌شده`,
            onClick: () => setTab("batches"),
          },
          {
            label: "برندهای ثبت‌شده",
            value: `${toPersianDigits(summary?.brandCount ?? 0)} برند`,
            sub: "ماتریس تنوع و بارکد",
            onClick: () => setTab("merchandising"),
          },
          {
            label: "سلامت انقضا",
            value: `${toPersianDigits(healthyRatio)}٪`,
            sub: "گزارش کامل در «گزارش‌های آماده»",
          },
        ]}
        ledgerTitle="وضعیت انقضا و تنوع"
        meters={[
          {
            label: "سهم اقلام سالم در برابر نزدیک انقضا",
            value: `${toPersianDigits(healthyRatio)}٪`,
            segments: [
              { label: `سالم (${toPersianDigits(healthyRatio)}٪)`, pct: healthyRatio, tone: "ok", color: "#3ea654" },
              { label: `هشدار انقضا (${toPersianDigits(100 - healthyRatio)}٪)`, pct: 100 - healthyRatio, tone: "warn", color: "#f0b429" },
            ],
          },
        ]}
        ledgerList={[
          { label: "بچ‌های منقضی", value: toPersianDigits(expiredCount) },
          { label: "بچ‌های نزدیک انقضا", value: toPersianDigits(nearCount) },
          { label: "تعداد برندها", value: toPersianDigits(summary?.brandCount ?? 0) },
        ]}
      />

      <SpecialWorkspaceTabs
        ariaLabel="بخش‌های آرایشی و بهداشتی"
        activeKey={tab}
        onChange={setTab}
        tabs={[
          { key: "batches", label: "بچ‌ها و انقضا", count: nearCount, icon: <PackageCheckIcon size={14} aria-hidden="true" /> },
          { key: "merchandising", label: "برند و ماتریس", count: summary?.brandCount, icon: <LayersIcon size={14} aria-hidden="true" /> },
        ]}
      />

      {summary === null ? (
        <SpecialTableSkeleton rows={4} label="در حال بارگذاری اطلاعات آرایشی و بهداشتی" />
      ) : (
        <div key={reloadKey}>
          {tab === "batches" ? <BatchesSection /> : null}
          {tab === "merchandising" ? <MerchandisingSection /> : null}
        </div>
      )}
    </div>
  );
}
