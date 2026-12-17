-- Operational-only additive schema for Nawras QC. Tested on isolated PostgreSQL before deployment.
-- The source of review content remains Google Sheets; review_receipts stores only
-- the ticket key and first/last-seen timestamps (created_at is generated from first_seen_at).

CREATE TABLE public.app_users (
    user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE RESTRICT,
    full_name text NOT NULL CHECK (length(btrim(full_name)) BETWEEN 1 AND 160),
    email text NOT NULL CHECK (length(btrim(email)) BETWEEN 3 AND 320),
    role text NOT NULL CHECK (role IN (
        'system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer'
    )),
    is_active boolean NOT NULL DEFAULT true,
    must_change_password boolean NOT NULL DEFAULT false,
    created_by uuid NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_users_active_role_idx ON public.app_users (role, is_active);
CREATE UNIQUE INDEX app_users_email_lower_uidx ON public.app_users (lower(email));

CREATE TABLE public.review_receipts (
    ticket_number text PRIMARY KEY CHECK (
        length(btrim(ticket_number)) BETWEEN 1 AND 128
    ),
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz GENERATED ALWAYS AS (first_seen_at) STORED,
    CONSTRAINT review_receipts_seen_order_check CHECK (last_seen_at >= first_seen_at)
);
COMMENT ON TABLE public.review_receipts IS
    'Receipt keys only: ticket_number and first/last seen timestamps; never a review-content copy.';

CREATE TABLE public.call_attempts (
    call_attempt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_number text NOT NULL REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    attempt_number smallint NOT NULL CHECK (attempt_number BETWEEN 1 AND 3),
    outcome text NOT NULL CHECK (outcome IN (
        'تم الرد', 'لم يرد - محاولة 1', 'لم يرد - محاولة 2',
        'لم يرد - 3 محاولات', 'رقم غير صحيح', 'طلب الاتصال لاحقاً'
    )),
    notes text NULL,
    callback_at timestamptz NULL,
    attempted_at timestamptz NOT NULL DEFAULT now(),
    performed_by uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT call_attempts_ticket_attempt_uk UNIQUE (ticket_number, attempt_number)
);
CREATE INDEX call_attempts_ticket_time_idx
    ON public.call_attempts (ticket_number, attempted_at DESC);
CREATE INDEX call_attempts_user_time_idx
    ON public.call_attempts (performed_by, attempted_at DESC);
CREATE INDEX call_attempts_callback_idx
    ON public.call_attempts (callback_at) WHERE callback_at IS NOT NULL;

CREATE TABLE public.audit_events (
    audit_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    event_type text NOT NULL CHECK (event_type IN (
        'user_created', 'user_disabled', 'user_role_changed', 'password_change_completed', 'call_logged',
        'followup_updated', 'write_queued', 'write_succeeded', 'write_failed',
        'write_conflict', 'sync_started', 'sync_succeeded', 'sync_failed',
        'notification_created', 'setting_changed', 'other'
    )),
    ticket_number text NULL REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    subject_type text NOT NULL DEFAULT 'system' CHECK (subject_type IN ('review', 'user', 'system')),
    subject_user_id uuid NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    changed_columns text[] NOT NULL DEFAULT ARRAY[]::text[],
    old_values jsonb NOT NULL DEFAULT '{}'::jsonb,
    new_values jsonb NOT NULL DEFAULT '{}'::jsonb,
    outcome text NOT NULL CHECK (outcome IN ('success', 'failure', 'conflict', 'info')),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT audit_events_subject_check CHECK (
        (subject_type = 'review' AND ticket_number IS NOT NULL AND subject_user_id IS NULL)
        OR (subject_type = 'user' AND ticket_number IS NULL AND subject_user_id IS NOT NULL)
        OR (subject_type = 'system' AND ticket_number IS NULL AND subject_user_id IS NULL)
    ),
    CONSTRAINT audit_events_changed_columns_check CHECK (
        (subject_type = 'review' AND changed_columns <@ ARRAY['K','L','M','N','O','P','Q','R','S','T','U']::text[])
        OR (subject_type = 'user' AND changed_columns <@ ARRAY['role','is_active','must_change_password','full_name']::text[])
        OR (subject_type = 'system' AND cardinality(changed_columns) = 0)
    ),
    CONSTRAINT audit_events_old_values_check CHECK (
        jsonb_typeof(old_values) = 'object'
        AND CASE subject_type
            WHEN 'review' THEN old_values - ARRAY['K','L','M','N','O','P','Q','R','S','T','U']::text[] = '{}'::jsonb
            WHEN 'user' THEN old_values - ARRAY['role','is_active','must_change_password','full_name']::text[] = '{}'::jsonb
            ELSE old_values = '{}'::jsonb
        END
    ),
    CONSTRAINT audit_events_new_values_check CHECK (
        jsonb_typeof(new_values) = 'object'
        AND CASE subject_type
            WHEN 'review' THEN new_values - ARRAY['K','L','M','N','O','P','Q','R','S','T','U']::text[] = '{}'::jsonb
            WHEN 'user' THEN new_values - ARRAY['role','is_active','must_change_password','full_name']::text[] = '{}'::jsonb
            ELSE new_values = '{}'::jsonb
        END
    )
);
CREATE INDEX audit_events_ticket_time_idx
    ON public.audit_events (ticket_number, created_at DESC) WHERE ticket_number IS NOT NULL;
CREATE INDEX audit_events_actor_time_idx
    ON public.audit_events (actor_user_id, created_at DESC) WHERE actor_user_id IS NOT NULL;
CREATE INDEX audit_events_type_time_idx ON public.audit_events (event_type, created_at DESC);

CREATE FUNCTION public.reject_audit_events_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
    RAISE EXCEPTION 'audit_events is append-only; % is forbidden', TG_OP
        USING ERRCODE = '55000';
    RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.reject_audit_events_mutation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER audit_events_no_update_or_delete
    BEFORE UPDATE OR DELETE ON public.audit_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_audit_events_mutation();
CREATE TRIGGER audit_events_no_truncate
    BEFORE TRUNCATE ON public.audit_events
    FOR EACH STATEMENT EXECUTE FUNCTION public.reject_audit_events_mutation();

CREATE TABLE public.pending_sheet_writes (
    pending_write_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    ticket_number text NOT NULL REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    target_columns text[] NOT NULL,
    previous_values jsonb NOT NULL,
    desired_values jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN (
        'pending', 'processing', 'succeeded', 'failed', 'conflict'
    )),
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    requested_by uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    last_error_code text NULL CHECK (
        last_error_code IS NULL OR last_error_code ~ '^[A-Z0-9_]{1,64}$'
    ),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT pending_sheet_writes_columns_check CHECK (
        cardinality(target_columns) BETWEEN 1 AND 11
        AND target_columns <@ ARRAY['K','L','M','N','O','P','Q','R','S','T','U']::text[]
    ),
    CONSTRAINT pending_sheet_writes_previous_values_check CHECK (
        jsonb_typeof(previous_values) = 'object'
        AND previous_values - ARRAY['K','L','M','N','O','P','Q','R','S','T','U']::text[] = '{}'::jsonb
    ),
    CONSTRAINT pending_sheet_writes_desired_values_check CHECK (
        jsonb_typeof(desired_values) = 'object'
        AND desired_values - ARRAY['K','L','M','N','O','P','Q','R','S','T','U']::text[] = '{}'::jsonb
    )
);
CREATE INDEX pending_sheet_writes_status_created_idx
    ON public.pending_sheet_writes (status, created_at);
