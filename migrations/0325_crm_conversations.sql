-- Issue #1087 — the canonical CRM conversation read model.
--
-- One place where supported channel events become conversations a staff member
-- can work: the identity of the person is still `parties` (CRM owns it), an
-- external store connection is still `integration_connections` (Website
-- Management owns it), and a real sale is still an `orders` row (POS/Accounting
-- own it). These three tables add only what did not exist — the conversation,
-- its ordered event log, and a *proposed* order that has no financial effect
-- until a person confirms it through the canonical order service.
--
-- `crm_external_profiles` remains the identity mirror for WooCommerce; a
-- conversation's `party_id` points at the same canonical record that mirror
-- resolves to, so there is no second customer table.

CREATE TABLE crm_conversations (
    id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id              uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id              uuid REFERENCES locations(id) ON DELETE SET NULL,
    channel                  text NOT NULL
                             CHECK (channel IN ('woocommerce', 'cms_store', 'telegram',
                                                'instagram', 'whatsapp', 'manual')),
    -- Polymorphic by channel (Woo connection, CMS connection, a future provider
    -- account), so it is deliberately not a foreign key to one table.
    connection_id            uuid,
    provider_conversation_id text NOT NULL
                             CHECK (char_length(provider_conversation_id) BETWEEN 1 AND 200),
    party_id                 uuid,
    identity_state           text NOT NULL DEFAULT 'unmatched'
                             CHECK (identity_state IN ('matched', 'unmatched', 'ambiguous', 'needs_review')),
    contact_label            text NOT NULL DEFAULT ''
                             CHECK (char_length(contact_label) <= 200),
    contact_phone            text,
    assigned_membership_id   uuid,
    status                   text NOT NULL DEFAULT 'open'
                             CHECK (status IN ('open', 'pending', 'resolved')),
    needs_attention          boolean NOT NULL DEFAULT false,
    unread_count             integer NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
    last_event_at            timestamptz,
    last_inbound_at          timestamptz,
    last_preview             text,
    -- Where the event came from, so an employee can open the original record.
    source_url               text,
    -- Provider delivery/ingestion state is separate from the internal
    -- conversation status: a delivered message on a broken sync is still broken.
    sync_state               text NOT NULL DEFAULT 'live'
                             CHECK (sync_state IN ('live', 'idle', 'degraded', 'error')),
    sync_error               text,
    resolved_at              timestamptz,
    created_at               timestamptz NOT NULL DEFAULT now(),
    updated_at               timestamptz NOT NULL DEFAULT now(),
    -- Stable provider identity is unique inside a tenant and a channel. A
    -- repeated webhook therefore updates the one conversation instead of
    -- opening a second one.
    UNIQUE (business_id, channel, provider_conversation_id),
    UNIQUE (id, business_id),
    UNIQUE (business_id, id),
    -- A member from another tenant is not an assignment, it is a leak.
    CONSTRAINT crm_conversations_assignee_same_business
        FOREIGN KEY (business_id, assigned_membership_id)
        REFERENCES users (business_id, id) ON DELETE SET NULL,
    CONSTRAINT crm_conversations_party_same_business
        FOREIGN KEY (business_id, party_id)
        REFERENCES parties (business_id, id) ON DELETE SET NULL
);

CREATE INDEX idx_crm_conversations_inbox
    ON crm_conversations (business_id, status, last_event_at DESC NULLS LAST);
CREATE INDEX idx_crm_conversations_attention
    ON crm_conversations (business_id, needs_attention, last_event_at DESC NULLS LAST)
    WHERE needs_attention;
CREATE INDEX idx_crm_conversations_unread
    ON crm_conversations (business_id, unread_count)
    WHERE unread_count > 0;
CREATE INDEX idx_crm_conversations_assignee
    ON crm_conversations (business_id, assigned_membership_id, last_event_at DESC NULLS LAST);
CREATE INDEX idx_crm_conversations_sync_error
    ON crm_conversations (business_id, sync_state)
    WHERE sync_state = 'error';
CREATE INDEX idx_crm_conversations_party
    ON crm_conversations (business_id, party_id);

ALTER TABLE crm_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_conversations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON crm_conversations FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

