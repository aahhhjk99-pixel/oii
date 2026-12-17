-- ISOLATED TEST ONLY. Do not run against production.
-- Prerequisite: apply supabase/migrations/20261216192000_create_operational_tables.sql
-- to a disposable local/test Supabase database. Run with:
--   psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/001_operational_schema_test.sql
-- All test data is rolled back before this file exits.

BEGIN;

DO $test$
DECLARE
    rel_name text;
    has_rls boolean;
    forces_rls boolean;
    col_names text[];
    audit_id uuid;
    test_user_id uuid := gen_random_uuid();
    bootstrap_claimed boolean := false;
    second_bootstrap_claimed boolean := false;
    update_blocked boolean := false;
    delete_blocked boolean := false;
    truncate_blocked boolean := false;
    row_still_present boolean;
    privilege_name text;
BEGIN
    FOREACH rel_name IN ARRAY ARRAY[
        'app_users', 'review_receipts', 'call_attempts', 'audit_events',
        'pending_sheet_writes', 'notifications', 'sync_runs', 'sync_state', 'app_settings'
    ] LOOP
        SELECT c.relrowsecurity, c.relforcerowsecurity
          INTO has_rls, forces_rls
          FROM pg_catalog.pg_class AS c
          JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = rel_name AND c.relkind = 'r';
        IF NOT FOUND OR NOT has_rls OR NOT forces_rls THEN
            RAISE EXCEPTION 'RLS is not enabled and forced on public.%', rel_name;
        END IF;

        FOREACH privilege_name IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'] LOOP
            IF has_table_privilege('anon', format('public.%I', rel_name), privilege_name) THEN
                RAISE EXCEPTION 'anon unexpectedly has % on public.%', privilege_name, rel_name;
            END IF;
            IF has_table_privilege('authenticated', format('public.%I', rel_name), privilege_name) THEN
                RAISE EXCEPTION 'authenticated unexpectedly has % on public.%', privilege_name, rel_name;
            END IF;
        END LOOP;
        IF NOT has_table_privilege('service_role', format('public.%I', rel_name), 'SELECT') THEN
            RAISE EXCEPTION 'service_role cannot SELECT public.%', rel_name;
        END IF;
    END LOOP;

    IF NOT has_table_privilege('service_role', 'public.audit_events', 'INSERT') THEN
        RAISE EXCEPTION 'service_role cannot append audit events';
    END IF;
    IF has_table_privilege('service_role', 'public.audit_events', 'UPDATE')
       OR has_table_privilege('service_role', 'public.audit_events', 'DELETE') THEN
        RAISE EXCEPTION 'service_role unexpectedly has UPDATE or DELETE on audit_events';
    END IF;

    SELECT array_agg(column_name ORDER BY column_name)
      INTO col_names
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'review_receipts';
    IF col_names IS DISTINCT FROM ARRAY['created_at','first_seen_at','last_seen_at','ticket_number']::text[] THEN
        RAISE EXCEPTION 'review_receipts has unexpected columns: %', col_names;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_constraint
         WHERE conrelid = 'public.app_users'::regclass
           AND conname = 'app_users_role_check'
    ) THEN
        RAISE EXCEPTION 'app_users role allow-list constraint is missing';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.app_settings
         WHERE setting_key = 'sheets_write_enabled' AND setting_value = 'false'::jsonb
    ) THEN
        RAISE EXCEPTION 'sheet writes are not explicitly disabled by default';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.app_settings
         WHERE setting_key = 'bootstrap_used' AND setting_value = 'false'::jsonb
    ) THEN
        RAISE EXCEPTION 'one-time bootstrap is not explicitly unused by default';
    END IF;
    UPDATE public.app_settings
       SET setting_value = 'true'::jsonb
     WHERE setting_key = 'bootstrap_used' AND setting_value = 'false'::jsonb
     RETURNING true INTO bootstrap_claimed;
    IF bootstrap_claimed IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'first bootstrap claim did not acquire the lock';
    END IF;
    UPDATE public.app_settings
       SET setting_value = 'true'::jsonb
     WHERE setting_key = 'bootstrap_used' AND setting_value = 'false'::jsonb
     RETURNING true INTO second_bootstrap_claimed;
    IF second_bootstrap_claimed IS TRUE THEN
        RAISE EXCEPTION 'bootstrap lock was not one-time';
    END IF;
    BEGIN
        UPDATE public.app_settings SET setting_value = '"true"'::jsonb
         WHERE setting_key = 'bootstrap_used';
        RAISE EXCEPTION 'bootstrap_used accepted a non-boolean value';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;
    IF (SELECT count(*) FROM pg_catalog.pg_trigger
         WHERE tgrelid = 'public.audit_events'::regclass AND NOT tgisinternal
           AND tgname IN ('audit_events_no_update_or_delete', 'audit_events_no_truncate')) <> 2 THEN
        RAISE EXCEPTION 'audit immutability triggers are missing';
    END IF;

    -- Exercise a receipt insert/update using synthetic, non-customer data.
    INSERT INTO public.review_receipts (ticket_number)
    VALUES ('ISOLATED-SCHEMA-TEST')
    ON CONFLICT (ticket_number) DO UPDATE SET last_seen_at = now();

    -- Exercise UPDATE, DELETE, and TRUNCATE protections as the test DB owner.
    INSERT INTO public.audit_events (event_type, outcome)
    VALUES ('other', 'info')
    RETURNING audit_event_id INTO audit_id;

    -- Exercise user-subject audit constraints with synthetic identities only.
    INSERT INTO auth.users (id) VALUES (test_user_id);
    INSERT INTO public.app_users (user_id, full_name, email, role)
    VALUES (test_user_id, 'Isolated Test User', 'isolated-test@example.invalid', 'viewer');
    INSERT INTO public.audit_events (
        actor_user_id, event_type, subject_type, subject_user_id,
        changed_columns, old_values, new_values, outcome
    ) VALUES (
        test_user_id, 'user_role_changed', 'user', test_user_id,
        ARRAY['role'], '{"role":"viewer"}'::jsonb,
        '{"role":"company_manager"}'::jsonb, 'success'
    );
    BEGIN
        INSERT INTO public.audit_events (
            actor_user_id, event_type, subject_type, subject_user_id,
            changed_columns, old_values, new_values, outcome
        ) VALUES (
            test_user_id, 'user_role_changed', 'user', test_user_id,
            ARRAY['email'], '{"role":"viewer"}'::jsonb,
            '{"email":"wrong@example.invalid"}'::jsonb, 'success'
        );
        RAISE EXCEPTION 'user audit accepted an unapproved changed column';
    EXCEPTION WHEN check_violation THEN
        NULL;
    END;

    BEGIN
        UPDATE public.audit_events SET outcome = 'success' WHERE audit_event_id = audit_id;
        RAISE EXCEPTION 'audit UPDATE unexpectedly succeeded';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        update_blocked := true;
    END;
    BEGIN
        DELETE FROM public.audit_events WHERE audit_event_id = audit_id;
        RAISE EXCEPTION 'audit DELETE unexpectedly succeeded';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        delete_blocked := true;
    END;
    BEGIN
        TRUNCATE TABLE public.audit_events;
        RAISE EXCEPTION 'audit TRUNCATE unexpectedly succeeded';
    EXCEPTION WHEN SQLSTATE '55000' THEN
        truncate_blocked := true;
    END;
    IF NOT update_blocked OR NOT delete_blocked OR NOT truncate_blocked THEN
        RAISE EXCEPTION 'one or more audit immutability checks did not block the operation';
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.audit_events WHERE audit_event_id = audit_id)
      INTO row_still_present;
    IF NOT row_still_present THEN
        RAISE EXCEPTION 'audit event did not survive attempted mutation';
    END IF;
END;
$test$;

ROLLBACK;

SELECT 'PASS: operational schema, RLS/grants, minimal receipt columns, default write-off, and audit immutability verified in isolated DB' AS test_result;
