import { beforeEach, describe, expect, it, vi } from "vitest";

type DefinitionState = Record<string, unknown> & { version: string };
type TemplateState = {
  id: string;
  template_key: string;
  definition: DefinitionState;
  status: string;
  version: number;
  published_version: number | null;
  updated_by: string;
  updated_at: string;
  published_at: string | null;
};
type RevisionState = {
  template_id: string;
  version: number;
  definition: DefinitionState;
  created_by: string;
  created_at: string;
  published_at: string | null;
};

const mocks = vi.hoisted(() => {
  const state = {
    template: null as TemplateState | null,
    revisions: [] as RevisionState[],
  };
  const client = { query: vi.fn(async () => ({ rows: [] as unknown[] })) };
  const query = vi.fn(async (text: string, params: unknown[] = []) => {
    const sql = text.replace(/\s+/g, " ").trim();
    const template = state.template;
    const now = "2026-12-31T10:00:00.000Z";

    if (
      sql.startsWith(
        "SELECT id, template_key, definition, status, version, published_version, updated_by, updated_at, published_at FROM playbook_templates WHERE template_key = $1",
      )
    ) {
      return { rows: template ? [structuredClone(template)] : [] };
    }

    if (sql.startsWith("INSERT INTO playbook_templates")) {
      const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      state.template = {
        id,
        template_key: String(params[0]),
        definition: JSON.parse(String(params[1])) as DefinitionState,
        status: "draft",
        version: 1,
        published_version: null,
        updated_by: String(params[2]),
        updated_at: now,
        published_at: null,
      };
      return { rows: [{ id, version: 1 }] };
    }

    if (
      sql.startsWith(
        "UPDATE playbook_templates SET definition = $2::jsonb, version = version + 1, updated_by = $3",
      )
    ) {
      if (!template) throw new Error("missing template");
      template.definition = JSON.parse(String(params[1])) as DefinitionState;
      template.version += 1;
      template.updated_by = String(params[2]);
      template.updated_at = now;
      return { rows: [{ version: template.version }] };
    }

    if (
      sql.startsWith(
        "UPDATE playbook_templates SET status = 'published', published_version = version",
      )
    ) {
      if (!template) throw new Error("missing template");
      template.status = "published";
      template.published_version = template.version;
      template.published_at = template.published_at ?? now;
      template.updated_by = String(params[1]);
      template.updated_at = now;
      return { rows: [] };
    }

    if (
      sql.startsWith(
        "UPDATE playbook_templates SET definition = $2::jsonb, version = version + 1, status = 'published'",
      )
    ) {
      if (!template) throw new Error("missing template");
      template.definition = JSON.parse(String(params[1])) as DefinitionState;
      template.version += 1;
      template.status = "published";
      template.published_version = template.version;
      template.published_at = template.published_at ?? now;
      template.updated_by = String(params[2]);
      template.updated_at = now;
      return { rows: [{ version: template.version }] };
    }

    if (sql.startsWith("UPDATE playbook_templates SET status = 'archived'")) {
      if (!template) throw new Error("missing template");
      template.status = "archived";
      template.updated_by = String(params[1]);
      template.updated_at = now;
      return { rows: [] };
    }

    if (sql.startsWith("INSERT INTO playbook_template_revisions")) {
      const published = sql.includes("$4, now()");
      state.revisions.push({
        template_id: String(params[0]),
        version: Number(params[1]),
        definition: JSON.parse(String(params[2])) as DefinitionState,
        created_by: String(params[3]),
        created_at: now,
        published_at: published ? now : null,
      });
      return { rows: [] };
    }

    if (
      sql.startsWith(
        "UPDATE playbook_template_revisions SET published_at = coalesce(published_at, now())",
      )
    ) {
      const revision = state.revisions.find(
        (entry) => entry.template_id === params[0] && entry.version === params[1],
      );
      if (revision) revision.published_at = revision.published_at ?? now;
      return { rows: [] };
    }

    if (
      sql.startsWith(
        "SELECT version, definition, created_by, created_at, published_at FROM playbook_template_revisions WHERE template_id = $1 AND version = $2",
      )
    ) {
      const revision = state.revisions.find(
        (entry) => entry.template_id === params[0] && entry.version === params[1],
      );
      return { rows: revision ? [structuredClone(revision)] : [] };
    }

    if (
      sql.startsWith(
        "SELECT version FROM playbook_template_revisions WHERE template_id = $1 AND published_at IS NOT NULL",
      )
    ) {
      const matched = state.revisions.find(
        (entry) =>
          entry.template_id === params[0] &&
          entry.published_at !== null &&
          entry.definition.version === params[1],
      );
      return { rows: matched ? [{ version: matched.version }] : [] };
    }

    throw new Error(`unexpected SQL in studio service test: ${sql}`);
  });
  const transaction = vi.fn(
    async (_reason: string, fn: (tx: typeof client) => Promise<unknown>) => {
      const before = structuredClone(state);
      try {
        return await fn(client);
      } catch (error) {
        state.template = before.template;
        state.revisions = before.revisions;
        throw error;
      }
    },
  );
  return { state, client, query, transaction, audit: vi.fn() };
});

