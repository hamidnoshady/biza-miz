"use client";

/**
 * Renders one CRM section by key.
 *
 * Each section is its own route, so this is the single place that maps a
 * section key to its screen — the same arrangement `growth-section.tsx` uses.
 * The overview's quick actions navigate rather than switching an in-page tab,
 * because the sections are real pages with real URLs a person can bookmark.
 *
 * ## Permissions are read from the table, never restated here
 *
 * The screens below take booleans (`canDelete`, `canConfigure`), and this
 * component is where they are computed — from `src/lib/crm-permissions.ts` and
 * nothing else. The bug this replaced was a single inline `includes("crm.manage")`
 * that drew a delete button whose endpoint required `crm.delete`: the button
 * appeared for people who could not use it, and the request failed with a
 * message about the server rather than about permission. Deriving every flag
 * from the same table the API guards with is what makes that class of drift
 * impossible instead of merely fixed.
 */

import { useRouter } from "next/navigation";
import type { Permission } from "@/lib/permissions";
import { canViewMarketingLeadHistory } from "@/lib/marketing-touchpoints";
import {
  canConfigureCrmSection,
  canDeleteCrmSection,
  canSaveCrmViews,
  canWriteCrmSection,
} from "@/lib/crm-permissions";
import { canViewCrmSection } from "@/lib/crm-permissions";
import { CrmOverviewSection } from "./overview-section";
import { InboxSection } from "./inbox-section";
import { DirectorySection } from "./directory-section";
import { LeadsSection } from "./leads-section";
import { SegmentsSection } from "./segments-section";
import { DealsSection } from "./deals-section";
import { BriefsSection } from "./briefs-section";
import { ProposalsSection } from "./proposals-section";
import { ClientCampaignsSection } from "./client-campaigns-section";
import { ActivitiesSection } from "./activities-section";
import { CasesSection } from "./cases-section";
import { DuplicatesSection } from "./duplicates-section";
import { ReconciliationSection } from "./reconciliation-section";
import { ConsentSection } from "./consent-section";
import { CrmAuditSection } from "./audit-section";
import { CrmSettingsSection } from "./settings-section";
import { QualitySection } from "./quality-section";
import { AutomationsSection } from "./automations-section";
import { crmSectionHref, type CrmSectionKey } from "./crm-routes";

export function CrmSection({
  section,
  role,
  permissions,
}: {
  section: CrmSectionKey;
  role: string;
  /**
   * The member's effective permission keys, threaded from the server page so
   * each screen's controls follow the member's real rights (see
   * `member-access.ts`).
   */
  permissions?: readonly string[];
}) {
  const router = useRouter();
  const goToSection = (key: CrmSectionKey) => router.push(crmSectionHref(key));
  const held = new Set(permissions ?? []) as ReadonlySet<Permission>;

  if (section === "overview")
    return (
      <CrmOverviewSection
        onGoToSection={goToSection}
        canRecompute={canWriteCrmSection(held, "overview")}
      />
    );
  if (section === "inbox") return <InboxSection permissions={permissions} />;
  if (section === "directory") return <DirectorySection role={role} permissions={permissions} />;
  if (section === "leads") return <LeadsSection canManage={canWriteCrmSection(held, "leads")} canViewMarketingHistory={canViewMarketingLeadHistory(held)} />;
  if (section === "segments") return <SegmentsSection />;
  if (section === "deals") return <DealsSection canManage={canWriteCrmSection(held, "deals")} />;
  if (section === "briefs")
    return (
      <BriefsSection
        // Both flags from the table the API guards with, so the edit and action
        // controls are never drawn for a member whose own request would be
        // refused — and the delete control is `crm.delete`, not `crm.manage`.
        canManage={canWriteCrmSection(held, "briefs")}
        canDelete={canDeleteCrmSection(held, "briefs")}
      />
    );
  if (section === "proposals")
    return (
      <ProposalsSection
        // Both flags from the table the API guards with, so the edit and action
        // controls are never drawn for a member whose own request would be
        // refused — and the delete control is `crm.delete`, not `crm.manage`.
        canManage={canWriteCrmSection(held, "proposals")}
        canDelete={canDeleteCrmSection(held, "proposals")}
      />
    );
  if (section === "client-campaigns")
    return (
      <ClientCampaignsSection
        // Both flags from the table the API guards with, so the edit and action
        // controls are never drawn for a member whose own request would be
        // refused — and the delete control is `crm.delete`, not `crm.manage`.
        canManage={canWriteCrmSection(held, "client-campaigns")}
        canDelete={canDeleteCrmSection(held, "client-campaigns")}
      />
    );
  if (section === "activities")
    // The saved-view bar's key, like the service desk's: a named view is a
    // decision about how the business reads its work, and `api/crm/saved-views`
    // requires `crm.manage` for it.
    return <ActivitiesSection canSaveViews={canSaveCrmViews(held)} />;
  if (section === "cases")
    return (
      <CasesSection
        // The delete gate is `crm.delete`, the key the DELETE route requires —
        // not the `crm.manage` the button used to be drawn on.
        canDelete={canDeleteCrmSection(held, "cases")}
        canSaveViews={canSaveCrmViews(held)}
      />
    );
  if (section === "quality")
    return (
      <QualitySection
        // Each view keeps its own gate: the workspace's key is the door, and
        // these are which rooms behind it are open. Computed here from the same
        // table the sidebar and the routes use — the screen holds no opinion of
        // its own about permissions.
        canSeeDuplicates={canViewCrmSection(held, "duplicates")}
        canSeeIdentities={canViewCrmSection(held, "reconciliation")}
      />
    );
  if (section === "duplicates") return <DuplicatesSection />;
  if (section === "reconciliation") return <ReconciliationSection />;
  if (section === "audit") return <CrmAuditSection />;
  if (section === "settings") return <CrmSettingsSection canConfigure={canConfigureCrmSection(held, "settings")} />;
  if (section === "automations")
    return <AutomationsSection canConfigure={canConfigureCrmSection(held, "automations")} />;
  // Reached only for `consent`: every other key returned above, so this is the
  // last explicit branch rather than a fallthrough that would quietly render the
  // wrong screen for a section somebody forgot to wire.
  return <ConsentSection />;
}
