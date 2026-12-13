import { describe, expect, it } from "vitest";
import {
  EMPTY_SITE_PROFILE_STATE,
  siteProfileFailed,
  siteProfileHash,
  siteProfileSucceeded,
  validateSiteProfile,
  type SiteProfile,
} from "./site-profile";

const profile: SiteProfile = {
  schemaVersion: 1,
  location: {
    id: "b74b6234-5af6-4ba2-9cc7-1c6492c3e04b",
    name: "شعبه مرکزی",
    address: null,
    phone: "02100000000",
    timezone: "Asia/Tehran",
    businessDayStartMinutes: 1080,
    isActive: true,
  },
  features: { ai_assistant: false, reservations: true },
  apps: { growth: { state: "maintenance", note: null, availableFrom: null } },
  settings: {
    tax: { defaultRate: 9 },
    pricing: { defaultMarginPercent: 35, overheadMode: "automatic" },
    orderControls: { cashierDiscountLimitPercent: 10 },
    orderControlsBranch: {
      cashierDiscountLimitPercent: 5,
      wholeOrderVoidRequiresManager: false,
      postKitchenChangeRequiresManager: true,
    },
    uiInteraction: {
      version: 1,
      paymentConfirmation: "confirm-dialog",
      paymentHoldMs: 1000,
      addOnMode: "buttons",
      addOnHoldMs: 2000,
      doubleTapEnabled: false,
      doubleTapWindowMs: 300,
    },
    printDefaults: { receipt: { mode: "manual", notifications: "failures" } },
    printBranch: { kitchen: { mode: "automatic", notifications: "all" } },
  },
};

