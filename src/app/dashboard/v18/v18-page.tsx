import type { ReactNode } from "react";
import { PAGE_HEADING_ID } from "@/components/navigation/page-heading-id";
import { V18Skeleton } from "./v18-skeleton";

/**
 * The V18/V20 page header used by screens that render inside the V18/V20
 * shells instead of the legacy frame. It keeps the stable
 * heading id (for the focus manager) and the baseline tour anchor while
 * drawing only the V18 token classes.
 */
export function V18PageHeader({
  title,
  description,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="v18-page-header" data-tour-id="page.header">
      <div className="min-w-0">
        <h1 id={PAGE_HEADING_ID} tabIndex={-1}>
          {title}
        </h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="v18-page-actions">{actions}</div> : null}
    </header>
  );
}

/**
 * A form/editor loading placeholder in the V18 token language. Reserves the
 * page header and one panel of field rows so a client-rendered editor never
 * flashes blank while its first read settles.
 */
export function V18FormPageSkeleton({ label = "در حال بارگذاری صفحه" }: { label?: string }) {
  return (
    <div className="v18-surface-root">
      <div className="v18-page-content">
        <div role="status" aria-live="polite" aria-busy="true" aria-label={label}>
          <div className="v18-page-header">
            <div className="min-w-0 flex-1 space-y-3">
              <V18Skeleton style={{ height: 28, width: 220, maxWidth: "70%" }} />
              <V18Skeleton style={{ height: 14, width: 340, maxWidth: "100%" }} />
            </div>
          </div>
          <div className="v18-panel">
            <div className="v18-panel-body space-y-5">
              {Array.from({ length: 5 }, (_, index) => (
                <div key={index} className="space-y-2">
                  <V18Skeleton style={{ height: 12, width: 112 }} />
                  <V18Skeleton style={{ height: 40, width: "100%", maxWidth: 480 }} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