CREATE INDEX pending_sheet_writes_ticket_idx
    ON public.pending_sheet_writes (ticket_number, created_at DESC);

CREATE TABLE public.notifications (
    notification_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    notification_type text NOT NULL CHECK (notification_type IN (
        'new_review', 'call_due', 'repeat_store_issue', 'merchant_at_risk', 'sync_failed',
        'write_conflict', 'followup_overdue', 'write_pending', 'other'
    )),
    ticket_number text NULL REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    target_role text NULL CHECK (target_role IS NULL OR target_role IN (
        'system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer'
    )),
    recipient_user_id uuid NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    read_at timestamptz NULL,
    CONSTRAINT notifications_recipient_check CHECK (
        target_role IS NOT NULL OR recipient_user_id IS NOT NULL
    )
);
CREATE INDEX notifications_unread_created_idx
    ON public.notifications (created_at DESC) WHERE read_at IS NULL;
CREATE INDEX notifications_recipient_unread_idx
    ON public.notifications (recipient_user_id, created_at DESC)
    WHERE recipient_user_id IS NOT NULL AND read_at IS NULL;
CREATE INDEX notifications_role_unread_idx
    ON public.notifications (target_role, created_at DESC)
    WHERE target_role IS NOT NULL AND read_at IS NULL;