describe("validateSiteProfile", () => {
  it("accepts what the cloud sends", () => {
    expect(validateSiteProfile(JSON.parse(JSON.stringify(profile)))).toEqual(profile);
  });

  it("refuses a body it cannot trust, rather than applying part of it", () => {
    const bad = [
      null,
      { ...profile, schemaVersion: 2 },
      { ...profile, location: { ...profile.location, id: "x" } },
      { ...profile, location: { ...profile.location, businessDayStartMinutes: 1440 } },
      { ...profile, location: { ...profile.location, timezone: "" } },
      // Written into locations.timezone, a bad zone breaks app_business_date on the till.
      { ...profile, location: { ...profile.location, timezone: "Asia/Nowhere" } },
      { ...profile, location: { ...profile.location, timezone: "not a zone" } },
      // Intl resolves an offset, but Postgres reads a bare one as a POSIX zone with the sign inverted.
      { ...profile, location: { ...profile.location, timezone: "+03:30" } },
      { ...profile, location: { ...profile.location, timezone: "-0330" } },
      { ...profile, features: { ai_assistant: "no" } },
      { ...profile, apps: { growth: { state: 3, note: null, availableFrom: null } } },
      { ...profile, apps: { growth: { state: "available", note: 5, availableFrom: null } } },
      { ...profile, apps: { growth: "maintenance" } },
      { ...profile, apps: { growth: { state: "coming_soon", note: null, availableFrom: "1405-07-08" } } },
    ];
    for (const raw of bad) expect(validateSiteProfile(raw)).toBeNull();
  });

  it("drops an app the desktop does not know yet, and keeps the rest", () => {
    const newer = { ...profile, apps: { ...profile.apps, nosuchapp: { state: "available", note: null, availableFrom: null } } };
    expect(validateSiteProfile(newer)).toEqual(profile);
  });

  it("drops a state the desktop does not know yet, and keeps the rest", () => {
    const newer = { ...profile, apps: { ...profile.apps, crm: { state: "sunsetting", note: null, availableFrom: null } } };
    expect(validateSiteProfile(newer)).toEqual(profile);
  });

  it("accepts a feature switch the desktop does not know yet (the apply skips it)", () => {
    const newer = { ...profile, features: { ...profile.features, brand_new_flag: true } };
    expect(validateSiteProfile(newer)?.features).toEqual({ ...profile.features, brand_new_flag: true });
  });

  it("carries the cloud-owned business settings, clearing only what it sends as null", () => {
    const cleared = {
      ...profile,
      settings: { ...profile.settings, pricing: null },
    };
    expect(validateSiteProfile(cleared)?.settings).toEqual({
      tax: { defaultRate: 9 },
      pricing: null,
      orderControls: { cashierDiscountLimitPercent: 10 },
      orderControlsBranch: {
        cashierDiscountLimitPercent: 5,
        wholeOrderVoidRequiresManager: false,
        postKitchenChangeRequiresManager: true,
      },
      uiInteraction: {
        version: 1,
        paymentConfirmation: "confirm-dialog",
        paymentHoldMs: 1000,
        addOnMode: "buttons",
        addOnHoldMs: 2000,
        doubleTapEnabled: false,
        doubleTapWindowMs: 300,
      },
      printDefaults: { receipt: { mode: "manual", notifications: "failures" } },
      printBranch: { kitchen: { mode: "automatic", notifications: "all" } },
    });

    // An older cloud may send a subset; what it does not mention must be left
    // exactly as it was on the till.
    const partial = { ...profile, settings: { tax: { defaultRate: 10 } } };
    expect(validateSiteProfile(partial)?.settings).toEqual({ tax: { defaultRate: 10 } });

    // A cloud that predates settings replication sends no block at all.
    const { settings: _absent, ...withoutSettings } = profile;
    expect(validateSiteProfile(withoutSettings)?.settings).toBeUndefined();
  });

  it("refuses a malformed or oversized setting instead of applying a wrong tax rate", () => {
    const bad = [
      { ...profile, settings: "tax" },
      { ...profile, settings: { tax: 9 } },
      { ...profile, settings: { tax: [] } },
      { ...profile, settings: { tax: { defaultRate: "9" }, orderControls: "none" } },
      { ...profile, settings: { tax: { blob: "x".repeat(20_000) } } },
      // A print policy with a mode/notification the printer cannot act on, or a
      // document type it does not know, would silently change automatic printing.
      { ...profile, settings: { printDefaults: { receipt: { mode: "loud", notifications: "all" } } } },
      { ...profile, settings: { printBranch: { kitchen: { mode: "manual", notifications: "sometimes" } } } },
      { ...profile, settings: { printBranch: { nosuchdoc: { mode: "manual", notifications: "off" } } } },
      { ...profile, settings: { printDefaults: "receipt" } },
    ];
    for (const raw of bad) expect(validateSiteProfile(raw)).toBeNull();
  });

  it("validates the UI interaction policy before it lands", () => {
    expect(validateSiteProfile(profile)?.settings?.uiInteraction).toEqual(profile.settings!.uiInteraction);

    const ui = profile.settings!.uiInteraction as Record<string, unknown>;
    const bad = [
      { ...ui, version: 2 },
      { ...ui, paymentConfirmation: "tap" },
      { ...ui, paymentHoldMs: 500 },
      { ...ui, doubleTapWindowMs: 1000 },
      { ...ui, unknown: true },
      { ...ui, addOnMode: undefined },
    ];
    for (const uiInteraction of bad) {
      expect(validateSiteProfile({ ...profile, settings: { uiInteraction } }), JSON.stringify(uiInteraction)).toBeNull();
    }
  });

  it("validates the order-control policy at both scopes, accepting a legacy partial row", () => {
    expect(
      validateSiteProfile({ ...profile, settings: { orderControlsBranch: { cashierDiscountLimitPercent: 5 } } })
        ?.settings?.orderControlsBranch,
    ).toEqual({ cashierDiscountLimitPercent: 5 });
    expect(
      validateSiteProfile({ ...profile, settings: { orderControls: { cashierDiscountLimitPercent: 10 } } })?.settings
        ?.orderControls,
    ).toEqual({ cashierDiscountLimitPercent: 10 });

    const bad = [
      { cashierDiscountLimitPercent: 101 },
      { cashierDiscountLimitPercent: "10" },
      { wholeOrderVoidRequiresManager: "yes" },
      { cashierDiscountLimitPercent: 10, unexpected: true },
    ];
    for (const policy of bad) {
      expect(
        validateSiteProfile({ ...profile, settings: { orderControls: policy } }),
        `orderControls ${JSON.stringify(policy)}`,
      ).toBeNull();
      expect(
        validateSiteProfile({ ...profile, settings: { orderControlsBranch: policy } }),
        `orderControlsBranch ${JSON.stringify(policy)}`,
      ).toBeNull();
    }
  });

  it("accepts a payload from a cloud that predates the new fields, leaving them alone", () => {
    const { uiInteraction: _ui, orderControlsBranch: _branch, ...legacySettings } = profile.settings!;
    const validated = validateSiteProfile({ ...profile, settings: legacySettings });
    expect(validated?.settings).toEqual(legacySettings);
    expect(validated?.settings).not.toHaveProperty("uiInteraction");
    expect(validated?.settings).not.toHaveProperty("orderControlsBranch");
  });

  it("drops a setting field this desktop does not know, and keeps the rest", () => {
    const newer = { ...profile, settings: { ...profile.settings, loyalty: { earnRate: 1 } } };
    expect(validateSiteProfile(newer)?.settings).toEqual(profile.settings);
  });
});

