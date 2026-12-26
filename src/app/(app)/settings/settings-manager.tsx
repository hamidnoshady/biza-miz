"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  BellIcon,
  Building2Icon,
  CalendarClockIcon,
  CalculatorIcon,
  ClipboardCheckIcon,
  CloudCogIcon,
  CreditCardIcon,
  DatabaseIcon,
  DownloadIcon,
  FileTextIcon,
  MonitorCogIcon,
  PanelTopIcon,
  PercentIcon,
  PowerIcon,
  PrinterIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  StoreIcon,
  TagsIcon,
  UsersRoundIcon,
  MousePointer2Icon,
  type LucideIcon,
} from "lucide-react";
import type { ResolvedSettingsTab, SettingsTabKey } from "@/lib/settings-tabs";
import { ServicesSettings } from "./services-settings";
import { PERMISSIONS } from "@/lib/permissions";
import { PLATFORM_SETTINGS_HOME } from "@/lib/app-routes";
import type { Industry } from "@/lib/industries";
import { isProductWorkspaceIndustry } from "@/lib/product-workspace";
import { settingsTabHref } from "@/lib/settings-routes";
import { SectionNav, type Section } from "@/app/dashboard/section-nav";
import { BackupManager } from "@/app/dashboard/backup/backup-manager";
import { BranchManagementSettings } from "./branch-management-settings";
import { TeamManager } from "@/app/dashboard/team/team-manager";
import { AccountsSettings } from "./accounts-settings";
import { AiStandingConsentSettings } from "./ai-standing-consent-settings";
import { AuditLogSettings } from "./audit-log-settings";
import { BusinessSettings } from "./business-settings";
import { UiInteractionSettingsPanel } from "./ui-interaction-settings";
import { AecProfileForm } from "@/components/aec/aec-profile-form";
import { AgencyProfileForm } from "@/components/agency/agency-profile-form";
import { DeviceSettings } from "./device-settings";
import { NativeDeviceManagementSettings } from "./native-device-management-settings";
import { LogsPanel } from "./logs-panel";
import { NotificationSettings } from "./notification-settings";
import { OnlinePlatformsSettings } from "./online-platforms-settings";
import { OrderControlsSettings } from "./order-controls-settings";
import { KitchenWorkflowSettings } from "./kitchen-workflow-settings";
import { PaymentMethodsSettings } from "./payment-methods-settings";
import { PosDiscountPresetsSettings } from "./pos-discount-presets-settings";
import { PricingSettings } from "./pricing-settings";
import { RetailPricingSettings } from "./retail-pricing-settings";
import { PrintingManager } from "./printing/printing-manager";
import { SecurityCenterSettings } from "./security-center-settings";
import { TwoFactorSettings } from "./two-factor-settings";
import { BusinessDaySettings } from "./business-day-settings";
import { DataTransferSettings } from "./transfer/data-transfer-settings";
import { ShiftHistorySettings } from "./shift-history-settings";
import { TaxSettings } from "./tax-settings";
import { CloudSyncSettings } from "./cloud-sync-settings";
import { DesktopUpdateSettings } from "./desktop-update-settings";
import { DesktopBusinessSwitch } from "./desktop-business-switch";
import { cardClass } from "@/app/dashboard/page-chrome";

interface SettingsManagerProps {
  tabs: ResolvedSettingsTab[];
  /**
   * The section the URL asked for. Null at `/settings` itself, where the rail
   * opens on the first section a member may see (and, on a phone, on the list).
   */
  activeTab?: SettingsTabKey | null;
  features: Record<string, boolean>;
  currentUserId: string;
  isOwner: boolean;
  /** The business's trade, so sections whose wording/fields depend on it (tax) can adapt. */
  industry: Industry;
  /** The signed-in role, for the sections that mount a scoped party directory. */
  role: string;
  /**
   * The member's effective permission keys, so the sections that mount a
   * scoped party directory draw buttons the API will actually allow (see
   * `member-access.ts` and the section's own `permissions` prop).
   */
  permissions?: readonly string[];
  /** Issue #1110 — whether My Workspace exists for this business/member. */
  workspaceAvailable?: boolean;
}

const TAB_ICONS: Record<SettingsTabKey, LucideIcon> = {
  business: Building2Icon,
  tax: PercentIcon,
  pricing: TagsIcon,
  "online-platforms": PanelTopIcon,
  "payment-methods": CreditCardIcon,
  "pos-discounts": PercentIcon,
  orders: SlidersHorizontalIcon,
  accounts: CalculatorIcon,
  services: PowerIcon,
  team: UsersRoundIcon,
  printers: PrinterIcon,
  ui: MousePointer2Icon,
  "cloud-sync": CloudCogIcon,
  "branch-management": StoreIcon,
  devices: MonitorCogIcon,
  desktop: DownloadIcon,
  notifications: BellIcon,
  shifts: CalendarClockIcon,
  "audit-log": ClipboardCheckIcon,
  "security-center": ShieldCheckIcon,
  "ai-consents": SparklesIcon,
  backup: CloudCogIcon,
  logs: FileTextIcon,
  "data-transfer": DatabaseIcon,
};

