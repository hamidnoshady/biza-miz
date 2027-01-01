import { NotificationPushBinding } from "@/components/notifications/notification-bell";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { endedSupportSessionClaims, getSession } from "@/lib/auth";
import { appForModule } from "@/lib/apps";
import { effectiveAppAvailability } from "@/lib/app-availability-service";
import {
  appServiceActivationStates,
  isWorkspaceServiceOperational,
} from "@/lib/service-activation/app-gate-service";
import { query, withTenant } from "@/lib/db";
import { effectiveFeatures, featureLockedForPage } from "@/lib/features";
import type { Industry } from "@/lib/industries";
import { hasModule, industryProfile } from "@/lib/industry-profile";
import { PERMISSIONS } from "@/lib/permissions";
import { memberAccessFor } from "@/lib/member-access";
import { getSetting, SETTING_KEYS } from "@/lib/settings";
import { visibleSettingsTabs } from "@/lib/settings-tabs";
import { visibleWorkspaceSections } from "@/app/(app)/workspace/workspace-routes";
import { MoneyProvider } from "@/components/money/money-context";
import { BugReportProvider } from "@/components/bug-report/bug-report-provider";
import { LockProvider } from "./lock-screen";
import { DashboardSidebar } from "./dashboard-sidebar";
import { DashboardMain } from "./dashboard-main";
import { GlobalTopBar } from "./global-topbar";
import { AppAvailabilityGate } from "./app-availability-gate";
import { DeploymentCapabilityGate } from "./deployment-capability-gate";
import { AssistantLinkProvider } from "@/components/ai/ask-assistant";
import { TenantAiIdentity } from "@/components/ai/persistent-tenant-ai";
import { TenantAssistantFrame } from "@/components/ai/tenant-assistant-frame";
import { accessibleNavItemsFor } from "@/lib/tenant-navigation";
import { flattenNav } from "@/lib/nav-tree";
import { appShellForPathname } from "@/lib/app-shells";
import { accountingWorkspaceGroups } from "@/app/(app)/accounting/accounting-workspace";
import { crmNavGroupsForPermissions, crmNavItemsForPermissions } from "@/app/(app)/crm/crm-nav";
import { crmSectionHref } from "@/app/(app)/crm/crm-routes";
import { growthNavItemsForPermissions } from "@/app/(app)/growth/growth-nav";
import { growthSectionHref } from "@/app/(app)/growth/growth-routes";
import { CMS_NAV_ITEMS, WP_NAV_ITEMS } from "@/app/(app)/websites/website-nav";
import { cmsSectionHref, wpSectionHref, WEBSITE_OVERVIEW_HREF } from "@/app/(app)/websites/website-routes";
import type { AppShellDef } from "@/lib/app-shells";
import type { Permission } from "@/lib/permissions";
import type { V18AppNav } from "./v18/v18-sidebar";
import type { NavItem } from "./dashboard-sidebar";
export { navItemsFor, accessibleNavItemsFor } from "@/lib/tenant-navigation";
import { canManageAi, resolveAllowedAiPanelSections } from "@/lib/ai-panel";
import { resolveAccessibleFocuses, resolveEligibleTasks, resolveStarterPrompts, resolveTenantTaskFeatures } from "@/lib/ai-tasks";
import { isAppUsable } from "@/lib/app-availability";
import { NativeDeviceRegistrar } from "@/components/native/native-device-registrar";
import { OfflineQueueProvider } from "./offline-queue";
import { NavigationPendingProvider } from "@/components/navigation/navigation-pending";
import { HeadingFocusManager } from "@/components/navigation/heading-focus";
import { KitchenDispatchAgentLoader } from "./kitchen/kitchen-dispatch-agent-loader";
import { readDeploymentProfile } from "@/lib/deployment-mode";
import { resolveCapability, type CapabilityKey } from "@/lib/capabilities";
import { resolveWorkspaceAccessDecision } from "@/lib/workspace-access";
import { deploymentRole } from "@/lib/deployment-role";
import { PIN_ROLES } from "@/lib/roles";
import { getServerSyncConfig } from "@/lib/server-sync";
import { isHybridSite } from "@/lib/site-routes";
import { isCloudEmbedUserAgent } from "@/lib/cloud-embed";
import { getInventorySystem } from "@/lib/inventory-service";
import {
  inventoryWorkspaceModel,
  isInventoryWorkspacePathname,
} from "@/lib/inventory-workspace";
import { InventoryV20Shell } from "./inventory/v20/inventory-shell";
import { isProductsStudioPathname } from "@/lib/products-studio-shell";
import {
  ProductsV20Shell,
  type ProductsShellNavGroup,
} from "./products/v20/products-shell";
import { isSpecialV20Pathname } from "@/lib/special-v20-shell";
import { SpecialV20Shell } from "./special-v20/special-shell";
import { WorkspaceChromeSwitch } from "./workspace-chrome-switch";
import { HybridConnectivityNotice } from "./hybrid-connectivity-notice";
import { getGrant } from "@/lib/platform-service";
import { isSetupComplete, resolveActiveLocation } from "@/lib/setup-state";
import { firstRunRedirect } from "@/lib/first-run-guard";
import { SupportSessionBanner, SupportSessionEnded } from "./support-session-banner";
import { LocalOfflineShellGuard } from "./local-offline-shell-guard";
import { getLocalActivationView } from "@/lib/local-activation-site-service";
import { getLocalRemoteSupportStateForUi } from "@/lib/local-remote-support-service";
import { SessionExpiryListener } from "@/components/auth/session-expiry-listener";
import { V18Sidebar } from "./v18/v18-sidebar";
import { V18Topbar } from "./v18/v18-topbar";
import { V18CommandPalette } from "./v18/v18-command-palette";
import { uiV18Enabled } from "@/lib/ui-v18";

