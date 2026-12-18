"use client";

/**
 * The product form's one media field and its left-edge «تصویر اصلی و گالری»
 * studio drawer from `docs/design/bizamiz-products-new-v20.html`.
 *
 * Upload, library selection and AI edits stay on the platform's canonical
 * `/media` library implementation (`MediaImageField` / `MediaGalleryField` →
 * `MediaPickerDialog` → `AssetDrawer`); this surface only gives the field the
 * approved V20 presentation and puts both sections in the shared offcanvas.
 */
import { ImageIcon, InfoIcon, Layers3Icon, ShieldIcon, SparklesIcon, Trash2Icon } from "lucide-react";
import { toPersianDigits } from "@/lib/digits";
import { MAX_PRODUCT_GALLERY_MEDIA } from "@/lib/product-input";
import { MediaGalleryField, MediaImageField, mediaFileUrl } from "../../media/media-picker";
import { V18SlideOver } from "../../v18/v18-ui";
import styles from "./products-v20.module.css";

export function ProductMediaField({
  coverMediaId,
  galleryMediaIds,
  onCoverChange,
  onGalleryChange,
  onClearAll,
  onOpen,
  disabled,
  coverError,
  galleryError,
}: {
  coverMediaId: string | null;
  galleryMediaIds: string[];
  onCoverChange: (id: string | null) => void;
  onGalleryChange: (ids: string[]) => void;
  onClearAll: () => void;
  onOpen: () => void;
  disabled?: boolean;
  coverError?: string;
  galleryError?: string;
}) {
  const total = (coverMediaId ? 1 : 0) + galleryMediaIds.length;
  const summaryTitle = total
    ? coverMediaId
      ? `تصویر اصلی انتخاب شده · ${galleryMediaIds.length ? `${toPersianDigits(galleryMediaIds.length)} تصویر در گالری` : "گالری خالی است"}`
      : `تصویر اصلی هنوز انتخاب نشده · ${galleryMediaIds.length ? `${toPersianDigits(galleryMediaIds.length)} تصویر در گالری` : "گالری خالی است"}`
    : "تصویر اصلی و گالری، یک‌جا در استودیوی تصاویر";

  return (
    <div className={`${styles.field} ${styles.span2} ${styles.mediaField}`}>
      <div className={styles.mediaLabel}>
        <span>
          تصاویر محصول <small>(اختیاری)</small>
        </span>
        <small className={styles.num}>{total ? `${toPersianDigits(total)} تصویر` : "بدون تصویر"}</small>
      </div>
      <div className={styles.mediaBox}>
        <button
          type="button"
          className={`${styles.mediaOpenBtn} ${coverMediaId ? styles.mediaOpenBtnHasImg : ""}`}
          onClick={onOpen}
          aria-label={total ? "مدیریت تصاویر محصول در استودیوی تصاویر" : "باز کردن استودیوی تصاویر محصول"}
        >
          <span className={styles.mediaCover} aria-hidden="true">
            {coverMediaId ? <img src={mediaFileUrl(coverMediaId)} alt="" /> : <ImageIcon size={24} />}
            {galleryMediaIds.length ? (
              <span className={styles.mpCount}>+{toPersianDigits(galleryMediaIds.length)}</span>
            ) : null}
          </span>
          <span className={styles.mpEdit} aria-hidden="true">
            <SparklesIcon size={11} />
            بارگذاری و ویرایش
          </span>
        </button>
        <div className={styles.mediaCopy}>
          <div className={styles.mediaCopyHead}>
            <strong>{summaryTitle}</strong>
          </div>
          <p className={styles.mediaTip}>
            <InfoIcon size={14} aria-hidden="true" />
            <span>
              {total
                ? "برای ویرایش یا تغییر، استودیوی تصاویر را باز کنید؛ تغییرها همان‌جا روی کتابخانهٔ رسانه اعمال و در فرم ثبت می‌شوند."
                : "برای بارگذاری تصویر اصلی یا تصویرهای گالری، استودیو را باز کنید. آنجا دو بخش جدا دارید: «گالری تصاویر» و «تصویر اصلی محصول». ابزارهای هوش مصنوعی برای همهٔ تصویرها یکسان است."}
            </span>
          </p>
          <div className={styles.mediaRow}>
            <button type="button" className={`${styles.btn} ${styles.btnSoft} ${styles.btnSm}`} onClick={onOpen} disabled={disabled}>
              <SparklesIcon size={14} aria-hidden="true" />
              {total ? `مدیریت تصاویر (${toPersianDigits(total)})` : "افزودن تصویر اصلی یا گالری"}
            </button>
            {total > 0 ? (
              <button
                type="button"
                className={`${styles.btn} ${styles.btnDangerGhost} ${styles.btnSm}`}
                onClick={onClearAll}
                disabled={disabled}
              >
                <Trash2Icon size={14} aria-hidden="true" />
                حذف همه
              </button>
            ) : null}
          </div>
        </div>
      </div>
      {coverError ? <span className={styles.fieldError}>{coverError}</span> : null}
      {galleryError ? <span className={styles.fieldError}>{galleryError}</span> : null}
    </div>
  );
}

