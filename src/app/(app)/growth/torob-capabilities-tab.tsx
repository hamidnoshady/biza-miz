"use client";

import { V18Alert, V18Button, V18Panel, V18Pill } from "@/app/dashboard/v18/v18-ui";
import {
  TOROB_CAPABILITY_PHASES,
  type TorobProductEvidenceKey,
} from "@/lib/torob/workspace";
import styles from "./torob-workspace.module.css";

export function TorobCapabilitiesTab({
  onReview,
}: {
  onReview: (filter: TorobProductEvidenceKey) => void;
}) {
  return (
    <div className={styles.pageStack}>
      <V18Alert tone="info" title="طرح مرحله‌ای، نه قابلیت فعال">
        مسیرهایی که منبع یا مجوز تأییدشده ندارند به‌صورت کارت توضیحی نمایش داده می‌شوند و هیچ داده یا
        عملی برای آن‌ها ساخته نمی‌شود. مرور نمونه‌ها فقط محصولات همین فروشگاه را با شواهد تأییدشده فیلتر می‌کند.
      </V18Alert>

      {TOROB_CAPABILITY_PHASES.map((phase) => (
        <V18Panel
          key={phase.key}
          title={`${phase.stage} · ${phase.title}`}
          description={phase.description}
        >
          <div className={styles.capabilityGrid}>
            {phase.cards.map((card) => {
              const unsupported = card.support === "unsupported";
              const tone = card.support === "supported" ? "positive" : card.support === "partial" ? "warn" : "neutral";
              return (
                <article
                  key={card.key}
                  className={`${styles.capabilityCard} ${unsupported ? styles.isUnsupported : ""}`.trim()}
                >
                  <h4>{card.title}</h4>
                  <div>
                    <V18Pill tone={tone}>{card.supportLabel}</V18Pill>
                  </div>
                  <p>{card.summary}</p>
                  <div className={styles.cardFoot}>
                    <span className={styles.insightMeta}>
                      {card.source ? `منبع: ${card.source}` : "بدون منبع تأییدشده"}
                    </span>
                    {card.actionFilter ? (
                      <V18Button size="sm" variant="soft" onClick={() => onReview(card.actionFilter!)}>
                        دیدن نمونهٔ بررسی
                      </V18Button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        </V18Panel>
      ))}
    </div>
  );
}