/**
 * The server-built in-app menu the V18 rail draws inside an app.
 *
 * Each app keeps owning its sections: the menu is derived from the same
 * tables and gates its own page uses (`accountingWorkspaceGroups`,
 * `crmNavItemsForPermissions`/`crmNavGroupsForPermissions`,
 * `growthNavItemsForPermissions`, and the website manager lists). Only the
 * serializable shape (label, href, optional icon key) crosses to the client
 * rail — no React component, no permission set, no server-only module.
 */
function buildV18AppNav(
  shell: AppShellDef | null,
  permissions: ReadonlySet<Permission>,
  navItems: NavItem[],
  industry?: Industry | null,
): V18AppNav | null {
  if (!shell) return null;

  if (shell.app === "accounting") {
    return {
      app: shell.app,
      label: shell.label,
      groups: accountingWorkspaceGroups({ permissions, navItems: flattenNav(navItems), industry }).map((group) => ({
        key: group.key,
        label: group.label,
        entries: group.entries.map((entry) => ({
          label: entry.label,
          href: entry.href,
          iconKey: entry.iconKey,
          section: entry.section,
        })),
      })),
    };
  }

  if (shell.app === "crm") {
    const items = crmNavItemsForPermissions(permissions);
    const byKey = new Map(items.map((item) => [item.key, item]));
    return {
      app: shell.app,
      label: shell.label,
      groups: crmNavGroupsForPermissions(items).map((group) => ({
        key: group.label,
        label: group.label,
        entries: group.keys.flatMap((key) => {
          const item = byKey.get(key);
          return item ? [{ label: item.label, href: crmSectionHref(item.key) }] : [];
        }),
      })),
    };
  }

  if (shell.app === "growth") {
    return {
      app: shell.app,
      label: shell.label,
      groups: [
        {
          key: "growth-sections",
          label: "بخش‌های رشد و بازاریابی",
          entries: growthNavItemsForPermissions(permissions).map((item) => ({
            label: item.label,
            href: growthSectionHref(item.key),
          })),
        },
      ],
    };
  }

  if (shell.app === "website") {
    return {
      app: shell.app,
      label: shell.label,
      groups: [
        {
          key: "website-overview",
          label: "میز کار",
          entries: [{ label: "میز کار وب‌سایت", href: WEBSITE_OVERVIEW_HREF }],
        },
        {
          key: "website-cms",
          label: "سایت‌ساز بیزامیز",
          entries: CMS_NAV_ITEMS.map((item) => ({
            label: item.label,
            href: cmsSectionHref(item.key),
          })),
        },
        {
          key: "website-wp",
          label: "وردپرس و ووکامرس",
          entries: WP_NAV_ITEMS.map((item) => ({
            label: item.label,
            href: wpSectionHref(item.key),
          })),
        },
      ],
    };
  }

  return null;
}