// Every key must appear in exactly one group: the nav renders from this list,
// so a tab missing here is dropped from the sidebar without any type error.
const SETTINGS_GROUPS: Array<{ label: string; keys: SettingsTabKey[] }> = [
  { label: "کسب‌وکار", keys: ["business", "branch-management"] },
  { label: "ابر و اتصال", keys: ["cloud-sync", "desktop"] },
  { label: "مالی و فروش", keys: ["tax", "pricing", "payment-methods", "pos-discounts", "orders", "accounts", "services"] },
  // Keep the platform contract beside payment settings instead of making
  // owners scan past management and security sections to find it.
  { label: "فروش آنلاین", keys: ["online-platforms"] },
  { label: "مدیریت", keys: ["team", "printers", "ui", "devices", "notifications", "shifts"] },
  { label: "امنیت و اتصال", keys: ["audit-log", "security-center", "ai-consents", "backup", "logs"] },
  // «ورود و خروج داده» reaches every app's records, so it is its own group
  // rather than a line inside «مدیریت»: it is neither a business setting nor a
  // security one, and burying it under either is how people fail to find it.
  { label: "داده‌ها", keys: ["data-transfer"] },
];

/**
 * The platform settings area's sections.
 *
 * Each section is its own URL now (`/settings/team`, `/settings/printers` — see
 * `settings-routes.ts`) rather than a `?tab=` on one page, so the rail
 * *navigates* instead of switching local state: a member can bookmark the
 * section they live in, a guide can link straight to it, and the browser's back
 * button walks the sections the way it walks every other page in the product.
 *
 * `activeTab` therefore comes from the route, not from state. The drill-down's
 * open/closed flag is a phone layout detail; when the phone back bar closes a
 * deep-linked section, its handler also canonicalizes the address to `/settings`.
 */
