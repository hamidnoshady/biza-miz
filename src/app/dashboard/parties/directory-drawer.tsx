"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  PARTY_ROLE_LABELS,
  partyRoles,
  restrictedFieldsLabel,
  taxPercentageText,
  type PartyApiRecord,
} from "@/lib/parties";
import { toPersianDigits } from "@/lib/digits";
import { formatJalali } from "@/lib/jalali";
import { StatusBadge, TabBar, TabPanel } from "../page-chrome";
import { InfoBox } from "../ui";
import styles from "./directory-drawer.module.css";

interface DirectoryDrawerProps {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
  primaryAction?: ReactNode;
  secondaryAction?: ReactNode;
  /** Change in-place (profile → edit) without discarding the original focus target. */
  focusKey?: string;
}

const FORM_CONTROL = 'input:not([type="checkbox"]):not([type="radio"]), textarea, select';

/** Reveal a focused field using only the drawer's body scroller. */
function revealInDrawer(body: HTMLDivElement | null, input: Element | null) {
  if (!body || !input?.matches(FORM_CONTROL) || !body.contains(input)) return;
  const control = input.getBoundingClientRect();
  const scroll = body.getBoundingClientRect();
  const delta = control.top < scroll.top + 6
    ? control.top - scroll.top - 6
    : control.bottom > scroll.bottom - 6
      ? control.bottom - scroll.bottom + 6
      : 0;
  if (delta) body.scrollTop += delta;
}

type Viewport = {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

/** A left-edge dialog in the visible viewport, with only its body scrollable. */
export function DirectoryDrawer({
  title,
  description,
  onClose,
  children,
  primaryAction,
  secondaryAction,
  focusKey,
}: DirectoryDrawerProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const initialFocusKey = useRef(focusKey);
  const [viewport, setViewport] = useState<Viewport>();
  const [focusedLabel, setFocusedLabel] = useState("");

  useEffect(() => {
    const visual = window.visualViewport;
    let frame = 0;
    function update() {
      const top = Math.max(0, visual?.offsetTop ?? 0);
      const left = Math.max(0, visual?.offsetLeft ?? 0);
      const width = Math.max(0, Math.min(visual?.width ?? window.innerWidth, document.documentElement.clientWidth - left));
      const height = visual?.height ?? window.innerHeight;
      setViewport({
        top, left, width, height,
        right: Math.max(0, window.innerWidth - left - width),
        bottom: Math.max(0, window.innerHeight - top - height),
      });
    }
    function scheduleUpdate() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    }
    update();
    visual?.addEventListener("resize", scheduleUpdate);
    visual?.addEventListener("scroll", scheduleUpdate);
    window.addEventListener("resize", scheduleUpdate);
    return () => {
      cancelAnimationFrame(frame);
      visual?.removeEventListener("resize", scheduleUpdate);
      visual?.removeEventListener("scroll", scheduleUpdate);
      window.removeEventListener("resize", scheduleUpdate);
    };
  }, []);

  useEffect(() => {
    if (initialFocusKey.current === focusKey) return;
    initialFocusKey.current = focusKey;
    closeRef.current?.focus({ preventScroll: true });
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [focusKey]);

  useLayoutEffect(() => {
    // Re-measure after the heading shrinks/grows (including compact mode), then
    // once more after the browser settles its visual viewport and keyboard.
    revealInDrawer(bodyRef.current, document.activeElement);
    const reveal = () => revealInDrawer(bodyRef.current, document.activeElement);
    const frame = requestAnimationFrame(reveal);
    // Native focus scrolling and a late layout/font shift can land after the
    // first frame; settle the focused field again without moving the page.
    const timers = [window.setTimeout(reveal, 90), window.setTimeout(reveal, 220)];
    return () => {
      cancelAnimationFrame(frame);
      timers.forEach(clearTimeout);
    };
  }, [viewport, focusedLabel]);

  const viewportStyle = viewport ? {
    "--directory-vv-top": `${viewport.top}px`,
    "--directory-vv-left": `${viewport.left}px`,
    "--directory-vv-right": `${viewport.right}px`,
    "--directory-vv-bottom": `${viewport.bottom}px`,
    "--directory-vv-width": `${viewport.width}px`,
    "--directory-vv-height": `${viewport.height}px`,
  } as CSSProperties : undefined;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        dir="rtl"
        className={`v18-surface-root ${styles.drawer}`}
        style={viewportStyle}
        data-compact={viewport && viewport.height <= 260 ? "true" : undefined}
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          if (document.activeElement instanceof HTMLElement) openerRef.current = document.activeElement;
          event.preventDefault();
          closeRef.current?.focus({ preventScroll: true });
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (openerRef.current?.isConnected) openerRef.current.focus({ preventScroll: true });
        }}
        onFocusCapture={(event) => {
          const target = event.target;
          if (!(target instanceof HTMLElement) || !target.matches(FORM_CONTROL)) {
            setFocusedLabel("");
            return;
          }
          setFocusedLabel(
            target.getAttribute("aria-label") ||
            target.closest("label")?.querySelector(":scope > span")?.textContent || "",
          );
          revealInDrawer(bodyRef.current, target);
        }}
      >
        <div className={styles.heading}>
          <DialogTitle className={styles.title} title={title}>{title}</DialogTitle>
          <DialogDescription className={styles.description}>{description}</DialogDescription>
          {focusedLabel ? <p className={styles.focusedLabel}>{focusedLabel}</p> : null}
        </div>
        <DialogClose asChild>
          <Button ref={closeRef} type="button" variant="outline" size="icon-lg" className={styles.close} aria-label="بستن">
            <XIcon aria-hidden="true" />
          </Button>
        </DialogClose>
        <div ref={bodyRef} className={styles.body}>{children}</div>
        {secondaryAction ? <div className={styles.secondary}>{secondaryAction}</div> : null}
        {primaryAction ? <div className={styles.primary}>{primaryAction}</div> : null}
      </DialogContent>
    </Dialog>
  );
}

