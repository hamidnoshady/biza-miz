import { describe, expect, it } from "vitest";
import {
  appOptionOverrides,
  getSetupFieldSchema,
  mergeSetupPatch,
  missingSetupFields,
  modelSafeSetupValues,
  nextSetupQuestion,
  normalizeSetupFieldValue,
  pickPersistableValues,
  sanitizeSetupFieldPatch,
  schemaField,
  schemaForServiceWizardStep,
  setupFieldSchemaSteps,
  setupSchemaPromptLines,
  setupStepComplete,
  validateSetupValues,
} from "./setup-fields";

describe("setup field schema registry", () => {
  it("declares unique immutable field ids and valid option lists for every schema", () => {
    for (const step of setupFieldSchemaSteps()) {
      const schema = getSetupFieldSchema(step)!;
      const ids = schema.fields.map((field) => field.id);
      expect(new Set(ids).size, step).toBe(ids.length);
      for (const field of schema.fields) {
        expect(field.label.length, `${step}.${field.id}`).toBeGreaterThan(0);
        expect(field.question.length, `${step}.${field.id}`).toBeGreaterThan(0);
        if (field.options) {
          const values = field.options.map((option) => option.value);
          expect(new Set(values).size, `${step}.${field.id}`).toBe(values.length);
        }
        if (field.persist === false) expect(field.aiFillable, `${step}.${field.id}`).toBe(false);
      }
    }
  });

  it("returns null for steps the assistant has no form fields for", () => {
    expect(getSetupFieldSchema("accounts")).toBeNull();
    expect(getSetupFieldSchema(null)).toBeNull();
  });

  it("never lets AI fill or persist login credentials", () => {
    const schema = getSetupFieldSchema("users")!;
    for (const id of ["password", "pin"]) {
      const field = schemaField(schema, id)!;
      expect(field.aiFillable).toBe(false);
      expect(field.persist).toBe(false);
      expect(field.sensitive).toBe(true);
    }
  });
});

describe("normalization and validation", () => {
  const schema = getSetupFieldSchema("business")!;

  it("normalizes Persian digits, decimal separators, booleans, time and phone", () => {
    const tax = getSetupFieldSchema("tax")!;
    expect(normalizeSetupFieldValue(schemaField(tax, "defaultRate")!, "۱۲٫۵")).toEqual({
      ok: true,
      value: 12.5,
    });
    expect(normalizeSetupFieldValue(schemaField(tax, "defaultRate")!, "abc")).toEqual({
      ok: false,
      code: "invalid_number",
    });
    expect(
      normalizeSetupFieldValue({ id: "enabled", label: "x", question: "x", kind: "boolean" }, "بله"),
    ).toEqual({ ok: true, value: true });
    const backup = getSetupFieldSchema("backup")!;
    expect(normalizeSetupFieldValue(schemaField(backup, "anchorTime")!, "۳:۵")).toEqual({
      ok: true,
      value: "03:05",
    });
    expect(normalizeSetupFieldValue(schemaField(schema, "phone")!, "۰۹۱۲ ۱۲۳ ۴۵۶۷")).toEqual({
      ok: true,
      value: "09121234567",
    });
    expect(normalizeSetupFieldValue(schemaField(schema, "email")!, " OWNER@Example.IR ")).toEqual({
      ok: true,
      value: "owner@example.ir",
    });
  });

  it("rejects options outside the allow-list and values over max length", () => {
    const currency = schemaField(schema, "currencyDisplay")!;
    expect(normalizeSetupFieldValue(currency, "usd")).toEqual({ ok: false, code: "invalid_option" });
    expect(normalizeSetupFieldValue(currency, "rial")).toEqual({ ok: true, value: "rial" });
    const name = schemaField(schema, "businessName")!;
    expect(normalizeSetupFieldValue(name, "x".repeat(201))).toEqual({
      ok: false,
      code: "field_too_long",
    });
  });

  it("validates required fields and conditional user credentials", () => {
    expect(validateSetupValues(schema, {}).errors).toEqual({
      businessName: "required",
      locationName: "required",
      currencyDisplay: "required",
    });
    expect(
      setupStepComplete(schema, {
        businessName: "کافه بهار",
        locationName: "مرکزی",
        currencyDisplay: "toman",
      }),
    ).toBe(true);

    const users = getSetupFieldSchema("users")!;
    expect(missingSetupFields(users, { role: "manager", fullName: "سارا", email: "s@example.ir" }, {})).toContainEqual({
      field: "password",
      code: "required",
    });
    expect(
      validateSetupValues(
        users,
        { role: "manager", fullName: "سارا", email: "s@example.ir", password: "short" },
        {},
      ).errors.password,
    ).toBe("weak_password");
    expect(
      setupStepComplete(
        users,
        { role: "cashier", fullName: "علی", pin: "1234", email: "", password: "" },
        {},
      ),
    ).toBe(true);
    expect(
      validateSetupValues(users, { role: "cashier", fullName: "علی", pin: "12" }, {}).errors.pin,
    ).toBe("invalid_pin");
  });

  it("treats zero apps as a valid explicit selection and respects runtime option overrides", () => {
    const apps = getSetupFieldSchema("apps")!;
    expect(setupStepComplete(apps, { selectedApps: [] }, {})).toBe(true);
    expect(
      setupStepComplete(
        apps,
        { selectedApps: ["crm"] },
        { optionOverrides: { apps: [{ value: "accounting", label: "حسابداری" }] } },
      ),
    ).toBe(false);
    const overrides = appOptionOverrides([{ key: "crm", label: "CRM", selectable: true }]);
    expect(setupStepComplete(apps, { selectedApps: ["crm"] }, { optionOverrides: overrides })).toBe(true);
  });
});

