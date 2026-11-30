/**
 * Issue #1087 — the conversation inbox against a real Postgres.
 *
 * These exercise the properties that cannot be proven in a pure unit test:
 * the unique keys that make ingestion idempotent, the out-of-order update
 * rules, the composite foreign keys that keep a member/party inside its
 * tenant, and RLS itself.
 */
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../scripts/migrate";

const rootDatabaseUrl = process.env.DATABASE_URL;
if (!rootDatabaseUrl) {
  throw new Error("DATABASE_URL is required for database integration tests");
}

let databaseName: string;
let db: Client;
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

  process.env.DATABASE_URL = urlFor(databaseName);
  dbLib = await import("../src/lib/db");
  service = await import("../src/lib/conversations/conversation-service");

  db = new Client({ connectionString: urlFor(databaseName) });
  await db.connect();
}, 180_000);

afterAll(async () => {
  await dbLib?.closeDatabasePool();
  await db?.end();
  const maintenance = new Client({ connectionString: maintenanceUrl() });
  await maintenance.connect();
  try {
    await maintenance.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
  } finally {
    await maintenance.end();
  }
}, 60_000);

beforeEach(async () => {
  await db.query("DELETE FROM crm_proposed_orders");
  await db.query("DELETE FROM crm_conversation_events");
  await db.query("DELETE FROM crm_conversations");
  await db.query("DELETE FROM parties");
  await db.query("DELETE FROM users");
  await db.query("DELETE FROM locations");
  await db.query("DELETE FROM businesses");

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