export type DirectoryProfileRecord = PartyApiRecord & { createdAt?: string; updatedAt?: string };

const PROFILE_TABS = [
  { key: "general", label: "عمومی" },
  { key: "finance", label: "مالی" },
  { key: "activity", label: "فعالیت" },
  { key: "settings", label: "تنظیمات" },
] as const;
type ProfileTab = (typeof PROFILE_TABS)[number]["key"];

function ProfileFacts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className={styles.facts}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? "ثبت نشده"}</dd>
        </div>
      ))}
    </dl>
  );
}

function ProfileDate({ value }: { value: string | undefined }) {
  if (!value || !Number.isFinite(Date.parse(value))) return <>ثبت نشده</>;
  return <time dateTime={value}>{formatJalali(value, { withMonthName: true, withTime: true })}</time>;
}

/** Only reads fields from the projected list/item response; no editable form or draft UI. */
export function DirectoryPartyProfile({
  record,
  canSeeLedger,
  canEdit,
  balanceText,
  actions,
}: {
  record: DirectoryProfileRecord;
  canSeeLedger: boolean;
  canEdit: boolean;
  balanceText?: string;
  actions?: ReactNode;
}) {
  const id = useId();
  const [tab, setTab] = useState<ProfileTab>("general");
  const roles = record.roles?.length || record.role ? partyRoles(record.roles, record.role) : [];
  const active = record.status ?? record.isActive;
  const status = active === undefined ? null : (
    <StatusBadge tone={active ? "positive" : "neutral"} dot>{active ? "فعال" : "بایگانی‌شده"}</StatusBadge>
  );
  const rate = canSeeLedger ? taxPercentageText(record) : "";
  const withheld = restrictedFieldsLabel(record.restrictedFields ?? []);

  return (
    <div className="min-w-0 space-y-3">
      <TabBar<ProfileTab>
        idPrefix={id}
        className={styles.tabs}
        label="پروندهٔ شخص"
        tabs={PROFILE_TABS}
        active={tab}
        onChange={setTab}
      />
      <TabPanel idPrefix={id} active={tab}>
        {tab === "general" ? (
          <>
            <ProfileFacts rows={[
              ["نام شخص", record.displayName || record.name || null],
              ["نقش‌ها", roles.map((role) => PARTY_ROLE_LABELS[role]).join("، ") || null],
              ["تلفن", record.phone ? <bdi dir="ltr">{toPersianDigits(record.phone)}</bdi> : null],
              ["وضعیت", status],
            ]} />
            {withheld ? <InfoBox>اطلاعات محدودشده برای دسترسی شما: {withheld}</InfoBox> : null}
          </>
        ) : null}
        {tab === "finance" ? (
          canSeeLedger ? (
            <ProfileFacts rows={[
              ["مانده حساب", balanceText ? <bdi dir="ltr" className={styles.amount}>{balanceText}</bdi> : "در دسترس نیست"],
              ["کد حسابداری", record.accountingCode ? <bdi dir="ltr">{toPersianDigits(record.accountingCode)}</bdi> : null],
              ["نرخ مالیات", rate ? `${toPersianDigits(rate.replace(".", "٫"))}٪` : "مطابق نرخ کسب‌وکار"],
            ]} />
          ) : <InfoBox>اجازهٔ مشاهدهٔ اطلاعات مالی را ندارید.</InfoBox>
        ) : null}
        {tab === "activity" ? <ProfileFacts rows={[
          ["تاریخ ثبت", <ProfileDate key="created" value={record.createdAt} />],
          ["آخرین ویرایش", <ProfileDate key="updated" value={record.updatedAt} />],
        ]} /> : null}
        {tab === "settings" ? (
          <>
            <ProfileFacts rows={[
              ["وضعیت پرونده", status],
              ["دسترسی شما", canEdit ? "مشاهده و ویرایش" : "فقط خواندنی"],
            ]} />
            {actions ? <div className="mt-3 flex flex-wrap gap-2">{actions}</div> : null}
          </>
        ) : null}
      </TabPanel>
    </div>
  );
}
