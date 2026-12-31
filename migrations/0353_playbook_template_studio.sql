-- ============================================================================
-- 0353_playbook_template_studio.sql — persisted Superadmin Template Studio
-- governance for the canonical playbook catalogue (issue #1590 / ESH-233).
--
-- The seeded catalogue still lives in typed code (src/lib/playbooks/catalog.ts).
-- This migration gives the Studio an append-only authoring history over those
-- canonical template keys, in the same shape as the authored tour catalogue
-- (migration 0288):
--
--   playbook_templates          one row per authored canonical template key:
--                               its latest working copy, lifecycle status and
--                               which revision is live for tenant galleries.
--   playbook_template_revisions immutable definition snapshots. Saving appends
--                               one; publishing only moves the live pointer.
--                               Rolling back copies an earlier published
--                               revision into a NEW version, so history stays
--                               append-only and launched playbook instances
--                               (which snapshot template_version + config)
--                               are never mutated.
--
-- These are deployment-wide platform catalogues with no business_id, so they
-- carry no tenant RLS policy and are listed as exempt in
-- src/lib/tenant-tables.ts. Every write happens under
-- /api/platform/template-studio with `template_studio.edit` (save) or
-- `template_studio.publish` + recent auth (publish/rollback/archive), and
-- always emits a platform_audit_log row. Tenant routes read only the live
-- published revision and re-validate it before serving.
-- ============================================================================

CREATE TABLE playbook_templates (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    template_key      text NOT NULL UNIQUE
                      CHECK (template_key ~ '^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$'),
    -- Latest working copy (validated by parseStudioTemplateInput in
    -- src/lib/playbooks/studio-persistence.ts before it is stored).
    definition        jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
    status            text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft', 'published', 'archived')),
    -- Working copy revision. Every save appends a revision with this number;
    -- the editor sends expectedVersion so a stale save is a 409, never a
    -- silent overwrite.
    version           integer NOT NULL DEFAULT 1 CHECK (version >= 1),
    -- The revision tenant galleries serve. NULL until first publish; kept on
    -- archive so "what was live" stays answerable.
    published_version integer CHECK (published_version >= 1),
    CONSTRAINT playbook_templates_live_version
        CHECK (status <> 'published' OR published_version IS NOT NULL),
    created_by        text NOT NULL DEFAULT '',
    updated_by        text NOT NULL DEFAULT '',
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    published_at      timestamptz
);

CREATE TABLE playbook_template_revisions (
    template_id  uuid NOT NULL REFERENCES playbook_templates(id) ON DELETE CASCADE,
    version      integer NOT NULL CHECK (version >= 1),
    -- Immutable definition snapshot. Nothing updates this in place; rollback
    -- appends a new revision copying the earlier definition.
    definition   jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
    created_by   text NOT NULL DEFAULT '',
    created_at   timestamptz NOT NULL DEFAULT now(),
    -- The only mutable column: set when this revision first became live.
    published_at timestamptz,
    PRIMARY KEY (template_id, version)
);

CREATE INDEX playbook_template_revisions_recent_idx
    ON playbook_template_revisions (template_id, version DESC);

CREATE INDEX playbook_templates_status_idx
    ON playbook_templates (status, template_key);
