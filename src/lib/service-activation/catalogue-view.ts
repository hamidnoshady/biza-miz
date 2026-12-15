/**
 * Issue #1041 §E.1 / issue #1673 — the Superadmin service-tariff catalogue
 * read, shared by the console route and the platform MCP tool.
 *
 * One composition over the canonical services (published agent list, current
 * tariff per service, retention policy per service, and every price version),
 * so `GET /api/platform/services` and the MCP `list_service_catalogue` tool
 * cannot drift apart. Read-only: publishing a tariff or editing a retention
 * window is a separate, separately-audited write.
 */
import { listSystemAgents } from "../ai-system-agents";
import { serviceCatalogue, setupFeeRial } from "./catalog";
import { listServicePrices } from "./pricing-service";
import { listRetentionPolicies } from "./retention-service";

export async function readServiceAdminCatalogue() {
  const [prices, policies, publishedAgents] = await Promise.all([
    listServicePrices(),
    listRetentionPolicies(),
    // Every *published* agent is priceable — including one with no tariff yet,
    // so the first tariff for a brand-new agent is reachable from this console
    // (an unpriced agent is ineligible, never invisible).
    listSystemAgents("published"),
  ]);
  const current = prices.filter((row) => row.current);
  const definitions = serviceCatalogue({
    publishedAgents: publishedAgents.map((agent) => ({
      key: agent.agentKey,
      label: agent.name,
    })),
    pricedAgentKeys: prices
      .filter((row) => row.serviceKind === "agent")
      .map((row) => row.serviceKey),
  });

  const services = definitions.map((service) => {
    const tariff =
      current.find((row) => row.serviceKind === service.kind && row.serviceKey === service.key) ??
      null;
    return {
      ...service,
      tariff,
      setupRial: tariff && tariff.published ? setupFeeRial(tariff) : 0,
      retention:
        policies.find((row) => row.kind === service.kind && row.key === service.key) ?? null,
      // Published is the eligibility gate: false means "fail closed".
      eligible: Boolean(tariff?.published),
    };
  });

  return {
    services,
    priceVersions: prices,
  };
}
