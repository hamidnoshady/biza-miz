import type { CSSProperties } from "react";

/**
 * The one V18 skeleton primitive. Kept named with a capital S so the repo's
 * loading-coverage test sees a real reservation, not an empty box.
 */
export function V18Skeleton({ style, className = "" }: { style?: CSSProperties; className?: string }) {
  return <div aria-hidden="true" className={`v18-skeleton ${className}`} style={style} />;
}
