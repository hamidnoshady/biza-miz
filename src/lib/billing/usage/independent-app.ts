import type { PoolClient } from "../../db";
import { appendUsageEvent } from "../runtime";

const resourceMeters = {
  crm_deal: { key: "crm.deal_created", unit: "deal" },
  growth_campaign: { key: "growth.campaign_activated", unit: "campaign" },
} as const;

export async function recordIndependentAppUsage(
  client: PoolClient,
  businessId: string,
  resource: keyof typeof resourceMeters,
  resourceId: string,
): Promise<void> {
  const { rows } = await client.query<{ enrolled: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM business_commercial_policies p JOIN businesses b ON b.id = p.business_id
       WHERE p.business_id = $1 AND p.independent_apps AND b.plan NOT IN ('pro', 'business')
     ) AS enrolled`,
    [businessId],
  );
  if (!rows[0]?.enrolled) return;

  const meter = resourceMeters[resource];
  const result = await appendUsageEvent({
    eventId: resource + ":" + resourceId,
    businessId,
    meterKey: meter.key,
    source: "platform",
    resource,
    resourceId,
    quantity: 1,
    unit: meter.unit,
  }, client);
  if (result.status === "rejected") throw new Error(result.code);
}