vi.mock("@/lib/db", () => ({
  query: mocks.query,
  withoutTenantScopeTransaction: mocks.transaction,
}));
vi.mock("@/lib/platform-auth", () => ({ platformAudit: mocks.audit }));

import { playbookByKey } from "./catalog";
import {
  archiveStudioTemplate,
  publishStudioTemplate,
  rollbackStudioTemplate,
  saveStudioTemplate,
  StudioServiceError,
} from "./studio-service";
import type { PlaybookTemplate } from "./types";

const LEAD = playbookByKey("crm.follow_up_new_lead")!;
const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function inputFor(version: string, titleFa = LEAD.localized.titleFa) {
  const template: PlaybookTemplate = {
    ...LEAD,
    version,
    localized: { ...LEAD.localized, titleFa },
  };
  return { templateKey: LEAD.key, template };
}

function seedTemplate(
  overrides: Partial<TemplateState> = {},
  revisions?: RevisionState[],
): TemplateState {
  const publishedDefinition = { ...LEAD, version: "1.0.0" } as DefinitionState;
  const draftDefinition = { ...LEAD, version: "1.0.1" } as DefinitionState;
  const template: TemplateState = {
    id: ID,
    template_key: LEAD.key,
    definition: draftDefinition,
    status: "draft",
    version: 2,
    published_version: null,
    updated_by: "admin-1",
    updated_at: "2026-12-31T09:00:00.000Z",
    published_at: null,
    ...overrides,
  };
  mocks.state.template = template;
  mocks.state.revisions = revisions ?? [
    {
      template_id: ID,
      version: 1,
      definition: publishedDefinition,
      created_by: "admin-1",
      created_at: "2026-12-30T09:00:00.000Z",
      published_at: "2026-12-30T10:00:00.000Z",
    },
    {
      template_id: ID,
      version: 2,
      definition: template.definition,
      created_by: "admin-1",
      created_at: "2026-12-31T09:00:00.000Z",
      published_at: null,
    },
  ];
  return template;
}

beforeEach(() => {
  mocks.state.template = null;
  mocks.state.revisions = [];
  mocks.query.mockClear();
  mocks.transaction.mockClear();
  mocks.client.query.mockClear();
  mocks.audit.mockReset();
  mocks.audit.mockResolvedValue(undefined);
});