CREATE TABLE public.sync_runs (
    sync_run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    status text NOT NULL DEFAULT 'running' CHECK (status IN (
        'running', 'succeeded', 'failed', 'partial'
    )),
    started_at timestamptz NOT NULL DEFAULT now(),
    finished_at timestamptz NULL,
    rows_seen integer NOT NULL DEFAULT 0 CHECK (rows_seen >= 0),
    rows_accepted integer NOT NULL DEFAULT 0 CHECK (rows_accepted >= 0),
    rows_rejected integer NOT NULL DEFAULT 0 CHECK (rows_rejected >= 0),
    error_code text NULL CHECK (error_code IS NULL OR error_code ~ '^[A-Z0-9_]{1,64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT sync_runs_time_order_check CHECK (finished_at IS NULL OR finished_at >= started_at)
);
CREATE INDEX sync_runs_started_idx ON public.sync_runs (started_at DESC);
CREATE INDEX sync_runs_status_started_idx ON public.sync_runs (status, started_at DESC);

CREATE TABLE public.sync_state (
    state_key text PRIMARY KEY CHECK (state_key ~ '^[a-z][a-z0-9_]{0,63}$'),
    status text NOT NULL DEFAULT 'idle' CHECK (status IN (
        'idle', 'running', 'succeeded', 'failed', 'partial'
    )),
    last_attempt_at timestamptz NULL,
    last_success_at timestamptz NULL,
    rows_seen integer NOT NULL DEFAULT 0 CHECK (rows_seen >= 0),
    rows_accepted integer NOT NULL DEFAULT 0 CHECK (rows_accepted >= 0),
    rows_rejected integer NOT NULL DEFAULT 0 CHECK (rows_rejected >= 0),
    error_code text NULL CHECK (error_code IS NULL OR error_code ~ '^[A-Z0-9_]{1,64}$'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.app_settings (
    setting_key text PRIMARY KEY CHECK (setting_key ~ '^[a-z][a-z0-9_]{0,63}$'),
    setting_value jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_by uuid NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT app_settings_write_flag_boolean_check CHECK (
        setting_key <> 'sheets_write_enabled' OR jsonb_typeof(setting_value) = 'boolean'
    ),
    CONSTRAINT app_settings_bootstrap_boolean_check CHECK (
        setting_key <> 'bootstrap_used' OR jsonb_typeof(setting_value) = 'boolean'
    )
);
COMMENT ON TABLE public.app_settings IS
    'Non-secret operational settings only. Credentials and tokens must not be stored here.';
INSERT INTO public.app_settings (setting_key, setting_value)
VALUES ('sheets_write_enabled', 'false'::jsonb)
ON CONFLICT (setting_key) DO NOTHING;
INSERT INTO public.app_settings (setting_key, setting_value)
VALUES ('bootstrap_used', 'false'::jsonb)
ON CONFLICT (setting_key) DO NOTHING;

-- RLS is enabled and forced everywhere. No anon/authenticated policies are created;
-- those roles have no direct table privileges. The trusted server uses service_role.
ALTER TABLE public.app_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_users FORCE ROW LEVEL SECURITY;
ALTER TABLE public.review_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.review_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.call_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.pending_sheet_writes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_sheet_writes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications FORCE ROW LEVEL SECURITY;
ALTER TABLE public.sync_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_state FORCE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings FORCE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE
    public.app_users, public.review_receipts, public.call_attempts, public.audit_events,
    public.pending_sheet_writes, public.notifications, public.sync_runs,
    public.sync_state, public.app_settings
FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.app_users, public.review_receipts, public.call_attempts,
    public.pending_sheet_writes, public.notifications, public.sync_runs,
    public.sync_state, public.app_settings
TO service_role;
-- Audit events are insert/read-only for the server as an additional privilege barrier;
-- database triggers independently reject UPDATE, DELETE, and TRUNCATE for privileged roles.
GRANT SELECT, INSERT ON TABLE public.audit_events TO service_role;