-- ---------------------------------------------------------------------------
-- The event log. Provider order IDs and delivery IDs are kept verbatim; the
-- idempotency key is derived from them so a replayed webhook cannot add a
-- second message or a second unread count.
-- ---------------------------------------------------------------------------
CREATE TABLE crm_conversation_events (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    conversation_id     uuid NOT NULL,
    direction           text NOT NULL
                        CHECK (direction IN ('inbound', 'outbound', 'internal', 'system')),
    kind                text NOT NULL
                        CHECK (kind IN ('message', 'note', 'order', 'identity',
                                        'assignment', 'status', 'sync')),
    provider_event_id   text,
    idempotency_key     text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 1 AND 240),
    occurred_at         timestamptz NOT NULL,
    body                text,
    actor_membership_id uuid,
    actor_label         text,
    -- The provider's own delivery state, never ours: `not_applicable` is an
    -- internal note or a system event, not a sent-and-forgotten message.
    delivery_state      text NOT NULL DEFAULT 'received'
                        CHECK (delivery_state IN ('received', 'queued', 'sent', 'delivered',
                                                  'read', 'failed', 'not_applicable')),
    error               text,
    metadata            jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, idempotency_key),
    UNIQUE (id, business_id),
    CONSTRAINT crm_conversation_events_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES crm_conversations (business_id, id) ON DELETE CASCADE,
    CONSTRAINT crm_conversation_events_actor_same_business
        FOREIGN KEY (business_id, actor_membership_id)
        REFERENCES users (business_id, id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX idx_crm_conversation_events_provider_id
    ON crm_conversation_events (business_id, conversation_id, provider_event_id)
    WHERE provider_event_id IS NOT NULL;
CREATE INDEX idx_crm_conversation_events_timeline
    ON crm_conversation_events (business_id, conversation_id, occurred_at, created_at);
CREATE INDEX idx_crm_conversation_events_failures
    ON crm_conversation_events (business_id, conversation_id, occurred_at DESC)
    WHERE delivery_state = 'failed';

ALTER TABLE crm_conversation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_conversation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON crm_conversation_events FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());

-- ---------------------------------------------------------------------------
-- A proposed order is a *staged* basket: prices come from the canonical
-- catalogue, but nothing is deducted, posted or charged until a person
-- confirms it and `createOrder` runs. `canonical_order_id` is the one link to
-- the real sale, and the unique client key on `orders` makes confirmation
-- idempotent.
-- ---------------------------------------------------------------------------
CREATE TABLE crm_proposed_orders (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id         uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id         uuid NOT NULL REFERENCES locations(id) ON DELETE RESTRICT,
    conversation_id     uuid NOT NULL,
    party_id            uuid NOT NULL,
    status              text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'confirmed', 'cancelled')),
    fulfillment         text NOT NULL DEFAULT 'pickup'
                        CHECK (fulfillment IN ('pickup', 'delivery')),
    delivery_address    text,
    note                text,
    -- Snapshots of the lines as they were priced, so a confirmation can detect
    -- that the catalogue moved underneath the draft.
    lines               jsonb NOT NULL,
    -- The editor's own attempt id: a double-submitted draft is the same draft.
    client_key          text NOT NULL CHECK (char_length(client_key) BETWEEN 1 AND 120),
    preview_subtotal    bigint NOT NULL CHECK (preview_subtotal >= 0),
    preview_tax         bigint NOT NULL DEFAULT 0 CHECK (preview_tax >= 0),
    preview_total       bigint NOT NULL CHECK (preview_total >= 0),
    canonical_order_id  uuid REFERENCES orders(id) ON DELETE SET NULL,
    source_channel      text NOT NULL,
    source_provider_ref text,
    created_by          uuid,
    confirmed_by        uuid,
    confirmed_at        timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, business_id),
    UNIQUE (business_id, id),
    UNIQUE (business_id, client_key),
    CONSTRAINT crm_proposed_orders_conversation_fk
        FOREIGN KEY (business_id, conversation_id)
        REFERENCES crm_conversations (business_id, id) ON DELETE CASCADE,
    CONSTRAINT crm_proposed_orders_party_fk
        FOREIGN KEY (business_id, party_id)
        REFERENCES parties (business_id, id) ON DELETE RESTRICT,
    CONSTRAINT crm_proposed_orders_creator_fk
        FOREIGN KEY (business_id, created_by)
        REFERENCES users (business_id, id) ON DELETE SET NULL,
    CONSTRAINT crm_proposed_orders_confirmer_fk
        FOREIGN KEY (business_id, confirmed_by)
        REFERENCES users (business_id, id) ON DELETE SET NULL,
    -- A draft has produced no sale; a confirmed one must name the sale it
    -- produced. `cancelled` may or may not have had a draft order.
    CONSTRAINT crm_proposed_orders_status_matches_sale CHECK (
        (status <> 'draft' OR canonical_order_id IS NULL)
        AND (status <> 'confirmed' OR canonical_order_id IS NOT NULL)
    ),
    CONSTRAINT crm_proposed_orders_delivery_address CHECK (
        fulfillment <> 'delivery' OR char_length(coalesce(delivery_address, '')) > 0
    )
);

CREATE INDEX idx_crm_proposed_orders_conversation
    ON crm_proposed_orders (business_id, conversation_id, created_at DESC);
CREATE INDEX idx_crm_proposed_orders_open
    ON crm_proposed_orders (business_id, conversation_id)
    WHERE status = 'draft';

ALTER TABLE crm_proposed_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm_proposed_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON crm_proposed_orders FOR ALL
    USING (app_rls_bypass() OR business_id = app_current_business())
    WITH CHECK (app_rls_bypass() OR business_id = app_current_business());
