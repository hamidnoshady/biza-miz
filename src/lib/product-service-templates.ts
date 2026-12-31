import { query, withTenant, withTenantTransaction } from "@/lib/db";
import type { ServiceTemplate, ServiceTemplateInput } from "@/lib/product-service-template-input";

/** Scope must come from authorized member/connector branch resolution, not input. */
export interface ServiceTemplateScope {
  businessId: string;
  locationId: string;
}

export interface ServiceTemplateWriteScope extends ServiceTemplateScope {
  userId: string;
}

type TemplateRow = ServiceTemplate & Record<string, unknown>;
const TEMPLATE_COLUMNS = `id, name, kind, description, price_rial::text AS "priceRial", is_active AS "isActive"`;

export async function listServiceTemplates({ businessId, locationId }: ServiceTemplateScope): Promise<ServiceTemplate[]> {
  return withTenant(businessId, async () => {
    const { rows } = await query<TemplateRow>(
      `SELECT ${TEMPLATE_COLUMNS} FROM product_service_templates
       WHERE business_id = $1 AND location_id = $2 ORDER BY name, id`,
      [businessId, locationId],
    );
    return rows;
  }, { locationId });
}

export async function getServiceTemplate({ businessId, locationId }: ServiceTemplateScope, id: string): Promise<ServiceTemplate | null> {
  return withTenant(businessId, async () => {
    const { rows } = await query<TemplateRow>(
      `SELECT ${TEMPLATE_COLUMNS} FROM product_service_templates
       WHERE business_id = $1 AND location_id = $2 AND id = $3`,
      [businessId, locationId, id],
    );
    return rows[0] ?? null;
  }, { locationId });
}

async function auditTemplate(
  scope: ServiceTemplateWriteScope,
  action: "created" | "updated",
  after: ServiceTemplate,
  before: ServiceTemplate | null = null,
): Promise<void> {
  await query(
    `INSERT INTO audit_log (business_id, location_id, user_id, action, entity, entity_id, payload)
     VALUES ($1, $2, $3, $4, 'product_service_template', $5, $6)`,
    [scope.businessId, scope.locationId, scope.userId, `product.service_template.${action}`, after.id, JSON.stringify({ before, after })],
  );
}

export async function createServiceTemplate(scope: ServiceTemplateWriteScope, input: ServiceTemplateInput): Promise<ServiceTemplate> {
  const { businessId, locationId, userId } = scope;
  return withTenantTransaction(businessId, async () => {
    const { rows } = await query<TemplateRow>(
      `INSERT INTO product_service_templates (business_id, location_id, name, kind, description, price_rial, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${TEMPLATE_COLUMNS}`,
      [businessId, locationId, input.name, input.kind, input.description, input.priceRial, input.isActive],
    );
    const template = rows[0];
    await auditTemplate(scope, "created", template);
    return template;
  }, { locationId, userId });
}

export async function updateServiceTemplate(scope: ServiceTemplateWriteScope, id: string, input: ServiceTemplateInput): Promise<ServiceTemplate | null> {
  const { businessId, locationId, userId } = scope;
  return withTenantTransaction(businessId, async () => {
    const { rows: [before] } = await query<TemplateRow>(
      `SELECT ${TEMPLATE_COLUMNS} FROM product_service_templates
       WHERE business_id = $1 AND location_id = $2 AND id = $3 FOR UPDATE`,
      [businessId, locationId, id],
    );
    if (!before) return null;
    if (before.name === input.name && before.kind === input.kind && before.description === input.description
      && before.priceRial === input.priceRial && before.isActive === input.isActive) return before;

    const { rows: [after] } = await query<TemplateRow>(
      `UPDATE product_service_templates SET name = $4, kind = $5, description = $6,
       price_rial = $7, is_active = $8, updated_at = now()
       WHERE business_id = $1 AND location_id = $2 AND id = $3 RETURNING ${TEMPLATE_COLUMNS}`,
      [businessId, locationId, id, input.name, input.kind, input.description, input.priceRial, input.isActive],
    );
    await auditTemplate(scope, "updated", after, before);
    return after;
  }, { locationId, userId });
}
