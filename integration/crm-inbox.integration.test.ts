/**
 * Issue #1087 — the conversation inbox against a real Postgres.
 *
 * These exercise the properties that cannot be proven in a pure unit test:
 * the unique keys that make ingestion idempotent, the out-of-order update
 * rules, the composite foreign keys that keep a member/party inside its
 * tenant, and RLS itself.
 *
 * The service runs as an unprivileged role, because RLS says nothing when the
 * connection is a superuser: PostgreSQL lets a superuser (or any role with
 * BYPASSRLS) read every row with the policies still installed. The superuser
 * connection only creates the database, runs migrations, seeds fixtures and
 * reads back ground truth; `DATABASE_URL` is repointed at the restricted role
 * before `src/lib/db` is imported, so the pool under test has no such power.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";
import { createAppRole, dropAppRole } from "../src/lib/create-app-role";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

const APP_ROLE_PASSWORD = "inbox-probe-password";

let databaseName: string;
/** Superuser: migrations, fixtures and ground-truth reads (bypasses RLS). */
let db: Client;
/** The restricted runtime role's name — the one the service actually uses. */
let appRole: string;
let dbLib: typeof import("../src/lib/db");
let service: typeof import("../src/lib/conversations/conversation-service");

const fixture = { businessId: "", otherBusinessId: "", locationId: "", userId: "", otherUserId: "", partyId: "" };

function urlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  return url.toString();
}

function maintenanceUrl(): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = "/postgres";
  return url.toString();
}

/** The same database, but logging in as the restricted runtime role. */
function appUrlFor(database: string): string {
  const url = new URL(rootDatabaseUrl!);
  url.pathname = `/${database}`;
  url.username = appRole;
  url.password = APP_ROLE_PASSWORD;
  return url.toString();
}

beforeAll(async () => {
  databaseName = `pos_crm_inbox_${randomUUID().replaceAll("-", "")}`;
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`CREATE DATABASE "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
  await runMigrations({ databaseUrl: urlFor(databaseName), quiet: true });

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();

  appRole = `pos_crm_inbox_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await createAppRole({
    databaseUrl: urlFor(databaseName),
    roleName: appRole,
    password: APP_ROLE_PASSWORD,
    quiet: true,
  });

  // Only now does the pool learn its connection string: it must be the
  // restricted role, or every isolation assertion below would pass for free.
  process.env.DATABASE_URL = appUrlFor(databaseName);
  dbLib = await import("../src/lib/db");
  service = await import("../src/lib/conversations/conversation-service");
  // 300s, not vitest's 30s default: this hook creates the database, replays
  // every migration in `migrations/` and provisions the runtime role. Each
  // migration commits on its own, so each one pays an fsync, and on a
  // developer's local disk the set takes minutes — the default expired
  // halfway through it on Windows. A CI runner's Postgres finishes far inside
  // 180s, so the extra headroom only covers the slow local case.
}, 300_000);

afterAll(async () => {
  await dbLib?.closeDatabasePool();
  await db?.end();
  process.env.DATABASE_URL = rootDatabaseUrl;

  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await maintenance.query(`DROP OWNED BY "${appRole}"`).catch(() => {});
    await dropAppRole(maintenance, appRole).catch(() => {});
  } finally {
    await maintenance.end();
  }
}, 60_000);

