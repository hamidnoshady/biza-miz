/**
 * The approved V20 auth redesign's source-level contracts.
 *
 * These assertions guard the things that are easy to lose in a later edit and
 * that runtime tests alone would not notice: no demo OTP/PIN/secret/preview
 * chrome may ship, every screen uses the shared V20 shell, 2FA renders the
 * server's real QR/secret/recovery codes, and the business setup wizard maps to
 * the real onboarding/setup endpoints and registry rather than a second
 * hardcoded catalogue.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

const PRODUCTION_AUTH_FILES = [
  "src/components/auth/auth-v20-shell.tsx",
  "src/components/auth/account-login-form.tsx",
  "src/components/auth/phone-otp-step.tsx",
  "src/components/auth/mfa-step.tsx",
  "src/components/auth/phone-password-recovery.tsx",
  "src/components/auth/business-picker.tsx",
  "src/components/auth/pin-pad.tsx",
  "src/components/auth/cloud-login-button.tsx",
  "src/app/login/login-form.tsx",
  "src/app/signup/signup-form.tsx",
  "src/app/signup/page.tsx",
  "src/app/onboarding/onboarding-wizard.tsx",
  "src/app/setup/layout.tsx",
  "src/app/setup/setup-theme-toggle.tsx",
];

describe("V20 auth redesign — production hygiene", () => {
  it("ships no demo PIN/OTP/secret, no sample store and no preview dock", () => {
    const banned = [
      /پین نمونه/,
      /کد نمونه/,
      /کد ۶ رقمی نمونه/,
      /فروشگاه نمونه/,
      /کنترل‌های پیش‌نمایش/,
      /previewTrigger|previewDrawer/,
      /کد.*123456/,
      /JBSW-Y3DP/,
      /BZMZ-/,
    ];
    const offenders: string[] = [];
    for (const file of PRODUCTION_AUTH_FILES) {
      const text = read(file);
      for (const pattern of banned) {
        const hit = text.match(pattern);
        if (hit) offenders.push(`${file}: ${hit[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("wires the login/signup/2FA screens to the real auth endpoints and options", () => {
    const login = read("src/app/login/login-form.tsx");
    const account = read("src/components/auth/account-login-form.tsx");
    const otp = read("src/components/auth/phone-otp-step.tsx");
    const mfa = read("src/components/auth/mfa-step.tsx");
    const signup = read("src/app/signup/signup-form.tsx");

    expect(login).toContain("/api/auth/pin-login/roster");
    expect(login).toContain("/api/auth/pin-login");
    expect(login).toContain("/api/auth/webauthn/login/options");
    expect(login).toContain("AuthV20Shell");
    expect(account).toContain("/api/auth/login");
    expect(account).toContain("/api/auth/phone-otp/request");
    expect(account).toContain("/api/auth/mfa/challenge");
    expect(account).toContain("/api/auth/mfa/enrol");
    expect(otp).toContain("/api/auth/phone-otp/verify");
    expect(otp).toContain("trustDevice: true");
    expect(otp).toContain("remember: true");
    expect(account).toContain("/api/auth/mfa/verify");
    expect(mfa).toContain("endpointPrefix}/verify");
    expect(mfa).toContain("endpointPrefix}/enrol");
    expect(mfa).toContain("enrolment?.totpQr");
    expect(mfa).toContain("issuedRecoveryCodes");
    expect(signup).toContain("/api/auth/signup/request");
    expect(signup).toContain("/api/auth/signup/verify");
    expect(read("src/components/auth/phone-password-recovery.tsx")).toContain(
      "/api/auth/password-recovery/verify",
    );
  });

  it("renders the signup maintenance state from the real server gate", () => {
    const page = read("src/app/signup/page.tsx");
    const form = read("src/app/signup/signup-form.tsx");
    expect(page).toContain("loadSignupGate");
    expect(page).toContain("maintenanceMessage");
    expect(form).toContain("signup_maintenance");
    expect(form).toContain("maintenanceMessage");
  });

  it("keeps the onboarding/setup mapping on the canonical flows and app registry", () => {
    const onboarding = read("src/app/onboarding/onboarding-wizard.tsx");
    const apps = read("src/app/setup/apps/page.tsx");
    const appSetup = read("src/app/setup/app-setup/page.tsx");
    const layout = read("src/app/setup/layout.tsx");

    expect(onboarding).toContain('"/api/onboarding"');
    expect(onboarding).toContain("AuthV20Shell");
    expect(apps).toContain('"/api/setup/apps"');
    expect(appSetup).toContain("/api/services/app/${activeKey}/wizard");
    expect(layout).toContain("setup-v20.module.css");
    expect(layout).toContain("StepNav");
    // No second catalogue or prototype fixture app keys may exist here.
    for (const source of [onboarding, apps, appSetup]) {
      expect(source).not.toMatch(/BIZ_APPS|const INDUSTRIES\b|defaults:\s*\[/);
      expect(source).not.toMatch(/mockImportBtn|فایل نمونه \(۴۸ کالا\)/);
    }
    // 2FA never blocks signup completion.
    expect(onboarding).not.toContain("wizOpen2faBtn");
    expect(onboarding).not.toContain("open2faSetup");
  });

  it("uses the shared V20 shell on every entry screen", () => {
    for (const file of [
      "src/app/login/login-form.tsx",
      "src/app/signup/signup-form.tsx",
      "src/app/onboarding/onboarding-wizard.tsx",
    ]) {
      expect(read(file)).toContain("AuthV20Shell");
    }
  });
});
