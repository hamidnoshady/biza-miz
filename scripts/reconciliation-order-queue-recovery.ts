/**
 * Reconciliation deferred-queue recovery for order/refund deliveries.
 *
 * Read-only by default. It lists every deferred financial inbox row, grouped by
 * business/connection and hold reason, so an operator can see what the
 * order-specific reconciliation guard actually parked before touching it.
 *
 *   npx tsx scripts/reconciliation-order-queue-recovery.ts
 *   npx tsx scripts/reconciliation-order-queue-recovery.ts --json
 *   npx tsx scripts/reconciliation-order-queue-recovery.ts --business <uuid>
 *   npx tsx scripts/reconciliation-order-queue-recovery.ts --apply
 *
 * `--apply` drains the deferred inbox through the same
 * `reprocessDeferredIngestEvents` path the reconciliation apply runner and the
 * WP queue retry use. Production is refused unless `--allow-production` is
 * passed, because a production replay needs explicit approval.
 */
import "dotenv/config";
import { Client } from "pg";
import { closeDatabasePool, query, withTenant } from "../src/lib/db";
import { getConnection } from "../src/lib/integrations/connections-service";
import { reprocessDeferredIngestEvents } from "../src/lib/integrations/webhook-ingest-service";

interface DeferredGroup extends Record<string, unknown> {
  business_id: string;
  connection_id: string;
  reason: string | null;
  deferred: string;
  oldest: string;
  newest: string;
}

interface DeferredRow extends Record<string, unknown> {
  id: string;
  event_topic: string;
  remote_id: string;
  delivery_id: string;
  error: string | null;
  created_at: string;
}

interface ReplayResult {
  businessId: string;
  connectionId: string;
  processed: number;
  failed: number;
  recovered: number;
  remaining: number;
}

function argValue(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index < 0) return null;
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    console.error(`${name} needs a value.`);
    process.exit(2);
  }
  return value;
}

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is required.");
  process.exit(2);
}

const apply = process.argv.includes("--apply");
const asJson = process.argv.includes("--json");
const allowProduction = process.argv.includes("--allow-production");
const businessId = argValue("--business");
const limitRaw = argValue("--limit");
const limit = limitRaw == null ? 500 : Number(limitRaw);
if (!Number.isSafeInteger(limit) || limit < 1 || limit > 5000) {
  console.error("--limit must be an integer between 1 and 5000.");
  process.exit(2);
}

if (apply && process.env.NODE_ENV === "production" && !allowProduction) {
  console.error("Refusing a production replay without --allow-production.");
  process.exit(3);
}

function financialTopicSql(column: string): string {
  return `(${column} = 'order.created' OR ${column} LIKE '%.order.created'
        OR ${column} = 'order.updated' OR ${column} LIKE '%.order.updated'
        OR ${column} = 'order.restored' OR ${column} LIKE '%.order.restored'
        OR ${column} = 'refund.created' OR ${column} LIKE '%.refund.created')`;
}

async function groups(): Promise<DeferredGroup[]> {
  // A direct client, not the tenant-scoped app pool: this is the operator's
  // cross-tenant discovery read. Replays below still run inside withTenant.
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<DeferredGroup>(
      `SELECT business_id::text AS business_id,
              connection_id::text AS connection_id,
              error AS reason,
              count(*)::text AS deferred,
              min(created_at)::text AS oldest,
              max(created_at)::text AS newest
         FROM integration_webhook_events
        WHERE status = 'deferred'
          AND ${financialTopicSql("event_topic")}
          AND ($1::uuid IS NULL OR business_id = $1::uuid)
        GROUP BY business_id, connection_id, error
        ORDER BY max(created_at) DESC`,
      [businessId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

async function rowsFor(group: DeferredGroup): Promise<DeferredRow[]> {
  return withTenant(group.business_id, async () => {
    const { rows } = await query<DeferredRow>(
      `SELECT id::text AS id, event_topic, remote_id, delivery_id, error, created_at::text AS created_at
         FROM integration_webhook_events
        WHERE business_id = $1 AND connection_id = $2 AND status = 'deferred'
          AND ${financialTopicSql("event_topic")}
          AND error IS NOT DISTINCT FROM $3
        ORDER BY created_at ASC, id ASC
        LIMIT $4`,
      [group.business_id, group.connection_id, group.reason, limit],
    );
    return rows;
  });
}

async function replay(group: DeferredGroup): Promise<ReplayResult> {
  const connection = await withTenant(group.business_id, () =>
    getConnection(group.business_id, group.connection_id),
  );
  if (!connection) {
    return {
      businessId: group.business_id,
      connectionId: group.connection_id,
      processed: 0,
      failed: 0,
      recovered: 0,
      remaining: Number(group.deferred),
    };
  }
  const outcome = await withTenant(group.business_id, () =>
    reprocessDeferredIngestEvents(connection),
  );
  const remaining = await withTenant(group.business_id, async () => {
    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n
         FROM integration_webhook_events
        WHERE business_id = $1 AND connection_id = $2 AND status = 'deferred'
          AND ${financialTopicSql("event_topic")}`,
      [group.business_id, group.connection_id],
    );
    return Number(rows[0]?.n ?? 0);
  });
  return {
    businessId: group.business_id,
    connectionId: group.connection_id,
    processed: outcome.processed,
    failed: outcome.failed,
    recovered: Math.max(0, Number(group.deferred) - remaining),
    remaining,
  };
}

async function main(): Promise<void> {
  const deferred = await groups();
  const details = [];
  for (const group of deferred) {
    details.push({ ...group, sample: await rowsFor(group) });
  }

  if (asJson) {
    console.log(JSON.stringify({ apply, groups: details }, null, 2));
  } else {
    console.log(
      `${apply ? "REPLAY" : "DRY RUN"} — ${deferred.length} deferred financial group(s)`,
    );
    for (const group of details) {
      console.log(
        `\n${group.business_id} / ${group.connection_id}: ${group.deferred} deferred, reason=${group.reason ?? "none"}`,
      );
      for (const row of group.sample) {
        console.log(
          `  ${row.created_at} ${row.event_topic} remote=${row.remote_id} delivery=${row.delivery_id}`,
        );
      }
    }
    if (!apply) console.log("\nNo writes. Re-run with --apply to drain the deferred inbox.");
  }

  if (!apply) return;
  const results: ReplayResult[] = [];
  for (const group of deferred) results.push(await replay(group));
  if (asJson) {
    console.log(JSON.stringify({ applied: true, results }, null, 2));
  } else {
    for (const result of results) {
      console.log(
        `replayed ${result.businessId} / ${result.connectionId}: ${result.recovered} recovered, ${result.processed} processed by the pass, ${result.failed} failed, ${result.remaining} remaining`,
      );
    }
  }
}

async function run(): Promise<void> {
  try {
    await main();
  } finally {
    await closeDatabasePool();
  }
}

void run();
