import { NextRequest, NextResponse } from "next/server";
import { withoutTenantScopeTransaction } from "@/lib/db";
import { platformAiAuditMeta } from "@/lib/platform-ai-audit-meta";
import {
  listAiWidgetTemplates,
  saveAiWidgetTemplate,
} from "@/lib/ai-widget-admin";
import { isWidgetTemplateId, widgetTemplateIndustryOptions } from "@/lib/ai-widget-template-policy";
import {
  platformAudit,
  requirePlatformCapability,
  withPlatformScope,
} from "@/lib/platform-auth";

/**
 * Issue #799 §22 — the platform's recommended AI widgets.
 *
 * `ai_widget_templates` rows with `business_id IS NULL` are the platform
 * catalogue: what a business of an industry is *offered* under its AI chat,
 * never imposed. Reading is `ai.read` like the rest of the platform AI console;
 * writing is `ai.config.manage` (owner-only), because a prompt written here is
 * executed against every tenant of that industry and a mis-scoped
 * `required_permissions` value would quietly withhold the offer from everyone.
 *
 * Nothing here touches `ai_widgets`: a member's own widgets stay theirs, which
 * is §22's second sentence and the reason this route has no tenant branch at
 * all.
 */
export const GET = withPlatformScope(async () => {
  const { error } = await requirePlatformCapability("ai.read");
  if (error) return error;
  const templates = await listAiWidgetTemplates();
  return NextResponse.json({ templates, industries: widgetTemplateIndustryOptions() }, { headers: { "Cache-Control": "no-store" } });
});

export const POST = withPlatformScope(async (request: NextRequest) => {
  const { session, error } = await requirePlatformCapability("ai.config.manage");
  if (error) return error;

  const body: unknown = await request.json().catch(() => null);
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: "invalid_request" }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  if (input.id != null && !isWidgetTemplateId(input.id)) {
    return NextResponse.json({ error: "template_not_found" }, { status: 404 });
  }
  // The store's query() is pinned to this platform transaction, including the audit.
  return withoutTenantScopeTransaction("platform:ai-widget-template.save", async (client) => {
    const result = await saveAiWidgetTemplate(session.padmin, input);
    if (!result.ok) {
      const status = result.error === "template_not_found" ? 404 : result.error === "version_conflict" ? 409 : 400;
      return NextResponse.json({ error: result.error, fields: result.fields }, { status });
    }

    await platformAudit({
      ...platformAiAuditMeta(request),
      adminId: session.padmin,
      action: input.id ? "ai_widget_template.update" : "ai_widget_template.create",
      entity: "ai_widget_templates",
      entityId: result.template.id,
      payload: {
        name: result.template.name,
        industry: result.template.industry,
        sourceApp: result.template.sourceApp,
        enabled: result.template.enabled,
        requiredPermissions: result.template.requiredPermissions,
      },
    }, client);

    return NextResponse.json({ template: result.template }, { status: input.id ? 200 : 201 });
  });
});