/**
 * The one dashboard chrome — sidebar, mobile header, bottom bar, availability
 * gate — shared by `/dashboard/*` and by every public app route under
 * `src/app/(app)` (`/accounting`, `/growth`, `/crm`, `/websites`, `/workspace`,
 * `/settings`).
 *
 * It used to *be* `src/app/dashboard/layout.tsx`, which is why the public app
 * URLs had to be rewritten back onto `/dashboard/<app>` to get a sidebar at
 * all. The apps are real route directories now, so the chrome is a component
 * both route groups' layouts render instead of a layout only one tree can
 * reach.
 */
export async function WorkspaceShell({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const session = await getSession();
  if (!session) {
    const endedSupport = await endedSupportSessionClaims();
    if (endedSupport) return <SupportSessionEnded grantId={endedSupport.imp.grantId} />;
    redirect("/login");
  }

  // withTenant() rather than the ambient scope getSession() already set: that
  // scope was applied with enterWith(), which does not survive a concurrent
  // withTenant()/withoutTenantScope() run() call elsewhere in the process (a
  // background tick, another in-flight request) — see the withTenantScope
  // doc comment in src/lib/auth.ts. Without this, the query below can come
  // back empty non-deterministically and, since it gates access, incorrectly
  // sign an active member out.
  //
  // The membership read itself is `memberAccessFor`'s one copy
  // (src/lib/member-access.ts) — the explicit scope and the
  // effectivePermissions resolution live there, so this shell and the pages
  // that gate by permission cannot drift about either.
  const [member, tenantReads] = await Promise.all([
    memberAccessFor(session),
    withTenant(
      session.businessId,
      () =>
        Promise.all([
          query<{ industry: Industry; name: string }>(
            "SELECT industry, name FROM businesses WHERE id = $1",
            [session.businessId],
          ),
          getSetting<{ currencyDisplay?: "toman" | "rial" }>(session.businessId, SETTING_KEYS.businessPrefs),
          // Migration 0128 — the app's own state («به‌زودی», «در حال تعمیر», …),
          // resolved platform row + per-business override. Orthogonal to the
          // feature flags above: a flag says whether the business is entitled to
          // a capability, this says whether the app it lives in is working.
          effectiveAppAvailability(session.businessId),
          appServiceActivationStates(session.businessId).catch(() => ({})),
          isWorkspaceServiceOperational(session.businessId, "projects").catch(() => false),
          effectiveFeatures(session.businessId),
          readDeploymentProfile(session.businessId),
          getServerSyncConfig(session.businessId),
          resolveActiveLocation(session),
        ]),
      { locationId: session.locationId, userId: session.sub },
    ),
  ]);
  if (!member?.isActive) redirect("/login");
  // Issue #1239 / ESH-90 / #1580 / #1581 — the first-run gate. One decision for
  // every workspace page: a new business whose owner has not pressed Finish is
  // sent to the wizard, whether they arrived by a bookmark, browser Back,
  // `?next=/dashboard` after login, a native deep link or a business switch.
  // Invited staff without `settings.manage` are sent to the narrow waiting page
  // (`/setup-pending`) instead, and the billing/security/help surfaces stay
  // reachable — see src/lib/first-run-guard.ts.
  const [requestPathname, setupComplete] = await Promise.all([
    headers().then((h) => h.get("x-pathname") ?? ""),
    // Self-scoped: `isSetupComplete` runs under its own `withTenant`, for the
    // reason its doc comment gives (the ambient `enterWith()` scope can be
    // clobbered by a concurrent background tick).
    isSetupComplete(session.businessId),
  ]);
  const firstRunTarget = firstRunRedirect({
    pathname: requestPathname,
    setupComplete,
    canManageSettings: member.permissions.has(PERMISSIONS.settingsManage),
  });
  if (firstRunTarget) redirect(firstRunTarget);
  // V19 is the global authenticated shell. The old chrome remains compiled as
  // the fallback for a deployment that has not set `UI_V18=1` yet (production
  // is still on it), but every route under this shell shares one navigation
  // and one assistant mount when the flag is on — not only `/dashboard`.
  // `UI_V18` is server-only; the client receives the choice as a prop.
  const v18 = uiV18Enabled();
  const [industryResult, prefs, appAvailability, appActivationStates, workspaceServiceEnabled, features, deployment, serverSyncConfig, queueLocation] = tenantReads;
  const runtimeRole = deploymentRole();
  // Phase 46: a Hybrid desktop shows the full menu; cloud screens open in its
  // content area (DeploymentCapabilityGate → CloudPane).
  const hybridSite = isHybridSite(deployment.profile, runtimeRole);
  // The cloud page inside that pane: the desktop draws the menu, so this page does not.
  const embedded = runtimeRole === "central" && isCloudEmbedUserAgent((await headers()).get("user-agent"));
  const cloudUrl = serverSyncConfig?.enabled ? serverSyncConfig.remoteUrl : null;
  const supportGrant = session.imp ? await getGrant(session.imp.grantId, session.businessId) : null;
  const localSiteGuardData =
    runtimeRole === "site" && deployment.profile === "local"
      ? await withTenant(
          session.businessId,
          () =>
            Promise.all([
              getLocalActivationView(session.businessId),
              getLocalRemoteSupportStateForUi(session.businessId),
            ]),
          { locationId: session.locationId, userId: session.sub },
        )
      : null;
  const industry = industryResult.rows[0]?.industry ?? "food_service";
  const businessName = industryResult.rows[0]?.name ?? session.businessSlug ?? "";
  // `/accounting/inventory` is the full-bleed V20 inventory workspace: it owns
  // its own sidebar/topbar inside the shared gates and providers, with none of
  // the global V18/V16 chrome. Model and costing system are resolved here from
  // the same sources the page and `/api/inventory` read.
  const inventoryShell = isInventoryWorkspacePathname(requestPathname);
  const inventoryModel = inventoryWorkspaceModel(
    Boolean(industry && hasModule(industry, "inventory")),
  );
  const inventorySystem =
    inventoryModel === "food-service"
      ? await withTenant(
          session.businessId,
          () => getInventorySystem(session.businessId),
          { locationId: session.locationId, userId: session.sub },
        )
      : null;
  // `/accounting/products` and every sibling route beneath it use the unified V20
  // Products shell for ALL business types (retail, jewelry, watch, automotive). It owns the shell
  // inside the same gates and providers, and lists the real Accounting
  // workspace menu the server built for this member (so groups, labels,
  // counts and permission filtering are the same ones the rest of Accounting
  // shows).
  const productsStudioEnabled = true;
  const productsStudioShell = isProductsStudioPathname(requestPathname) && productsStudioEnabled;
  const specialV20Shell = isSpecialV20Pathname(requestPathname);
  const currencyDisplay = prefs?.currencyDisplay === "rial" ? "rial" : "toman";
  const permissions = member.permissions;
  const settingsTabs = visibleSettingsTabs(permissions, { role: member.role, features, industry });
  // Issue #1110 — one decision for the whole area: industry applicability,
  // Workspace service activation, this deployment's capability and the
  // member's current permission. `workspaceSections` is empty and the rail row
  // is omitted when it is false; the pages and APIs re-check on every request.
  const workspaceAccess = resolveWorkspaceAccessDecision({
    industry,
    deploymentProfile: deployment.profile,
    runtimeRole,
    serviceEnabled: workspaceServiceEnabled,
    permissions,
  });
  const workspaceAvailable = workspaceAccess.available;
  // My Workspace is shared platform functionality, but its contextual
  // navigation must still be permission-honest. Pass only serializable route
  // data to the client sidebar; the client imports the matching icon registry.
  const workspaceSections = workspaceAvailable
    ? visibleWorkspaceSections(permissions).map(({ key, label, description }) => ({
        key,
        label,
        description,
      }))
    : [];
  const profile = industryProfile(industry);
  const navItems = accessibleNavItemsFor(
    industry,
    { settingsTabs },
    member.role,
    permissions,
    features,
  ).map((item) => {
      // An app that is off is *announced*, not hidden: the entry stays and
      // carries its state's badge («به‌زودی», «در حال تعمیر», «نسخهٔ آزمایشی»),
      // and its page renders the explanation screen instead of the app. That
      // is why this is a `map` and not another `filter` — see
      // src/lib/app-availability.ts for why the two off-switches differ.
      const app = appForModule(item.module);
      const availability = app ? appAvailability[app] : undefined;
      const deploymentCapability: CapabilityKey | null =
        app === "growth" ? "app.growth" : app === "website" ? "app.website" : null;
      const deploymentLocked = deploymentCapability
        ? !resolveCapability(deploymentCapability, { deployment: deployment.profile }).available
        : false;
      return {
        ...item,
        locked: deploymentLocked || Boolean(item.flag && !features[item.flag]),
        appState:
          availability && availability.badged
            ? { state: availability.state, label: availability.label, usable: availability.usable }
            : undefined,
      };
    });
  const productsStudioGroups: ProductsShellNavGroup[] = productsStudioEnabled
    ? accountingWorkspaceGroups({ permissions, navItems: flattenNav(navItems), industry }).map((group) => ({
        key: group.key,
        label: group.label ?? "",
        entries: group.entries.map((entry) => ({
          label: entry.label,
          href: entry.href,
          iconKey: entry.iconKey,
          section: entry.section,
        })),
      }))
    : [];
  // The same assistant capabilities are resolved once by the shared shell for
  // both the full home and the persistent sidebar. Neither the client nor the
  // model supplies the actor's permissions or enabled app set.
  const aiLocked = await featureLockedForPage(session.businessId, "ai_assistant");
  const aiEnabled = !aiLocked && features.ai_assistant !== false && permissions.has(PERMISSIONS.aiUse);
  // Issue #1367 — Deep Research is retired for new execution, so the shared
  // shell no longer resolves its platform switch at all. Historical runs stay
  // readable through the assistant's management panel.
  const taskFeatures = resolveTenantTaskFeatures(features, {
    industry,
    // Issue #1110 — the assistant's task/focus catalogue is capability-aware:
    // no Workspace focus, task or starter prompt when the area is unavailable.
    workspaceAvailable,
    usableApps: {
      accounting: isAppUsable(appAvailability, "accounting"),
      crm: isAppUsable(appAvailability, "crm"),
      growth: isAppUsable(appAvailability, "growth"),
      website: isAppUsable(appAvailability, "website"),
    },
  });
  const eligibility = { mode: "dashboard" as const, industry, features: taskFeatures, permissions };
  const eligibleTaskIds = aiEnabled
    ? resolveEligibleTasks(eligibility, { includeCustom: false }).map((item) => item.id)
    : [];
  const accessibleFocuses = aiEnabled ? resolveAccessibleFocuses(eligibility) : [];
  // V19 in-app navigation. Each menu is composed on the server from the same
  // table its own page uses, so the global collapsible sidebar and the app
  // cannot disagree about a section, a gate or a label. Only serializable
  // fields cross to the client component.
  const appShell = appShellForPathname(requestPathname);
  const v18AppNav = v18 ? buildV18AppNav(appShell, permissions, navItems, industry) : null;
  // The topbar and the command palette search the same pages the rail shows,
  // in-app sections included. Query-specific aliases (`?view=suppliers`) are
  // left out: a breadcrumb matches a pathname, not a filter.
  const topBarNav = Array.from(
    new Map(
      [
        ...flattenNav(navItems).map(({ label, href }) => ({ label, href })),
        ...(v18AppNav?.groups.flatMap((group) =>
          group.entries
            .filter((entry) => !entry.href.includes("?"))
            .map(({ label, href }) => ({ label, href })),
        ) ?? []),
      ].map((item) => [item.href, item] as const),
    ).values(),
  );
  const aiChatProps = {
    canManageAi: canManageAi(permissions),
    canAutoApply: member.role === "owner",
    allowedPanelSections: resolveAllowedAiPanelSections(permissions),
    eligibleTaskIds,
    starterPrompts: aiEnabled ? resolveStarterPrompts({
      ...eligibility, eligibleTaskIds, accessibleFocuses, count: 3,
    }) : [],
    accessibleFocuses,
    industry,
    workspaceAvailable,
  };

  const supportSessionBanner =
    session.imp && supportGrant ? (
      <SupportSessionBanner session={{
        grantId: supportGrant.id,
        businessName: supportGrant.businessName ?? session.businessSlug ?? "کسب‌وکار",
        operatorName: supportGrant.operatorName ?? "اپراتور پلتفرم",
        mode: session.imp.mode,
        expiresAt: new Date(supportGrant.expiresAt).toISOString(),
        serverNow: new Date().toISOString(),
      }} />
    ) : null;
  const gatedChildren = (
    <AppAvailabilityGate availability={appAvailability} activationStates={appActivationStates}>
      <DeploymentCapabilityGate
        profile={deployment.profile}
        runtimeRole={runtimeRole}
        cloudUrl={cloudUrl}
      >
        <AssistantLinkProvider enabled={features.ai_assistant === true}>
          {children}
        </AssistantLinkProvider>
      </DeploymentCapabilityGate>
    </AppAvailabilityGate>
  );
  const guardedChildren = localSiteGuardData ? (
    <LocalOfflineShellGuard
      initialActivation={localSiteGuardData[0]}
      initialRemoteSupport={localSiteGuardData[1]}
      canManageActivation={member.role === "owner" && !session.imp}
      canManageSupport={
        (member.role === "owner" || member.role === "manager") && !session.imp
      }
      showLegacyUnenrolledBanner={deployment.source !== "inferred"}
    >
      {gatedChildren}
    </LocalOfflineShellGuard>
  ) : (
    gatedChildren
  );

  const commandPalette = (
    <V18CommandPalette
      navItems={topBarNav}
      workspaceAvailable={workspaceAvailable}
      workspaceSections={workspaceSections}
    />
  );
  const bankCloudSync = {
    enabled: Boolean(serverSyncConfig?.enabled && serverSyncConfig.remoteUrl?.trim()),
    remoteUrl: serverSyncConfig?.remoteUrl ?? null,
  };
  const inventoryChrome = (
    <TenantAssistantFrame
      account={`${session.businessId}:${session.sub}`}
      enabled={aiEnabled}
      aiProps={aiChatProps}
      hybridSite={hybridSite}
      skin="v18"
    >
      <InventoryV20Shell
        model={inventoryModel}
        system={inventorySystem}
        account={`${session.businessId}:${session.sub}`}
        fullName={session.fullName}
        role={member.role}
        canRunShift={permissions.has(PERMISSIONS.shiftsSelf)}
        isPinRole={(PIN_ROLES as readonly string[]).includes(member.role)}
        cloudSync={bankCloudSync}
        notificationBranch={session.locationId ?? null}
        siteInbox={runtimeRole === "site"}
        showBackupHealth={runtimeRole === "site" && permissions.has(PERMISSIONS.backupManage)}
        sidebarHidden={embedded}
      >
        {supportSessionBanner}
        {guardedChildren}
        {commandPalette}
      </InventoryV20Shell>
    </TenantAssistantFrame>
  );
  const productsStudioChrome = (
    <TenantAssistantFrame
      account={`${session.businessId}:${session.sub}`}
      enabled={aiEnabled}
      aiProps={aiChatProps}
      hybridSite={hybridSite}
      skin="v18"
    >
      <ProductsV20Shell
        groups={productsStudioGroups}
        account={`${session.businessId}:${session.sub}`}
        fullName={session.fullName}
        role={member.role}
        canRunShift={permissions.has(PERMISSIONS.shiftsSelf)}
        isPinRole={(PIN_ROLES as readonly string[]).includes(member.role)}
        cloudSync={bankCloudSync}
        notificationBranch={session.locationId ?? null}
        siteInbox={runtimeRole === "site"}
        showBackupHealth={runtimeRole === "site" && permissions.has(PERMISSIONS.backupManage)}
        sidebarHidden={embedded}
      >
        {supportSessionBanner}
        {guardedChildren}
        {commandPalette}
      </ProductsV20Shell>
    </TenantAssistantFrame>
  );
  const specialV20Chrome = (
    // The shared dock is a sibling of SpecialV20Shell. It needs the V18
    // tokens here, without adding a second viewport-height layout.
    <div className="v18-surface-root">
      <TenantAssistantFrame
        account={`${session.businessId}:${session.sub}`}
        enabled={aiEnabled}
        aiProps={aiChatProps}
        hybridSite={hybridSite}
        skin="v18"
      >
        <SpecialV20Shell
          groups={productsStudioGroups}
          account={`${session.businessId}:${session.sub}`}
          fullName={session.fullName}
          role={member.role}
          canRunShift={permissions.has(PERMISSIONS.shiftsSelf)}
          isPinRole={(PIN_ROLES as readonly string[]).includes(member.role)}
          cloudSync={bankCloudSync}
          notificationBranch={session.locationId ?? null}
          siteInbox={runtimeRole === "site"}
          showBackupHealth={runtimeRole === "site" && permissions.has(PERMISSIONS.backupManage)}
          sidebarHidden={embedded}
        >
          {supportSessionBanner}
          {guardedChildren}
          {commandPalette}
        </SpecialV20Shell>
      </TenantAssistantFrame>
    </div>
  );
  const standardChrome = (
    <div className={v18 ? "v18-root" : "flex h-[100dvh] flex-col md:h-screen md:flex-row"}>
      {/*
        `embedded` covers a request that arrived with the pane's token. The
        wrapper's attribute covers the rest: a navigation the cloud's service
        worker forwarded without it (globals.css hides it under
        `html[data-cloud-embed]`). `contents` keeps it out of the layout.
      */}
      {embedded ? null : v18 ? (
        <V18Sidebar
          navItems={navItems}
          role={member.role}
          fullName={session.fullName}
          workspaceSections={workspaceSections}
          workspaceAvailable={workspaceAvailable}
          account={`${session.businessId}:${session.sub}`}
          aiEnabled={aiEnabled}
          canRunShift={permissions.has(PERMISSIONS.shiftsSelf)}
          isPinRole={(PIN_ROLES as readonly string[]).includes(member.role)}
          appNav={v18AppNav}
          cloudSync={bankCloudSync}
        />
      ) : (
        <div data-workspace-sidebar="" className="contents"><DashboardSidebar
          navItems={navItems}
          role={member.role}
          permissions={[...permissions]}
          fullName={session.fullName}
          brandTitle={profile.brandTitle}
          brandSubtitle={profile.brandSubtitle}
          industry={industry}
          workspaceSections={workspaceSections}
          workspaceAvailable={workspaceAvailable}
          deploymentProfile={deployment.profile}
          notificationBranch={session.locationId ?? null}
          siteInbox={runtimeRole === "site"}
          account={`${session.businessId}:${session.sub}`}
        /></div>
      )}
      <TenantAssistantFrame account={`${session.businessId}:${session.sub}`} enabled={aiEnabled} aiProps={aiChatProps} hybridSite={hybridSite} skin={v18 ? "v18" : "v16"}>
      <DashboardMain
        v18={v18}
        hybridSite={hybridSite}
        showBackupHealth={runtimeRole === "site" && permissions.has(PERMISSIONS.backupManage)}
        globalTopBar={
          v18 ? (
            <V18Topbar
              account={`${session.businessId}:${session.sub}`}
              notificationBranch={session.locationId ?? null}
              siteInbox={runtimeRole === "site"}
              navItems={topBarNav}
            />
          ) : (
            <GlobalTopBar
              role={member.role}
              fullName={session.fullName}
              account={`${session.businessId}:${session.sub}`}
              notificationBranch={session.locationId ?? null}
              siteInbox={runtimeRole === "site"}
              aiEnabled={aiEnabled && permissions.has(PERMISSIONS.aiUse)}
              navItems={topBarNav}
              canRunShift={permissions.has(PERMISSIONS.shiftsSelf)}
              isPinRole={(PIN_ROLES as readonly string[]).includes(member.role)}
              siteBusiness={
                runtimeRole === "site"
                  ? { name: businessName, account: `${session.businessId}:${session.sub}` }
                  : null
              }
            />
          )
        }
      >
        {supportSessionBanner}
        {guardedChildren}
      </DashboardMain>
      </TenantAssistantFrame>
      {v18 ? commandPalette : null}
    </div>
  );

  return (
    <LockProvider fullName={session.fullName}>
      <MoneyProvider unit={currencyDisplay}>
        {/*
          Issue #884 — registers this Android installation once the native
          bridge connects. Mounted here, not in the root layout, because by
          this point a session and a business are both already known; the
          root layout also wraps the public/marketing pages, which have
          neither (see the component's own header comment).
        */}
        <NativeDeviceRegistrar
          businessId={session.businessId}
          userId={session.sub}
          sessionId={session.employeeSessionId}
          locationId={queueLocation?.id}
        />
        <NotificationPushBinding identity={`${session.businessId}:${session.sub}`} />
        {/*
          Issue #909 §13 — the one place that reacts to api()'s
          `biza:session-expired` event with an actual expired-session path
          (`/login?next=...`) instead of leaving every caller's 401 as an
          inert label. See the component's own header comment for why this
          belongs here and not in the root/login/setup/platform layouts.
        */}
        <SessionExpiryListener />
        <TenantAiIdentity account={`${session.businessId}:${session.sub}`} enabled={aiEnabled} />
        <OfflineQueueProvider businessId={session.businessId}>
        <KitchenDispatchAgentLoader enabled={hasModule(industry, "kitchen") && permissions.has(PERMISSIONS.printingExecute)} />
        <BugReportProvider>
        {/*
          A *definite* height, not `min-h-screen` — this is the fix for "the app
          doesn't scroll on my phone".

          The dashboard scrolls inside <main>, which is `overflow-y-auto` and
          `overscroll-y-contain`. With `min-height` here the box still grew to
          its content, so <main> was always exactly as tall as its own content
          and never had anything to scroll: the *document* scrolled instead. On
          a desktop that is merely untidy. On a touch screen it is fatal — the
          drag is captured by <main> (a scroll container with zero scrollable
          distance) and `overscroll-behavior: contain` is precisely the rule
          that stops it chaining out to the document. Nothing moves, on every
          page, and no amount of pulling helps.

          Giving the box a definite height makes <main> the scroller it was
          always written as. `dvh` rather than `vh` so it tracks the visible
          viewport as a phone's URL bar comes and goes; `svh` would leave a gap
          once the bar retracts.
        */}
        <div className="contents">
        {/*
          Issue #909 §9 — one owner for "a navigation is in flight", for the
          sidebar, the Accounting section chips/quick actions and the guard's
          own confirmed "leave this page?" alike, mounted here so it survives
          the very navigation it is reporting on (see the provider's own
          header comment for the full contract).
        */}
        <NavigationPendingProvider>
        <HeadingFocusManager />
        {hybridSite ? <HybridConnectivityNotice /> : null}
        <WorkspaceChromeSwitch
          initialInventory={inventoryShell}
          inventory={inventoryChrome}
          initialProductsStudio={productsStudioShell}
          productsStudio={productsStudioChrome}
          productsStudioEnabled={productsStudioEnabled}
          initialSpecial={specialV20Shell}
          special={specialV20Chrome}
          standard={standardChrome}
        />
        </NavigationPendingProvider>
        </div>
        </BugReportProvider>
        </OfflineQueueProvider>
      </MoneyProvider>
    </LockProvider>
  );
}
