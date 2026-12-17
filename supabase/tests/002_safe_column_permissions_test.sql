-- ISOLATED TEST ONLY. Never execute against a production database.
-- Prerequisites: apply the operational schema migration and 20261217185000 migration to disposable PostgreSQL.
-- Run with: psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/002_safe_column_permissions_test.sql
-- All synthetic rows are rolled back.

BEGIN;
CREATE FUNCTION pg_temp.reject_test_grant_event()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
    IF NEW.column_code = 'D' THEN
        RAISE EXCEPTION 'forced isolated permission-event failure';
    END IF;
    RETURN NEW;
END;
$function$;
CREATE TRIGGER isolated_permission_event_failure
    BEFORE INSERT ON public.column_permission_events
    FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_test_grant_event();

DO $test$
DECLARE
    user_one uuid := gen_random_uuid();
    user_two uuid := gen_random_uuid();
    ticket text := 'ISOLATED-COLUMN-PERMISSION-TEST';
    audit_id uuid;
    event_id uuid;
    blocked boolean := false;
    has_rls boolean;
    forces_rls boolean;
    privilege_name text;
    changed boolean;
    permission_event_count integer;
    atomic_failure_caught boolean := false;
BEGIN
    FOREACH ticket IN ARRAY ARRAY['ISOLATED-COLUMN-PERMISSION-TEST'] LOOP
        INSERT INTO auth.users (id) VALUES (user_one), (user_two);
        INSERT INTO public.app_users (user_id, full_name, email, role)
        VALUES
            (user_one, 'Isolated Grant Actor', 'grant-actor@example.invalid', 'system_admin'),
            (user_two, 'Isolated Grant Target', 'grant-target@example.invalid', 'review_agent');
        INSERT INTO public.review_receipts (ticket_number) VALUES (ticket);

        FOREACH privilege_name IN ARRAY ARRAY['user_column_write_grants','column_permission_events'] LOOP
            SELECT c.relrowsecurity, c.relforcerowsecurity
              INTO has_rls, forces_rls
              FROM pg_catalog.pg_class c
              JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relname = privilege_name;
            IF NOT has_rls OR NOT forces_rls THEN
                RAISE EXCEPTION 'RLS is not enabled and forced on public.%', privilege_name;
            END IF;
            IF has_table_privilege('anon', format('public.%I', privilege_name), 'SELECT')
               OR has_table_privilege('authenticated', format('public.%I', privilege_name), 'SELECT') THEN
                RAISE EXCEPTION 'client roles unexpectedly have access to public.%', privilege_name;
            END IF;
        END LOOP;

        INSERT INTO public.user_column_write_grants (user_id, column_code, granted_by)
        VALUES (user_two, 'A', user_one);
        BEGIN
            INSERT INTO public.user_column_write_grants (user_id, column_code, granted_by)
            VALUES (user_two, 'B', user_one);
            RAISE EXCEPTION 'column B unexpectedly accepted as a grant';
        EXCEPTION WHEN check_violation THEN NULL;
        END;

        INSERT INTO public.pending_sheet_writes (
            request_id, ticket_number, target_columns, previous_values, desired_values, requested_by
        ) VALUES (
            gen_random_uuid(), ticket, ARRAY['A','C'], '{"A":"old","C":"code"}'::jsonb,
            '{"A":"new","C":"new-code"}'::jsonb, user_two
        );
        BEGIN
            INSERT INTO public.pending_sheet_writes (
                request_id, ticket_number, target_columns, previous_values, desired_values, requested_by
            ) VALUES (
                gen_random_uuid(), ticket, ARRAY['B'], '{"B":"old"}'::jsonb,
                '{"B":"new"}'::jsonb, user_two
            );
            RAISE EXCEPTION 'pending write unexpectedly accepted column B';
        EXCEPTION WHEN check_violation THEN NULL;
        END;

        INSERT INTO public.audit_events (
            actor_user_id, event_type, subject_type, ticket_number, changed_columns,
            old_values, new_values, outcome
        ) VALUES (
            user_one, 'followup_updated', 'review', ticket, ARRAY['A'],
            '{"A":"old"}'::jsonb, '{"A":"new"}'::jsonb, 'success'
        ) RETURNING audit_event_id INTO audit_id;
        BEGIN
            INSERT INTO public.audit_events (
                actor_user_id, event_type, subject_type, ticket_number, changed_columns,
                old_values, new_values, outcome
            ) VALUES (
                user_one, 'followup_updated', 'review', ticket, ARRAY['B'],
                '{"B":"old"}'::jsonb, '{"B":"new"}'::jsonb, 'success'
            );
            RAISE EXCEPTION 'audit_events unexpectedly accepted column B';
        EXCEPTION WHEN check_violation THEN NULL;
        END;

        INSERT INTO public.column_permission_events (actor_user_id, subject_user_id, column_code, action)
        VALUES (user_one, user_two, 'A', 'granted') RETURNING permission_event_id INTO event_id;
        BEGIN
            UPDATE public.column_permission_events SET action = 'revoked' WHERE permission_event_id = event_id;
            RAISE EXCEPTION 'permission event UPDATE unexpectedly succeeded';
        EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true;
        END;
        IF NOT blocked THEN RAISE EXCEPTION 'permission event immutability trigger did not fire'; END IF;
        blocked := false;
        BEGIN
            DELETE FROM public.column_permission_events WHERE permission_event_id = event_id;
            RAISE EXCEPTION 'permission event DELETE unexpectedly succeeded';
        EXCEPTION WHEN SQLSTATE '55000' THEN blocked := true;
        END;
        IF NOT blocked THEN RAISE EXCEPTION 'permission event delete trigger did not fire'; END IF;

        IF has_table_privilege('service_role', 'public.column_permission_events', 'UPDATE')
           OR has_table_privilege('service_role', 'public.column_permission_events', 'DELETE') THEN
            RAISE EXCEPTION 'service_role unexpectedly can mutate or delete permission events';
        END IF;
        IF has_table_privilege('service_role', 'public.user_column_write_grants', 'UPDATE') THEN
            RAISE EXCEPTION 'service_role unexpectedly can UPDATE grants';
        END IF;

        IF NOT has_function_privilege('service_role', 'public.set_user_column_write_grant(uuid,uuid,text,boolean)', 'EXECUTE')
           OR has_function_privilege('anon', 'public.set_user_column_write_grant(uuid,uuid,text,boolean)', 'EXECUTE')
           OR has_function_privilege('authenticated', 'public.set_user_column_write_grant(uuid,uuid,text,boolean)', 'EXECUTE') THEN
            RAISE EXCEPTION 'grant RPC privileges do not match the server-only policy';
        END IF;

        changed := public.set_user_column_write_grant(user_one, user_two, 'C', true);
        IF NOT changed OR NOT EXISTS (
            SELECT 1 FROM public.user_column_write_grants WHERE user_id = user_two AND column_code = 'C'
        ) THEN
            RAISE EXCEPTION 'grant RPC did not create the active grant';
        END IF;
        SELECT count(*) INTO permission_event_count FROM public.column_permission_events
         WHERE actor_user_id = user_one AND subject_user_id = user_two AND column_code = 'C' AND action = 'granted';
        IF permission_event_count <> 1 THEN RAISE EXCEPTION 'grant RPC did not append exactly one grant event'; END IF;
        changed := public.set_user_column_write_grant(user_one, user_two, 'C', true);
        IF changed THEN RAISE EXCEPTION 'idempotent grant unexpectedly reported a state change'; END IF;
        SELECT count(*) INTO permission_event_count FROM public.column_permission_events
         WHERE actor_user_id = user_one AND subject_user_id = user_two AND column_code = 'C';
        IF permission_event_count <> 1 THEN RAISE EXCEPTION 'idempotent grant appended a duplicate event'; END IF;

        changed := public.set_user_column_write_grant(user_one, user_two, 'C', false);
        IF NOT changed OR EXISTS (
            SELECT 1 FROM public.user_column_write_grants WHERE user_id = user_two AND column_code = 'C'
        ) THEN
            RAISE EXCEPTION 'revoke RPC did not remove the active grant';
        END IF;
        SELECT count(*) INTO permission_event_count FROM public.column_permission_events
         WHERE actor_user_id = user_one AND subject_user_id = user_two AND column_code = 'C';
        IF permission_event_count <> 2 THEN RAISE EXCEPTION 'revoke RPC did not append its event'; END IF;

        BEGIN
            PERFORM public.set_user_column_write_grant(user_two, user_two, 'A', true);
            RAISE EXCEPTION 'non-administrator unexpectedly changed a grant';
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;

        BEGIN
            PERFORM public.set_user_column_write_grant(user_one, user_two, 'D', true);
        EXCEPTION WHEN raise_exception THEN atomic_failure_caught := true;
        END;
        IF NOT atomic_failure_caught OR EXISTS (
            SELECT 1 FROM public.user_column_write_grants WHERE user_id = user_two AND column_code = 'D'
        ) OR EXISTS (
            SELECT 1 FROM public.column_permission_events WHERE subject_user_id = user_two AND column_code = 'D'
        ) THEN
            RAISE EXCEPTION 'grant RPC did not roll back the grant when event insertion failed';
        END IF;
    END LOOP;
END;
$test$;
ROLLBACK;
SELECT 'PASS: safe columns exclude B; grants are server-only; permission events are append-only' AS test_result;