export function SettingsManager({
  tabs,
  activeTab: activeTabProp,
  features,
  currentUserId,
  isOwner,
  industry,
  role,
  permissions,
  workspaceAvailable = true,
}: SettingsManagerProps) {
  const router = useRouter();
  const firstTab = tabs[0]?.key;
  const available = useMemo(() => new Set(tabs.map((item) => item.key)), [tabs]);
  const sections = useMemo<Section<SettingsTabKey>[]>(
    () => tabs.map((item) => ({ key: item.key, label: item.label, icon: TAB_ICONS[item.key] })),
    [tabs],
  );

  // A phone opens straight into the section a URL named, and shows the list
  // when the URL is the settings home — the same drill-down as before, decided
  // by the address rather than by a click that may never have happened.
  const [open, setOpen] = useState(Boolean(activeTabProp));

  // The browser back/forward buttons change the server-provided route prop
  // without remounting this client component. Keep the phone drill-down in
  // step with that address; otherwise going forward to a bookmarked section
  // would leave the menu open while its panel stayed hidden.
  useEffect(() => {
    setOpen(Boolean(activeTabProp));
  }, [activeTabProp]);

  const goToTab = useCallback(
    (key: SettingsTabKey) => {
      setOpen(true);
      router.push(settingsTabHref(key));
    },
    [router],
  );

  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      // On a phone the back bar is a real return to the settings list. Keep
      // the address honest as well; otherwise a refresh of the list would
      // reopen the old section and a direct link would never have a usable
      // way back to the list.
      if (!next && activeTabProp) router.replace(PLATFORM_SETTINGS_HOME);
    },
    [activeTabProp, router],
  );

  if (!firstTab) return null;
  const activeTab =
    activeTabProp && available.has(activeTabProp) ? activeTabProp : firstTab;

  const tabsByKey = new Map(tabs.map((item) => [item.key, item]));
  const activeTabMeta = tabsByKey.get(activeTab);

  return (
    <SectionNav
      idPrefix="settings"
      label="بخش‌های تنظیمات"
      description="یک بخش را برای ویرایش انتخاب کنید."
      variant="rail"
      sections={sections}
      groups={SETTINGS_GROUPS}
      active={activeTab}
      onChange={goToTab}
      open={open}
      onOpenChange={handleOpenChange}
    >
      {/*
        Hidden on a phone: the drill-down's back bar right above this already
        names the open section, so on a phone this card was the second of three
        headings stacked before the first field. From `md` up there is no back
        bar and this is the only thing naming the section.
      */}
      {activeTabMeta ? (
        <div className={`hidden ${cardClass} px-5 py-4 md:block`}>
          <div className="flex items-start gap-3">
            {(() => {
              const Icon = TAB_ICONS[activeTabMeta.key];
              return <Icon className="mt-0.5 size-5 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />;
            })()}
            <div>
              <h2 className="font-bold text-foreground">{activeTabMeta.label}</h2>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">{activeTabMeta.description}</p>
            </div>
          </div>
        </div>
      ) : null}

      {activeTab === "business" ? (
        <div className="space-y-4">
          {/*
            Issue #1572 — the in-app «تغییر کسب‌وکار» action. The panel renders
            nothing outside the desktop app or for a single-business install,
            so the browser's business section is unchanged.
          */}
          <DesktopBusinessSwitch />
          <BusinessSettings />
          {/*
            Issue #799 Wave 2 — an AEC business's operating profile lives in
            the business section rather than a tab of its own: it is business
            configuration, it is meaningless for the other nine industries
            (whose API refuses it outright), and a tab that only ever appears
            for one industry would be a rail entry nobody else can explain.
          */}
          {industry === "architecture_construction" ? <AecProfileForm /> : null}
          {/*
            Issue #1128 — an advertising agency's operating profile, for the
            same three reasons and in the same place: business configuration,
            meaningless for the other eleven industries (whose API refuses it),
            and too narrow for a rail entry of its own. The issue offers a
            wizard step or tenant settings; this is settings, and the agency's
            `service` wizard shape stays seven steps (see the form's header).
          */}
          {industry === "advertising_agency" ? <AgencyProfileForm /> : null}
        </div>
      ) : null}
      {activeTab === "tax" ? <TaxSettings industry={industry} /> : null}
      {activeTab === "pricing" ? (isProductWorkspaceIndustry(industry) ? <RetailPricingSettings /> : <PricingSettings />) : null}
      {activeTab === "online-platforms" ? <OnlinePlatformsSettings /> : null}
      {activeTab === "payment-methods" ? <PaymentMethodsSettings /> : null}
      {activeTab === "pos-discounts" ? <PosDiscountPresetsSettings /> : null}
      {activeTab === "orders" ? (
        <div className="space-y-4">
          <OrderControlsSettings />
          {/*
            The kitchen's workflow and archive policy is order configuration
            too (it decides how tickets enter and leave the kitchen board), so
            it lives on the orders tab next to the control policy. Hidden for
            a member without kitchen view — the API behind it refuses them.
          */}
          {permissions?.includes(PERMISSIONS.kitchenView) ? <KitchenWorkflowSettings /> : null}
        </div>
      ) : null}
      {activeTab === "accounts" ? <AccountsSettings /> : null}
      {activeTab === "team" ? (
        <TeamManager currentUserId={currentUserId} role={role} permissions={permissions} />
      ) : null}
      {activeTab === "printers" ? <PrintingManager /> : null}
      {activeTab === "ui" ? <UiInteractionSettingsPanel /> : null}
      {activeTab === "cloud-sync" ? <CloudSyncSettings /> : null}
      {activeTab === "branch-management" ? <BranchManagementSettings features={features} /> : null}
      {activeTab === "devices" ? (
        <div className="space-y-6">
          <DeviceSettings />
          {/*
            Issue #884 — a different registry (Android app installations, not
            the login-picker terminals above): self-contained, so it renders
            nothing for a member who lacks `native_devices.manage` instead of
            needing its own tab-level gate.
          */}
          <NativeDeviceManagementSettings isOwner={isOwner} permissions={permissions} />
        </div>
      ) : null}
      {activeTab === "desktop" ? <DesktopUpdateSettings /> : null}
      {activeTab === "notifications" ? (
        <NotificationSettings workspaceAvailable={workspaceAvailable} />
      ) : null}
      {activeTab === "shifts" ? (
        <div className="space-y-6">
          <BusinessDaySettings />
          <ShiftHistorySettings />
        </div>
      ) : null}
      {activeTab === "audit-log" ? <AuditLogSettings /> : null}
      {activeTab === "security-center" ? (
        <div className="space-y-6">
          <TwoFactorSettings isOwner={isOwner} scope="policy" />
          <SecurityCenterSettings />
        </div>
      ) : null}
      {activeTab === "ai-consents" ? (
        <AiStandingConsentSettings canRevoke={permissions?.includes(PERMISSIONS.aiUse) ?? false} />
      ) : null}
      {activeTab === "backup" ? <BackupManager isOwner={isOwner} /> : null}
      {activeTab === "logs" ? <LogsPanel /> : null}
      {activeTab === "services" ? (
        <ServicesSettings canManage={permissions?.includes(PERMISSIONS.billingManage) ?? false} />
      ) : null}
      {activeTab === "data-transfer" ? <DataTransferSettings /> : null}
    </SectionNav>
  );
}
