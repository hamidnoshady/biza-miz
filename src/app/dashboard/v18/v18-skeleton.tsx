import type { CSSProperties } from "react";

/**
 * The one V18 skeleton primitive. Kept named with a capital S so the repo's
 * loading-coverage test sees a real reservation, not an empty box.
 */
export function V18Skeleton({ style, className = "" }: { style?: CSSProperties; className?: string }) {
  return <div aria-hidden="true" className={`v18-skeleton ${className}`} style={style} />;
}

/**
 * Form-shaped V18 route fallback: a title bar followed by labelled-field rows,
 * so a form page reserves its fields rather than a KPI row or table.
 */
export function V18FormPageSkeleton({ className = "" }: { className?: string }) {
  return (
    <div aria-hidden="true" className={className}>
      <V18Skeleton style={{ height: 36, width: "min(280px, 70%)", marginBottom: "var(--v18-s4)" }} />
      {Array.from({ length: 4 }, (_, index) => (
        <div
          key={index}
          style={{ display: "flex", flexDirection: "column", gap: "var(--v18-s2)", marginBottom: "var(--v18-s3)" }}
        >
          <V18Skeleton style={{ height: 12, width: 96 }} />
          <V18Skeleton style={{ height: 44, width: "100%" }} />
        </div>
      ))}
    </div>
  );
}
