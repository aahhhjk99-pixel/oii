-- Additive: adds the non-sheet column 'work_start' to review audit events (matches the live constraint definition).
ALTER TABLE public.audit_events
    DROP CONSTRAINT audit_events_changed_columns_check,
    DROP CONSTRAINT audit_events_old_values_check,
    DROP CONSTRAINT audit_events_new_values_check;

ALTER TABLE public.audit_events
    ADD CONSTRAINT audit_events_changed_columns_check CHECK (
        (subject_type = 'review' AND changed_columns <@ ARRAY['A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','work_start']::text[])
        OR (subject_type = 'user' AND changed_columns <@ ARRAY['role','is_active','must_change_password','full_name','email','password_reset','permission_groups','permissions','telegram_chat_id','deleted_at']::text[])
        OR (subject_type = 'system' AND (cardinality(changed_columns) = 0 OR changed_columns <@ ARRAY['features']::text[]))
    ),
    ADD CONSTRAINT audit_events_old_values_check CHECK (
        jsonb_typeof(old_values) = 'object'
        AND CASE subject_type
            WHEN 'review' THEN old_values - ARRAY['A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','work_start']::text[] = '{}'::jsonb
            WHEN 'user' THEN old_values - ARRAY['role','is_active','must_change_password','full_name','email','password_reset','permission_groups','permissions','telegram_chat_id','deleted_at']::text[] = '{}'::jsonb
            ELSE old_values = '{}'::jsonb
        END
    ),
    ADD CONSTRAINT audit_events_new_values_check CHECK (
        jsonb_typeof(new_values) = 'object'
        AND CASE subject_type
            WHEN 'review' THEN new_values - ARRAY['A','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','work_start']::text[] = '{}'::jsonb
            WHEN 'user' THEN new_values - ARRAY['role','is_active','must_change_password','full_name','email','password_reset','permission_groups','permissions','telegram_chat_id','deleted_at']::text[] = '{}'::jsonb
            ELSE new_values = '{}'::jsonb OR (subject_type = 'system' AND new_values - ARRAY['features']::text[] = '{}'::jsonb)
        END
    );