describe("siteProfileHash", () => {
  it("does not depend on key order", () => {
    const reordered = { ...profile, features: { reservations: true, ai_assistant: false } };
    expect(siteProfileHash(reordered)).toBe(siteProfileHash(profile));
    expect(siteProfileHash({ ...profile, features: { ...profile.features, ai_assistant: true } })).not.toBe(siteProfileHash(profile));
  });

  it("changes when a replicated setting changes", () => {
    const changedTax = { ...profile, settings: { ...profile.settings, tax: { defaultRate: 10 } } };
    expect(siteProfileHash(changedTax)).not.toBe(siteProfileHash(profile));
  });

  it("changes when either operational policy changes", () => {
    const ui = profile.settings!.uiInteraction as Record<string, unknown>;
    const branch = profile.settings!.orderControlsBranch as Record<string, unknown>;
    const changedUi = { ...profile, settings: { ...profile.settings, uiInteraction: { ...ui, paymentHoldMs: 1200 } } };
    const changedBranch = {
      ...profile,
      settings: { ...profile.settings, orderControlsBranch: { ...branch, postKitchenChangeRequiresManager: false } },
    };
    expect(siteProfileHash(changedUi)).not.toBe(siteProfileHash(profile));
    expect(siteProfileHash(changedBranch)).not.toBe(siteProfileHash(profile));
  });
});

describe("site profile state", () => {
  const now = new Date("2026-09-30T12:00:00.000Z");

  it("records when a changed profile was applied and clears a failure", () => {
    const failed = siteProfileFailed(EMPTY_SITE_PROFILE_STATE, "HTTP 502", now, () => 0.5);
    const next = siteProfileSucceeded(failed, "h1", true, now);
    expect(next).toEqual({ hash: "h1", appliedAt: now.toISOString(), checkedAt: now.toISOString(), lastError: null, failures: 0, nextAttemptAt: null });
  });

  it("keeps the old applied time when nothing changed", () => {
    const applied = siteProfileSucceeded(EMPTY_SITE_PROFILE_STATE, "h1", true, new Date("2026-09-29T00:00:00.000Z"));
    expect(siteProfileSucceeded(applied, "h1", false, now).appliedAt).toBe("2026-09-29T00:00:00.000Z");
  });

  it("keeps the last copy and backs off on failure", () => {
    const applied = siteProfileSucceeded(EMPTY_SITE_PROFILE_STATE, "h1", true, now);
    const failed = siteProfileFailed(applied, "site_profile_rejected: HTTP 404", now, () => 0.5);
    expect(failed.hash).toBe("h1");
    expect(failed.failures).toBe(1);
    expect(failed.lastError).toBe("site_profile_rejected: HTTP 404");
    expect(Date.parse(failed.nextAttemptAt!)).toBeGreaterThan(now.getTime());
  });
});