describe("Template Studio service concurrency", () => {
  it("requires exact expectedVersion for updates and rejects missing or stale tokens", async () => {
    const seeded = seedTemplate();
    const before = structuredClone(mocks.state);

    await expect(
      saveStudioTemplate(inputFor("1.0.1", "تغییر بدون توکن"), "admin-1"),
    ).rejects.toMatchObject({ code: "version_conflict" });
    await expect(
      saveStudioTemplate(inputFor("1.0.1", "تغییر کهنه"), "admin-1", 1),
    ).rejects.toMatchObject({ code: "version_conflict" });

    expect(mocks.state).toEqual(before);
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(seeded.version).toBe(2);
  });

  it("allows create without expectedVersion and update with the exact version", async () => {
    const created = await saveStudioTemplate(inputFor("1.0.1"), "admin-1");
    expect(created).toMatchObject({ id: ID, version: 1, created: true });
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: "admin-1",
        action: "template_studio.create",
        entityId: ID,
        payload: expect.objectContaining({ version: 1, templateVersion: "1.0.1" }),
      }),
      { query: expect.any(Function) },
    );

    mocks.audit.mockClear();
    seedTemplate();
    const updated = await saveStudioTemplate(inputFor("1.0.1", "عنوان تازه"), "admin-1", 2);
    expect(updated).toMatchObject({ id: ID, version: 3, created: false });
    expect(mocks.state.template?.version).toBe(3);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: "admin-1",
        action: "template_studio.save",
        entityId: ID,
        payload: expect.objectContaining({ version: 3, templateVersion: "1.0.1" }),
      }),
      { query: expect.any(Function) },
    );
  });

  it("requires exact expectedVersion for publish and rejects stale tokens", async () => {
    seedTemplate();
    const before = structuredClone(mocks.state);

    await expect(
      publishStudioTemplate(LEAD.key, "admin-1", undefined as unknown as number),
    ).rejects.toMatchObject({ code: "version_conflict" });
    await expect(publishStudioTemplate(LEAD.key, "admin-1", 1)).rejects.toMatchObject({
      code: "version_conflict",
    });

    expect(mocks.state).toEqual(before);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("requires exact expectedVersion for rollback and rejects stale tokens", async () => {
    seedTemplate({ status: "published", published_version: 2 }, [
      {
        template_id: ID,
        version: 1,
        definition: { ...LEAD, version: "1.0.0" } as DefinitionState,
        created_by: "admin-1",
        created_at: "2026-12-30T09:00:00.000Z",
        published_at: "2026-12-30T10:00:00.000Z",
      },
      {
        template_id: ID,
        version: 2,
        definition: { ...LEAD, version: "1.0.1" } as DefinitionState,
        created_by: "admin-1",
        created_at: "2026-12-31T09:00:00.000Z",
        published_at: "2026-12-31T10:00:00.000Z",
      },
    ]);
    const before = structuredClone(mocks.state);

    await expect(
      rollbackStudioTemplate(LEAD.key, 1, "admin-1", 1),
    ).rejects.toMatchObject({ code: "version_conflict" });
    expect(mocks.state).toEqual(before);
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("Template Studio service audit atomicity", () => {
  it("passes the mutation transaction client to platformAudit and rolls back publish on audit failure", async () => {
    seedTemplate();
    const before = structuredClone(mocks.state);
    mocks.audit.mockRejectedValueOnce(new Error("audit insert failed"));

    await expect(publishStudioTemplate(LEAD.key, "admin-1", 2)).rejects.toThrow(
      "audit insert failed",
    );

    expect(mocks.state).toEqual(before);
    expect(mocks.state.template?.status).toBe("draft");
    expect(mocks.state.template?.published_version).toBeNull();
    expect(mocks.state.revisions[1]?.published_at).toBeNull();
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        adminId: "admin-1",
        action: "template_studio.publish",
        entityId: ID,
        payload: expect.objectContaining({ version: 2, templateVersion: "1.0.1" }),
      }),
      { query: expect.any(Function) },
    );

    const transaction = mocks.audit.mock.calls[0]?.[1] as {
      query: (sql: string, values: unknown[]) => Promise<unknown>;
    };
    await transaction.query("INSERT INTO platform_audit_log", []);
    expect(mocks.client.query).toHaveBeenCalledWith("INSERT INTO platform_audit_log", []);
  });

  it("commits publish state and audit together on success", async () => {
    seedTemplate();
    const published = await publishStudioTemplate(LEAD.key, "admin-1", 2);
    expect(published.status).toBe("published");
    expect(published.publishedVersion).toBe(2);
    expect(mocks.state.template?.published_version).toBe(2);
    expect(mocks.state.revisions[1]?.published_at).not.toBeNull();
    expect(mocks.audit).toHaveBeenCalledTimes(1);
  });

  it("rolls back archive when its audit write fails", async () => {
    seedTemplate();
    const before = structuredClone(mocks.state);
    mocks.audit.mockRejectedValueOnce(new Error("audit unavailable"));

    await expect(archiveStudioTemplate(LEAD.key, "admin-1")).rejects.toThrow(
      "audit unavailable",
    );
    expect(mocks.state).toEqual(before);
    expect(mocks.state.template?.status).toBe("draft");
  });
});
