/**
 * Issue #1507 (G1) — the «ارز و تسعیر» capability map. The controls the
 * screen draws must match what the API routes check, so this maps the same
 * permission keys and pins the base role presets.
 */
import { describe, expect, it } from "vitest";
import { PERMISSIONS, roleBasePermissions } from "@/lib/permissions";
import { multicurrencyCapabilitiesFor } from "./multicurrency-capabilities";

describe("multicurrencyCapabilitiesFor", () => {
  it("grants nothing to a member with no ledger keys", () => {
    expect(multicurrencyCapabilitiesFor([])).toEqual({
      view: false,
      post: false,
      manageSettings: false,
      exportReports: false,
    });
  });

  it("maps each permission key to its own capability and nothing else", () => {
    const only = (key: string) => multicurrencyCapabilitiesFor([key]);
    expect(only(PERMISSIONS.ledgerView)).toEqual({
      view: true,
      post: false,
      manageSettings: false,
      exportReports: false,
    });
    expect(only(PERMISSIONS.ledgerPost)).toEqual({
      view: false,
      post: true,
      manageSettings: false,
      exportReports: false,
    });
    expect(only(PERMISSIONS.settingsManage)).toEqual({
      view: false,
      post: false,
      manageSettings: true,
      exportReports: false,
    });
    expect(only(PERMISSIONS.reportsExport)).toEqual({
      view: false,
      post: false,
      manageSettings: false,
      exportReports: true,
    });
  });

  it("keeps a ledger viewer read-only", () => {
    expect(multicurrencyCapabilitiesFor([PERMISSIONS.ledgerView])).toMatchObject({
      view: true,
      post: false,
      manageSettings: false,
      exportReports: false,
    });
  });

  it("gives the accountant posting and report export", () => {
    expect(multicurrencyCapabilitiesFor(roleBasePermissions("accountant"))).toMatchObject({
      view: true,
      post: true,
      exportReports: true,
    });
  });

  it("gives the administrator settings management too", () => {
    expect(multicurrencyCapabilitiesFor(roleBasePermissions("admin"))).toMatchObject({
      view: true,
      post: true,
      manageSettings: true,
      exportReports: true,
    });
  });
});
