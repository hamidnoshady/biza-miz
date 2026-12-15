/**
 * Issue #808 §8 — the wizard assistant must follow the business's own step
 * list, not F&B's.
 *
 * The setup assistant (`mode: "wizard"`) is offered on every `/setup/*` page
 * and can propose `setup.*` actions. Before this scoping it saw the whole
 * catalogue whatever the industry, so a jewelry owner could be walked into
 * creating menu items and picking an inventory-costing method — steps their own
 * wizard never shows, whose tables (`menu_items`, `inventory.costing`) their
 * business does not use. The rule is one line: a setup action survives only if
 * its `wizardStep` is in `wizardStepsForIndustry(industry)`.
 *
 * The pair of assertions that matter most: the *prompt* and the *tool enum* say
 * the same thing (a model that is told one thing and allowed another will
 * mislead the owner), and both are unchanged when no industry is supplied.
 */
import { describe, expect, it } from "vitest";
import {
  ACTION_CATALOG,
  BASE_ACTION_TYPES,
  buildSystemPrompt,
  toolDefinitions,
  wizardActionTypesForIndustry,
  type ActionType,
} from "./ai";
import { getSetupFieldSchema } from "./setup-fields";
import { ENABLED_INDUSTRIES } from "./industries";
import { industryNeedsSellableMenu, wizardStepsForIndustry } from "./wizard-steps";

/** Every setup.* action in the catalogue, with the wizard step it belongs to. */
const SETUP_ACTIONS = (Object.keys(ACTION_CATALOG) as ActionType[]).filter(
  (type) => ACTION_CATALOG[type].wizardStep,
);

/** The step ids whose setup actions survive for one industry. */
function survivingSteps(industry: Parameters<typeof wizardStepsForIndustry>[0]): Set<string> {
  return new Set(
    wizardActionTypesForIndustry(BASE_ACTION_TYPES, industry)
      .filter((type) => ACTION_CATALOG[type]?.wizardStep)
      .map((type) => ACTION_CATALOG[type].wizardStep as string),
  );
}

describe("wizardActionTypesForIndustry", () => {
  it("drops F&B-only setup actions for trade-goods businesses", () => {
    const types = wizardActionTypesForIndustry(BASE_ACTION_TYPES, "jewelry");
    expect(types).toContain("setup.business");
    expect(types).toContain("setup.accounts");
    expect(types).toContain("setup.tax");
    expect(types).not.toContain("setup.costing");
    expect(types).not.toContain("setup.menu.category");
    expect(types).not.toContain("setup.menu.item");
    // Non-setup actions (reports, menu edits in the normal app) are untouched.
    expect(types).toContain("menu.item.priceUpdate");
  });

  it("keeps every setup action for food service", () => {
    const types = wizardActionTypesForIndustry(BASE_ACTION_TYPES, "food_service");
    for (const type of SETUP_ACTIONS) expect(types).toContain(type);
  });

  it("is a no-op without an industry", () => {
    expect(wizardActionTypesForIndustry(BASE_ACTION_TYPES, null)).toEqual(BASE_ACTION_TYPES);
    expect(wizardActionTypesForIndustry(BASE_ACTION_TYPES, undefined)).toEqual(BASE_ACTION_TYPES);
  });

  it("never offers a step the industry's wizard does not walk (all enabled industries)", () => {
    for (const industry of ENABLED_INDUSTRIES) {
      const walked = new Set<string>(wizardStepsForIndustry(industry));
      // #1580 — the legacy `menu` id stays proposable exactly where a sellable
      // menu is still a POS prerequisite, even though it is no longer a page.
      if (industryNeedsSellableMenu(industry)) walked.add("menu");
      for (const step of survivingSteps(industry)) {
        expect(walked.has(step), `${industry} → ${step}`).toBe(true);
      }
      // The three steps every shape keeps are always proposable.
      expect(survivingSteps(industry).has("business")).toBe(true);
      expect(survivingSteps(industry).has("accounts")).toBe(true);
      expect(survivingSteps(industry).has("tax")).toBe(true);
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

  it("keeps the dashboard's propose_action catalogue unchanged", () => {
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
