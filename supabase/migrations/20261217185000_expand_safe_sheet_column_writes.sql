-- Additive, not yet applied: expands safe cell writes while keeping B, row 1, and formulas protected.
-- Run only against a disposable local/test PostgreSQL database until the isolated migration test passes.

ALTER TABLE public.audit_events
    DROP CONSTRAINT audit_events_changed_columns_check,
    DROP CONSTRAINT audit_events_old_values_check,
    DROP CONSTRAINT audit_events_new_values_check;

ALTER TABLE public.audit_events
    ADD CONSTRAINT audit_events_changed_columns_check CHECK (
        (subject_type = 'review' AND changed_columns <@ ARRAY[
            'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
        ]::text[])
        OR (subject_type = 'user' AND changed_columns <@ ARRAY['role','is_active','must_change_password','full_name']::text[])
        OR (subject_type = 'system' AND cardinality(changed_columns) = 0)
    ),
    ADD CONSTRAINT audit_events_old_values_check CHECK (
        jsonb_typeof(old_values) = 'object'
        AND CASE subject_type
            WHEN 'review' THEN old_values - ARRAY[
                'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
            ]::text[] = '{}'::jsonb
            WHEN 'user' THEN old_values - ARRAY['role','is_active','must_change_password','full_name']::text[] = '{}'::jsonb
            ELSE old_values = '{}'::jsonb
        END
    ),
    ADD CONSTRAINT audit_events_new_values_check CHECK (
        jsonb_typeof(new_values) = 'object'
        AND CASE subject_type
            WHEN 'review' THEN new_values - ARRAY[
                'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
            ]::text[] = '{}'::jsonb
            WHEN 'user' THEN new_values - ARRAY['role','is_active','must_change_password','full_name']::text[] = '{}'::jsonb
            ELSE new_values = '{}'::jsonb
        END
    );

ALTER TABLE public.pending_sheet_writes
    DROP CONSTRAINT pending_sheet_writes_columns_check,
    DROP CONSTRAINT pending_sheet_writes_previous_values_check,
    DROP CONSTRAINT pending_sheet_writes_desired_values_check;

ALTER TABLE public.pending_sheet_writes
    ADD CONSTRAINT pending_sheet_writes_columns_check CHECK (
        cardinality(target_columns) BETWEEN 1 AND 20
        AND target_columns <@ ARRAY[
            'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
        ]::text[]
    ),
    ADD CONSTRAINT pending_sheet_writes_previous_values_check CHECK (
        jsonb_typeof(previous_values) = 'object'
        AND previous_values - ARRAY[
            'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
        ]::text[] = '{}'::jsonb
    ),
    ADD CONSTRAINT pending_sheet_writes_desired_values_check CHECK (
        jsonb_typeof(desired_values) = 'object'
        AND desired_values - ARRAY[
            'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
        ]::text[] = '{}'::jsonb
    );

CREATE TABLE public.user_column_write_grants (
    user_id uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    column_code text NOT NULL CHECK (column_code IN (
        'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
    )),
    granted_by uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    granted_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT user_column_write_grants_pk PRIMARY KEY (user_id, column_code)
);
CREATE INDEX user_column_write_grants_column_idx
    ON public.user_column_write_grants (column_code, user_id);
COMMENT ON TABLE public.user_column_write_grants IS
    'Explicit per-account column grants. system_admin access is implicit and formula cells remain forbidden.';

CREATE TABLE public.column_permission_events (
    permission_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_user_id uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    subject_user_id uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    column_code text NOT NULL CHECK (column_code IN (
        'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
    )),
    action text NOT NULL CHECK (action IN ('granted', 'revoked')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX column_permission_events_subject_time_idx
    ON public.column_permission_events (subject_user_id, created_at DESC);
CREATE INDEX column_permission_events_actor_time_idx
    ON public.column_permission_events (actor_user_id, created_at DESC);

ALTER TABLE public.user_column_write_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_column_write_grants FORCE ROW LEVEL SECURITY;
ALTER TABLE public.column_permission_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.column_permission_events FORCE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON TABLE public.user_column_write_grants, public.column_permission_events
    FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_column_write_grants TO service_role;
GRANT SELECT, INSERT ON TABLE public.column_permission_events TO service_role;

CREATE FUNCTION public.reject_column_permission_event_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
    RAISE EXCEPTION 'column_permission_events is append-only; % is forbidden', TG_OP
        USING ERRCODE = '55000';
    RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.reject_column_permission_event_mutation() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER column_permission_events_no_update_or_delete
    BEFORE UPDATE OR DELETE ON public.column_permission_events
    FOR EACH ROW EXECUTE FUNCTION public.reject_column_permission_event_mutation();
CREATE TRIGGER column_permission_events_no_truncate
    BEFORE TRUNCATE ON public.column_permission_events
    FOR EACH STATEMENT EXECUTE FUNCTION public.reject_column_permission_event_mutation();

CREATE FUNCTION public.reject_column_grant_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $function$
BEGIN
    RAISE EXCEPTION 'column grants are revoked by deleting the active grant; UPDATE is forbidden'
        USING ERRCODE = '55000';
    RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.reject_column_grant_update() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER user_column_write_grants_no_update
    BEFORE UPDATE ON public.user_column_write_grants
    FOR EACH ROW EXECUTE FUNCTION public.reject_column_grant_update();

-- The only server-role grant mutation entry point verifies the admin actor and appends its audit event atomically.
CREATE FUNCTION public.set_user_column_write_grant(
    p_actor_user_id uuid,
    p_subject_user_id uuid,
    p_column_code text,
    p_granted boolean
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
    actor_role text;
    actor_active boolean;
    subject_role text;
    changed boolean := false;
    affected integer := 0;
BEGIN
    SELECT role, is_active INTO actor_role, actor_active
      FROM public.app_users WHERE user_id = p_actor_user_id;
    IF actor_role IS DISTINCT FROM 'system_admin' OR actor_active IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'active system administrator required' USING ERRCODE = '42501';
    END IF;

    SELECT role INTO subject_role FROM public.app_users WHERE user_id = p_subject_user_id;
    IF NOT FOUND OR subject_role = 'system_admin' THEN
        RAISE EXCEPTION 'target account is unavailable for column grants' USING ERRCODE = '42501';
    END IF;
    IF p_column_code NOT IN (
        'A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U'
    ) THEN
        RAISE EXCEPTION 'column is not in the safe allow-list' USING ERRCODE = '22023';
    END IF;

    IF p_granted THEN
        INSERT INTO public.user_column_write_grants (user_id, column_code, granted_by)
        VALUES (p_subject_user_id, p_column_code, p_actor_user_id)
        ON CONFLICT (user_id, column_code) DO NOTHING;
        GET DIAGNOSTICS affected = ROW_COUNT;
        changed := affected = 1;
    ELSE
        DELETE FROM public.user_column_write_grants
         WHERE user_id = p_subject_user_id AND column_code = p_column_code;
        GET DIAGNOSTICS affected = ROW_COUNT;
        changed := affected = 1;
    END IF;

    IF changed THEN
        INSERT INTO public.column_permission_events (actor_user_id, subject_user_id, column_code, action)
        VALUES (p_actor_user_id, p_subject_user_id, p_column_code, CASE WHEN p_granted THEN 'granted' ELSE 'revoked' END);
    END IF;
    RETURN changed;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_user_column_write_grant(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_user_column_write_grant(uuid, uuid, text, boolean) TO service_role;
