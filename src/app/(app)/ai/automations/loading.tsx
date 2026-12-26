import { V18Skeleton } from "@/app/dashboard/v18/v18-skeleton";
import styles from "@/components/ai/ai-v18.module.css";

/**
 * Streaming fallback for the automation rule builder — a command header and a
 * column of rule rows, not a KPI-and-table report.
 *
 * Issue #909 §4 — without this, Automations fell back to the shared `(app)`
 * boundary's `DashboardPageSkeleton`, whose KPI row promises stat cards this
 * screen never shows. `ai/usage` (a real KPI dashboard) keeps the inherited
 * default, since it matches that shape already.
 */
export default function AutomationsLoading() {
  return (
    <div className={`v18-surface-root ${styles.aiScope} ${styles.surface}`} aria-busy="true">
      <span className="sr-only">در حال بارگیری قاعده‌ها</span>
      <V18Skeleton className={styles.skeletonBar} />
      <V18Skeleton className={styles.skeletonRow} />
      <V18Skeleton className={styles.skeletonRow} />
      <V18Skeleton className={styles.skeletonRow} />
    </div>
  );
}
