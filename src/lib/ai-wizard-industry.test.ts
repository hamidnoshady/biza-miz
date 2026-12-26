/** #808, #1586, #1724 — industry-scoped drafts, never direct setup writes. */
import { describe, expect, it } from "vitest";
import { buildSystemPrompt, toolDefinitions } from "./ai";
import { getSetupFieldSchema } from "./setup-fields";
import { ENABLED_INDUSTRIES } from "./industries";
import { wizardStepsForIndustry } from "./wizard-steps";

describe("industry-scoped wizard", () => {
  it("keeps industry-specific steps and never offers direct mutations, even for food service", () => {
    for (const industry of [...ENABLED_INDUSTRIES, null, undefined]) {
      const prompt = buildSystemPrompt({ mode: "wizard", industry });
      const tools = toolDefinitions("wizard", { industry, wizardSchema: getSetupFieldSchema("business") });
      const names = tools.map((tool) => tool.function.name);
      expect(names, industry ?? "unscoped").not.toContain("propose_action");
      expect(names).toContain("propose_setup_fields");
      expect(prompt).not.toMatch(/\bsetup\.(business|accounts|tax|costing|menu\.)/);
      if (industry) {
        const steps = wizardStepsForIndustry(industry);
        expect(steps).toEqual(expect.arrayContaining(["business", "accounts", "tax"]));
        expect(prompt).toContain("مراحل راه‌اندازی");
      }
    }
  });
});

describe("wizard field-patch tool (GitHub #1586)", () => {
  it("never offers propose_action in wizard mode and offers typed field patches only", () => {
    const wiz = toolDefinitions("wizard", { industry: "food_service" }).map((tool) => tool.function.name);
    expect(wiz).not.toContain("propose_action");

    const schema = getSetupFieldSchema("business");
    expect(schema).not.toBeNull();
    const tools = toolDefinitions("wizard", { industry: "food_service", wizardSchema: schema });
    const fieldTool = tools.find((tool) => tool.function.name === "propose_setup_fields");
    expect(fieldTool).toBeDefined();
    const parameters = fieldTool!.function.parameters as {
      properties: { fields: { properties: Record<string, unknown>; additionalProperties: boolean } };
      required: string[];
    };
    expect(parameters.properties.fields.properties).toHaveProperty("businessName");
    expect(parameters.properties.fields.additionalProperties).toBe(false);
    expect(parameters.required).toContain("fields");
  });

  it("keeps the dashboard on propose_action, not setup patches", () => {
    const dash = toolDefinitions("dashboard", { industry: "jewelry" }).map((tool) => tool.function.name);
    expect(dash).toContain("propose_action");
    expect(dash).not.toContain("propose_setup_fields");
  });
});

describe("wizard system prompt", () => {
  it("states the business's own step list and points trades at their catalogue door", () => {
    const prompt = buildSystemPrompt({ mode: "wizard", industry: "jewelry" });
    expect(prompt).toMatch(/مراحل راه‌اندازی[^\n]*اطلاعات کسب‌وکار/);
    expect(prompt).toContain("پنل محصولات");
    expect(prompt).not.toContain("setup.menu.item");
    expect(prompt).not.toContain("setup.costing");
  });

  it("lists F&B's steps — the menu is inside the one import step now", () => {
    const prompt = buildSystemPrompt({ mode: "wizard", industry: "food_service" });
    expect(prompt).toMatch(/مراحل راه‌اندازی[^\n]*ورود اطلاعات[^\n]*مقصد پشتیبان‌گیری/);
    expect(prompt).not.toMatch(/مراحل راه‌اندازی[^\n]*ورود منو/);
  });

  it("renders the current step's schema/values and only the field-patch tool", () => {
    const prompt = buildSystemPrompt({
      mode: "wizard",
      currentStep: "tax",
      wizardSchemaLines: "فیلد defaultRate الزامی است",
    });
    expect(prompt).toContain("فیلد defaultRate الزامی است");
    expect(prompt).toContain("propose_setup_fields");
    expect(prompt).not.toContain("انواع عملیات مجاز برای propose_action");
  });

  it("keeps the field-patch instruction when no industry is known", () => {
    const prompt = buildSystemPrompt({ mode: "wizard" });
    expect(prompt).not.toContain("مراحل راه‌اندازی");
    expect(prompt).toContain("propose_setup_fields");
  });
});