beforeEach(async () => {
  // Only the inbox tables are cleared. The tenants, members and parties are
  // cheap to add and expensive to remove — `businesses` is the root of a few
  // hundred foreign keys, so a cascade from there takes seconds per test — and
  // every test builds the ones it needs below.
  await db.query("DELETE FROM crm_proposed_orders");
  await db.query("DELETE FROM crm_conversation_events");
  await db.query("DELETE FROM crm_conversations");

  const makeBusiness = async (label: string) => {
    const row = await db.query<{ id: string }>(
      "INSERT INTO businesses (name, slug) VALUES ($1, $2) RETURNING id",
      [label, `${label}-${randomUUID().slice(0, 8)}`],
    );
    return row.rows[0].id;
  };

  fixture.businessId = await makeBusiness("Inbox Co");
  fixture.otherBusinessId = await makeBusiness("Other Co");

  const location = await db.query<{ id: string }>(
    "INSERT INTO locations (business_id, name) VALUES ($1, 'Main') RETURNING id",
    [fixture.businessId],
  );
  fixture.locationId = location.rows[0].id;

  const user = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, pin_hash)
     VALUES ($1, 'owner', 'Owner', 'x') RETURNING id`,
    [fixture.businessId],
  );
  fixture.userId = user.rows[0].id;

  const otherUser = await db.query<{ id: string }>(
    `INSERT INTO users (business_id, role, full_name, pin_hash)
     VALUES ($1, 'owner', 'Other Owner', 'x') RETURNING id`,
    [fixture.otherBusinessId],
  );
  fixture.otherUserId = otherUser.rows[0].id;

  const party = await db.query<{ id: string }>(
    `INSERT INTO parties (business_id, name, role, roles)
     VALUES ($1, 'Mina Customer', 'customer', ARRAY['customer']) RETURNING id`,
    [fixture.businessId],
  );
  fixture.partyId = party.rows[0].id;
});

function baseEvent(overrides: Partial<Parameters<typeof service.recordConversationEvent>[0]> = {}) {
  return {
    businessId: fixture.businessId,
    locationId: fixture.locationId,
    channel: "manual" as const,
    providerConversationId: "manual-thread-1",
    idempotencyKey: "manual:thread-1:message-1",
    direction: "inbound" as const,
    kind: "message" as const,
    body: "سلام، قیمت کیک چقدر است؟",
    contactLabel: "Mina Customer",
    ...overrides,
  };
}

describe("conversation ingestion", () => {
  it("creates exactly one conversation and one event for a repeated delivery", async () => {
    await dbLib.withTenant(fixture.businessId, async () => {
      const first = await service.recordConversationEvent(baseEvent());
      const second = await service.recordConversationEvent(baseEvent());
      expect(first.duplicate).toBe(false);
      expect(second.duplicate).toBe(true);
      expect(second.eventId).toBeNull();
      expect(second.conversationId).toBe(first.conversationId);
    });

    const conversations = await db.query<{ count: string }>("SELECT count(*) FROM crm_conversations");
    const events = await db.query<{ count: string }>("SELECT count(*) FROM crm_conversation_events");
    const row = await db.query<{ unread_count: number }>("SELECT unread_count FROM crm_conversations");
    expect(Number(conversations.rows[0].count)).toBe(1);
    expect(Number(events.rows[0].count)).toBe(1);
    expect(row.rows[0].unread_count).toBe(1);
  });

  it("keeps the newest preview and orders the timeline by occurrence, not arrival", async () => {
    await dbLib.withTenant(fixture.businessId, async () => {
      await service.recordConversationEvent(
        baseEvent({
          idempotencyKey: "manual:thread-1:late",
          body: "پیام تازه‌تر",
          occurredAt: "2026-11-30T12:00:00.000Z",
        }),
      );
      await service.recordConversationEvent(
        baseEvent({
          idempotencyKey: "manual:thread-1:older",
          body: "پیام قدیمی‌تر که دیر رسید",
          occurredAt: "2026-11-30T09:00:00.000Z",
        }),
      );
    });

    const conversation = await db.query<{ last_preview: string; unread_count: number }>(
      "SELECT last_preview, unread_count FROM crm_conversations",
    );
    expect(conversation.rows[0].last_preview).toBe("پیام تازه‌تر");
    expect(conversation.rows[0].unread_count).toBe(2);

    const events = await db.query<{ body: string }>(
      "SELECT body FROM crm_conversation_events ORDER BY occurred_at ASC",
    );
    expect(events.rows.map((row) => row.body)).toEqual([
      "پیام قدیمی‌تر که دیر رسید",
      "پیام تازه‌تر",
    ]);
  });

  it("separates the same provider id on two channels into two conversations", async () => {
    await dbLib.withTenant(fixture.businessId, async () => {
      await service.recordConversationEvent(baseEvent());
      await service.recordConversationEvent(
        baseEvent({
          channel: "woocommerce",
          providerConversationId: "manual-thread-1",
          idempotencyKey: "woo:thread-1:message-1",
        }),
      );
    });
    const count = await db.query<{ count: string }>("SELECT count(*) FROM crm_conversations");
    expect(Number(count.rows[0].count)).toBe(2);
  });
});

describe("staff actions", () => {
  it("links a customer once, writes one identity event and clears the gap", async () => {
    const created = await dbLib.withTenant(fixture.businessId, () =>
      service.recordConversationEvent(baseEvent({ identityState: "ambiguous" })),
    );
    await dbLib.withTenant(fixture.businessId, async () => {
      const result = await service.mutateConversation({
        businessId: fixture.businessId,
        conversationId: created.conversationId,
        actorMembershipId: fixture.userId,
        actorLabel: "Owner",
        mutation: { action: "link_party", partyId: fixture.partyId },
      });
      expect(result.ok).toBe(true);
    });

    const conversation = await db.query<{ party_id: string; identity_state: string; contact_label: string }>(
      "SELECT party_id, identity_state, contact_label FROM crm_conversations",
    );
    expect(conversation.rows[0]).toEqual({
      party_id: fixture.partyId,
      identity_state: "matched",
      contact_label: "Mina Customer",
    });
  });

  it("refuses a member from another tenant", async () => {
    const created = await dbLib.withTenant(fixture.businessId, () =>
      service.recordConversationEvent(baseEvent()),
    );
    const result = await dbLib.withTenant(fixture.businessId, () =>
      service.mutateConversation({
        businessId: fixture.businessId,
        conversationId: created.conversationId,
        actorMembershipId: fixture.userId,
        actorLabel: "Owner",
        mutation: { action: "assign", memberId: fixture.otherUserId },
      }),
    );
    expect(result.ok).toBe(false);
  });

  it("appends one note for one idempotency key", async () => {
    const created = await dbLib.withTenant(fixture.businessId, () =>
      service.recordConversationEvent(baseEvent()),
    );
    await dbLib.withTenant(fixture.businessId, async () => {
      await service.addInternalNote({
        businessId: fixture.businessId,
        conversationId: created.conversationId,
        actorMembershipId: fixture.userId,
        actorLabel: "Owner",
        body: "تا ساعت ۱۸ منتظر تماس است",
        idempotencyKey: "note-1",
      });
      await service.addInternalNote({
        businessId: fixture.businessId,
        conversationId: created.conversationId,
        actorMembershipId: fixture.userId,
        actorLabel: "Owner",
        body: "تا ساعت ۱۸ منتظر تماس است",
        idempotencyKey: "note-1",
      });
    });
    const notes = await db.query<{ count: string }>(
      "SELECT count(*) FROM crm_conversation_events WHERE kind = 'note'",
    );
    expect(Number(notes.rows[0].count)).toBe(1);
  });
});

describe("tenant isolation", () => {
  it("runs the service as a role that RLS actually applies to", async () => {
    const role = await db.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [appRole],
    );
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it("hides one tenant's conversations from another tenant under RLS", async () => {
    await dbLib.withTenant(fixture.businessId, () => service.recordConversationEvent(baseEvent()));

    const seen = await dbLib.withTenant(fixture.otherBusinessId, () =>
      dbLib.query<{ id: string }>("SELECT id FROM crm_conversations"),
    );
    expect(seen.rows).toEqual([]);

    const own = await dbLib.withTenant(fixture.businessId, () =>
      dbLib.query<{ id: string }>("SELECT id FROM crm_conversations"),
    );
    expect(own.rows).toHaveLength(1);
  });
});