export function MediaStudioDrawer({
  open,
  onClose,
  coverMediaId,
  galleryMediaIds,
  onCoverChange,
  onGalleryChange,
  disabled,
}: {
  open: boolean;
  onClose: () => void;
  coverMediaId: string | null;
  galleryMediaIds: string[];
  onCoverChange: (id: string | null) => void;
  onGalleryChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      width="sm"
      eyebrow="استودیوی تصاویر محصول"
      title="تصویر اصلی و گالری"
      description="همهٔ تصاویر را اینجا مدیریت کنید؛ فرقی ندارد از کتابخانه انتخاب کنید یا تازه بارگذاری کنید."
      footer={
        <div className={styles.drawerFootRow}>
          <button type="button" className={`${styles.btn} ${styles.btnPrimary}`} onClick={onClose}>
            انجام شد
          </button>
        </div>
      }
    >
      <div className={styles.root}>
        <section className={styles.drawerSection} aria-labelledby="products-media-gallery-title">
          <div className={styles.drawerSectionHead}>
            <div className={styles.drawerSectionTitle}>
              <span className={styles.subIco} aria-hidden="true">
                <Layers3Icon size={15} />
              </span>
              <div>
                <h3 id="products-media-gallery-title">گالری تصاویر</h3>
                <p>تصویرهای بیشتر محصول برای فروشگاه</p>
              </div>
            </div>
            <span className={`${styles.drawerCount} ${styles.num}`}>
              {toPersianDigits(galleryMediaIds.length)} از {toPersianDigits(MAX_PRODUCT_GALLERY_MEDIA)}
            </span>
          </div>
          <MediaGalleryField
            label="گالری تصاویر محصول (اختیاری)"
            values={galleryMediaIds}
            onChange={onGalleryChange}
            disabled={disabled}
            allowEdit
          />
        </section>

        <section className={styles.drawerSection} aria-labelledby="products-media-cover-title">
          <div className={styles.drawerSectionHead}>
            <div className={styles.drawerSectionTitle}>
              <span className={styles.subIco} aria-hidden="true">
                <ImageIcon size={15} />
              </span>
              <div>
                <h3 id="products-media-cover-title">تصویر اصلی محصول</h3>
                <p>همان تصویری که در فهرست محصولات و بالای صفحهٔ محصول دیده می‌شود</p>
              </div>
            </div>
            <span className={styles.drawerCount}>{coverMediaId ? "انتخاب شده" : "انتخاب نشده"}</span>
          </div>
          <MediaImageField
            label="تصویر اصلی محصول (اختیاری)"
            value={coverMediaId}
            onChange={onCoverChange}
            disabled={disabled}
            allowEdit
          />
        </section>

        <div className={styles.drawerNote}>
          <ShieldIcon size={14} aria-hidden="true" />
          <span>
            <b>کتابخانهٔ رسانه:</b> تصویرها در کتابخانهٔ واحد کسب‌وکار ذخیره می‌شوند و ابزارهای ویرایش و حذف پس‌زمینه از همان مسیر کتابخانه انجام می‌گیرند. تغییرها پیش از «ثبت محصول» فقط در همین فرم‌اند.
          </span>
        </div>
      </div>
    </V18SlideOver>
  );
}