describe("next question and model safety", () => {
  it("asks the first missing askable field and skips manual-only credentials", () => {
    const users = getSetupFieldSchema("users")!;
    const first = nextSetupQuestion(users, {}, {});
    expect(first?.field.id).toBe("role");
    const next = nextSetupQuestion(users, { role: "manager", fullName: "سارا" }, {});
    expect(next?.field.id).toBe("email");
    // Password is required for a manager role but is never asked conversationally.
    const afterEmail = nextSetupQuestion(
      users,
      { role: "manager", fullName: "سارا", email: "s@example.ir" },
      {},
    );
    expect(afterEmail).toBeNull();
  });

  it("masks sensitive values and omits credentials from model context", () => {
    const schema = getSetupFieldSchema("business")!;
    const safe = modelSafeSetupValues(
      schema,
      { businessName: "کافه بهار", phone: "09121234567", email: "a@b.ir", taxId: "123" },
      {},
    );
    expect(safe.businessName).toBe("کافه بهار");
    expect(safe.phone).toBe("[ثبت شده]");
    expect(safe.email).toBe("[ثبت شده]");
    expect(safe.taxId).toBe("[ثبت شده]");

    const users = getSetupFieldSchema("users")!;
    const userSafe = modelSafeSetupValues(
      users,
      { role: "cashier", fullName: "علی", pin: "1234", password: "secret-password" },
      {},
    );
    expect(userSafe).not.toHaveProperty("pin");
    expect(userSafe).not.toHaveProperty("password");
    const lines = setupSchemaPromptLines(
      users,
      { role: "manager", fullName: "سارا", email: "s@example.ir", password: "secret-password" },
      {},
    ).join("\n");
    expect(lines).not.toContain("secret-password");
    expect(lines).not.toContain("s@example.ir");
    expect(lines).toContain("فقط دستی");
  });
});

describe("sanitizeSetupFieldPatch", () => {
  const business = getSetupFieldSchema("business")!;

  it("accepts valid typed fields and rejects unknown/invalid/credential fields", () => {
    const result = sanitizeSetupFieldPatch(
      business,
      {
        businessName: " کافه بهار ",
        phone: "۰۹۱۲۱۲۳۴۵۶۷",
        currencyDisplay: "rial",
        endpoint: "/api/evil",
        email: "not-an-email",
      },
      {},
    );
    expect(result.accepted).toEqual({
      businessName: "کافه بهار",
      phone: "09121234567",
      currencyDisplay: "rial",
    });
    expect(result.rejected).toContainEqual({ field: "endpoint", code: "unknown_field" });
    expect(result.rejected).toContainEqual({ field: "email", code: "invalid_email" });
    expect(result.needsReview).toContain("phone");
  });

  it("rejects credentials and non-array patches", () => {
    const users = getSetupFieldSchema("users")!;
    const result = sanitizeSetupFieldPatch(users, { password: "secret", pin: "1234", fullName: "علی" }, {});
    expect(result.accepted).toEqual({ fullName: "علی" });
    expect(result.rejected).toEqual([
      { field: "password", code: "ai_not_allowed" },
      { field: "pin", code: "ai_not_allowed" },
    ]);
    expect(sanitizeSetupFieldPatch(users, ["nope"], {}).rejected[0]?.code).toBe("invalid_patch");
  });

  it("preserves provenance per field and persists only persistable values", () => {
    const users = getSetupFieldSchema("users")!;
    const merged = mergeSetupPatch(
      users,
      { fullName: "قبلی", role: "cashier" },
      { fullName: { source: "manual", updatedAt: "2026-01-01T00:00:00.000Z" } },
      { fullName: "جدید", email: "a@b.ir" },
      "ai",
      "user-1",
      "2026-01-02T00:00:00.000Z",
    );
    expect(merged.values).toMatchObject({ fullName: "جدید", email: "a@b.ir", role: "cashier" });
    expect(merged.fieldMeta.fullName).toMatchObject({
      source: "ai",
      updatedBy: "user-1",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(merged.fieldMeta.email).toMatchObject({ source: "ai", sensitive: true, needsReview: true });
    expect(
      pickPersistableValues(users, {
        role: "cashier",
        fullName: "علی",
        pin: "1234",
        password: "secret",
      }),
    ).toEqual({ role: "cashier", fullName: "علی" });
  });
});

describe("schemaForServiceWizardStep", () => {
  it("maps the canonical service wizard fields into the shared schema shape", () => {
    const schema = schemaForServiceWizardStep({
      key: "fiscal",
      title: "سال مالی",
      description: "x",
      fields: [
        { key: "fiscalYear", label: "سال مالی", kind: "number", required: true, maxLength: 4 },
        {
          key: "moneyUnit",
          label: "واحد",
          kind: "select",
          required: true,
          options: [{ value: "toman", label: "تومان" }],
        },
      ],
    });
    expect(schema.step).toBe("app_setup");
    expect(schema.fields.map((field) => field.id)).toEqual(["fiscalYear", "moneyUnit"]);
    expect(schema.fields[1]?.options).toEqual([{ value: "toman", label: "تومان" }]);
  });
});
