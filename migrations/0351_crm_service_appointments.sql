-- #1088. Cloud-owned CRM services, not table holds, vehicle deals or payments.
-- Hours are branch-local minutes from midnight; 0 = Sunday. Times on a
-- booking are instants. Capacity is shared across services using a resource.
CREATE TABLE crm_appointment_resources (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id uuid NOT NULL,
    label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 70),
    capacity smallint NOT NULL CHECK (capacity BETWEEN 1 AND 50),
    weekdays smallint[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
    opens smallint NOT NULL CHECK (opens BETWEEN 0 AND 1439),
    closes smallint NOT NULL CHECK (closes BETWEEN 1 AND 1440 AND closes > opens),
    closed_dates date[] NOT NULL DEFAULT '{}' CHECK (cardinality(closed_dates) <= 120),
    active boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    UNIQUE (business_id, location_id, id),
    FOREIGN KEY (business_id, location_id) REFERENCES locations(business_id, id)
);

CREATE TABLE crm_appointment_services (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id uuid NOT NULL,
    label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 70),
    duration smallint NOT NULL CHECK (duration BETWEEN 5 AND 720),
    buffer_before smallint NOT NULL CHECK (buffer_before BETWEEN 0 AND 180),
    buffer_after smallint NOT NULL CHECK (buffer_after BETWEEN 0 AND 180),
    price_rial bigint CHECK (price_rial BETWEEN 0 AND 9007199254740991),
    require_resource boolean NOT NULL,
    weekdays smallint[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
    opens smallint NOT NULL CHECK (opens BETWEEN 0 AND 1439),
    closes smallint NOT NULL CHECK (closes BETWEEN 1 AND 1440 AND closes > opens),
    closed_dates date[] NOT NULL DEFAULT '{}' CHECK (cardinality(closed_dates) <= 120),
    lead_minutes integer NOT NULL CHECK (lead_minutes BETWEEN 0 AND 43200),
    cutoff_minutes integer NOT NULL CHECK (cutoff_minutes BETWEEN 0 AND 43200),
    allow_cancel boolean NOT NULL,
    allow_move boolean NOT NULL,
    reminder_minutes integer NOT NULL CHECK (reminder_minutes BETWEEN 0 AND 10080),
    -- Only a digest of a random 256-bit bearer is persisted. Reissue revokes it.
    link_hash text CHECK (link_hash ~ '^[0-9a-f]{64}$'),
    active boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    UNIQUE (business_id, link_hash),
    UNIQUE (business_id, location_id, id),
    FOREIGN KEY (business_id, location_id) REFERENCES locations(business_id, id)
);

CREATE TABLE crm_appointment_assignments (
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id uuid NOT NULL,
    service_id uuid NOT NULL,
    resource_id uuid NOT NULL,
    PRIMARY KEY (business_id, location_id, service_id, resource_id),
    FOREIGN KEY (business_id, location_id, service_id) REFERENCES crm_appointment_services(business_id, location_id, id),
    FOREIGN KEY (business_id, location_id, resource_id) REFERENCES crm_appointment_resources(business_id, location_id, id)
);

CREATE TABLE crm_appointments (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    service_id uuid NOT NULL,
    resource_id uuid NOT NULL,
    service_label text NOT NULL,
    price_rial bigint CHECK (price_rial >= 0),
    status text NOT NULL CHECK (status IN ('requested','confirmed','cancelled','completed','no_show')),
    source text NOT NULL CHECK (source IN ('staff','public')),
    source_id text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 100),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    busy_from timestamptz NOT NULL,
    busy_until timestamptz NOT NULL,
    CHECK (busy_from <= starts_at AND starts_at < ends_at AND ends_at <= busy_until),
    management_hash text CHECK (management_hash ~ '^[0-9a-f]{64}$'),
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, location_id, id),
    UNIQUE (business_id, location_id, source, source_id),
    FOREIGN KEY (business_id, customer_id) REFERENCES parties(business_id, id),
    FOREIGN KEY (business_id, location_id, service_id) REFERENCES crm_appointment_services(business_id, location_id, id),
    FOREIGN KEY (business_id, location_id, resource_id) REFERENCES crm_appointment_resources(business_id, location_id, id)
);
CREATE INDEX crm_appointment_agenda ON crm_appointments(business_id, location_id, starts_at);
CREATE INDEX crm_appointment_customer ON crm_appointments(business_id, customer_id, starts_at);
CREATE INDEX crm_appointment_capacity ON crm_appointments(business_id, location_id, resource_id, busy_until)
    WHERE status IN ('requested','confirmed');
CREATE UNIQUE INDEX crm_appointment_receipt ON crm_appointments(business_id, service_id, management_hash) WHERE management_hash IS NOT NULL;

-- A command receipt and an audit fact are the same row. No contact text,
-- public link, staff note or customer access key belongs in the audit.
CREATE TABLE crm_appointment_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id uuid NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    location_id uuid NOT NULL,
    appointment_id uuid NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    request_id uuid NOT NULL,
    fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    action text NOT NULL CHECK (action IN ('book','confirm','reschedule','cancel','complete','no_show')),
    actor_id uuid,
    reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 250),
    previous jsonb,
    current_state jsonb NOT NULL,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    confirmation_due timestamptz,
    reminder_due timestamptz,
    UNIQUE (business_id, location_id, appointment_id, version),
    UNIQUE (business_id, location_id, request_id),
    FOREIGN KEY (business_id, actor_id) REFERENCES users(business_id, id) ON DELETE SET NULL (actor_id),
    FOREIGN KEY (business_id, location_id, appointment_id) REFERENCES crm_appointments(business_id, location_id, id)
);
CREATE INDEX crm_appointment_confirm_due ON crm_appointment_events(confirmation_due) WHERE confirmation_due IS NOT NULL;
CREATE INDEX crm_appointment_remind_due ON crm_appointment_events(reminder_due) WHERE reminder_due IS NOT NULL;

-- Runtime DML grants come from createAppRole: default privileges cover new
-- tables and its idempotent refresh grants existing tables to the configured
-- runtime role (including deployments overriding the default role name).
DO $$
DECLARE tab text;
BEGIN
    FOREACH tab IN ARRAY ARRAY['crm_appointment_resources','crm_appointment_services','crm_appointment_assignments','crm_appointments','crm_appointment_events'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tab);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tab);
        EXECUTE format('CREATE POLICY tenant_isolation ON %I FOR ALL USING (app_rls_bypass() OR business_id = app_current_business()) WITH CHECK (app_rls_bypass() OR business_id = app_current_business())', tab);
    END LOOP;
END $$;

-- Keep delivery and attempt dedupe in the managed template/tenant-wallet path.
ALTER TABLE kavenegar_lookup_triggers DROP CONSTRAINT kavenegar_lookup_triggers_trigger_key_check,
    ADD CHECK (trigger_key IN ('order_ready','payment_received','appointment_confirmed','appointment_reminder'));
ALTER TABLE kavenegar_lookup_trigger_sends DROP CONSTRAINT kavenegar_lookup_trigger_sends_trigger_key_check,
    ADD CHECK (trigger_key IN ('order_ready','payment_received','appointment_confirmed','appointment_reminder'));
