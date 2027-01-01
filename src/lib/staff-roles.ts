/**
 * Issue #1581 / ESH-228 — industry-aware staff role catalogue.
 *
 * Framework-free so both the setup wizard (client) and the API routes (server)
 * read the same answer. The server side is the authority: a role that is not in
 * this catalogue for the business's trusted industry/modules is refused by the
 * invitation API even if a crafted request bypasses the UI.
 *
 * Rules:
 *  - `owner` is never invited from the wizard (an owner is the person running
 *    setup, and ownership transfers use the Team screen's own rules).
 *  - Management & Finance roles (admin, manager, accountant) are available to
 *    every known trade; they never depend on floor modules.
 *  - Store/Service Operations roles are grounded in the trade's modules:
 *    `waiter` and `kitchen` exist only for `food_service` (and only while the
 *    corresponding module is part of the profile). `cashier` exists when the
 *    trade has a selling surface (`pos` or `orders`).
 *  - An unknown/missing industry gets the conservative safe default: only the
 *    Management & Finance group, defaulting to `manager`. It never inherits
 *    café floor roles by accident.
 */
import type { Role } from "./auth-edge";
import { isIndustry, type Industry } from "./industries";
import { industryProfile, type CapabilityKey, type ModuleKey } from "./industry-profile";
import { roleLabel } from "./role-labels";

export type StaffRoleGroupId = "management_finance" | "operations";

export interface StaffRoleOption {
  role: Role;
  group: StaffRoleGroupId;
  label: string;
}

export interface StaffRolePreset {
  id: string;
  label: string;
  roles: Role[];
}

export interface StaffRoleGroup {
  id: StaffRoleGroupId;
  label: string;
  roles: StaffRoleOption[];
}

export interface StaffRoleCatalog {
  industry: Industry | null;
  unknownIndustry: boolean;
  groups: StaffRoleGroup[];
  roles: StaffRoleOption[];
  allowedRoles: Role[];
  defaultRole: Role;
  presets: StaffRolePreset[];
}

export interface StaffRoleCatalogInput {
  industry?: Industry | string | null;
  /** Test / caller override; production derives these from the trusted profile. */
  modules?: readonly ModuleKey[];
  capabilities?: readonly CapabilityKey[];
}

const GROUP_LABELS: Record<StaffRoleGroupId, string> = {
  management_finance: "مدیریت و مالی",
  operations: "فروش و خدمات",
};

const MANAGEMENT_ROLES: readonly Role[] = ["admin", "manager", "accountant"];

function resolveIndustryContext(input: StaffRoleCatalogInput): {
  industry: Industry | null;
  modules: readonly ModuleKey[];
  capabilities: readonly CapabilityKey[];
} {
  const industry =
    typeof input.industry === "string" && isIndustry(input.industry)
      ? input.industry
      : null;
  if (!industry) {
    return { industry: null, modules: [], capabilities: [] };
  }
  const profile = industryProfile(industry);
  return {
    industry,
    modules: input.modules ?? profile.modules,
    capabilities: input.capabilities ?? profile.capabilities,
  };
}

export function staffRoleCatalog(input: StaffRoleCatalogInput = {}): StaffRoleCatalog {
  const { industry, modules } = resolveIndustryContext(input);
  const unknownIndustry = industry === null;

  const management: StaffRoleOption[] = MANAGEMENT_ROLES.map((role) => ({
    role,
    group: "management_finance",
    label: roleLabel(role),
  }));

  const operations: StaffRoleOption[] = [];
  if (industry) {
    const hasSellingSurface = modules.includes("pos") || modules.includes("orders");
    if (hasSellingSurface) {
      operations.push({ role: "cashier", group: "operations", label: roleLabel("cashier") });
    }
    if (industry === "food_service") {
      if (modules.includes("waiter")) {
        operations.push({ role: "waiter", group: "operations", label: roleLabel("waiter") });
      }
      if (modules.includes("kitchen")) {
        operations.push({ role: "kitchen", group: "operations", label: roleLabel("kitchen") });
      }
    }
  }

  const groups: StaffRoleGroup[] = [
    { id: "management_finance", label: GROUP_LABELS.management_finance, roles: management },
    { id: "operations", label: GROUP_LABELS.operations, roles: operations },
  ].filter((group) => group.roles.length > 0) as StaffRoleGroup[];

  const roles = groups.flatMap((group) => group.roles);
  const allowedRoles = roles.map((option) => option.role);
  const defaultRole: Role = allowedRoles.includes("cashier")
    ? "cashier"
    : allowedRoles.includes("manager")
      ? "manager"
      : (allowedRoles[0] ?? "manager");

  const presets: StaffRolePreset[] = [];
  if (industry === "food_service") {
    // A preset is a single-select shortcut, so each chip names exactly the one
    // role it selects (the old «سالن و آشپزخانه» chip only ever picked waiter).
    if (allowedRoles.includes("waiter")) {
      presets.push({ id: "restaurant_waiter", label: roleLabel("waiter"), roles: ["waiter"] });
    }
    if (allowedRoles.includes("kitchen")) {
      presets.push({ id: "restaurant_kitchen", label: roleLabel("kitchen"), roles: ["kitchen"] });
    }
    if (allowedRoles.includes("cashier")) {
      presets.push({ id: "restaurant_counter", label: roleLabel("cashier"), roles: ["cashier"] });
    }
  } else if (industry && allowedRoles.includes("cashier")) {
    presets.push({ id: "sales_counter", label: roleLabel("cashier"), roles: ["cashier"] });
  }
  if (allowedRoles.includes("accountant")) {
    presets.push({ id: "finance", label: roleLabel("accountant"), roles: ["accountant"] });
  }

  return {
    industry,
    unknownIndustry,
    groups,
    roles,
    allowedRoles,
    defaultRole,
    presets,
  };
}

export function isStaffRoleEligible(
  role: string | null | undefined,
  input: StaffRoleCatalogInput = {},
): boolean {
  if (!role || role === "owner") return false;
  return staffRoleCatalog(input).allowedRoles.includes(role as Role);
}
