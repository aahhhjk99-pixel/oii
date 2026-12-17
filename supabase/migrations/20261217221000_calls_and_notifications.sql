-- Call attempts (1..3 per ticket) and the notification system.

ALTER TABLE public.call_attempts
    ADD COLUMN IF NOT EXISTS request_id uuid NULL;
CREATE UNIQUE INDEX IF NOT EXISTS call_attempts_request_id_key
    ON public.call_attempts (request_id) WHERE request_id IS NOT NULL;
ALTER TABLE public.call_attempts DROP CONSTRAINT IF EXISTS call_attempts_outcome_check;
ALTER TABLE public.call_attempts ADD CONSTRAINT call_attempts_outcome_check CHECK (outcome IN ('answered', 'no_answer', 'invalid_number', 'callback_requested'));

CREATE TABLE IF NOT EXISTS public.review_assignments (
    ticket_number text PRIMARY KEY REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    assigned_to uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    assigned_by uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS review_assignments_user_idx ON public.review_assignments (assigned_to, updated_at DESC);
ALTER TABLE public.review_assignments ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_notification_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_notification_type_check CHECK (notification_type IN (
    'new_review', 'call_due', 'repeat_store_issue', 'merchant_at_risk', 'sync_failed',
    'write_conflict', 'followup_overdue', 'write_pending', 'call_exhausted', 'callback_due',
    'assignment', 'manual', 'call_update', 'other'
));
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS title text NULL;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS message text NULL;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'info';
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_severity_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_severity_check CHECK (severity IN ('info', 'success', 'warning', 'danger'));
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS created_by uuid NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS is_manual boolean NOT NULL DEFAULT false;
ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS dedupe_key text NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notifications_dedupe_key_unique
    ON public.notifications (recipient_user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS notifications_recipient_created_idx
    ON public.notifications (recipient_user_id, created_at DESC);

ALTER TABLE public.audit_events DROP CONSTRAINT IF EXISTS audit_events_event_type_check;
ALTER TABLE public.audit_events ADD CONSTRAINT audit_events_event_type_check CHECK (event_type IN (
    'user_created', 'user_disabled', 'user_role_changed', 'password_change_completed', 'call_logged',
    'followup_updated', 'write_queued', 'write_succeeded', 'write_failed',
    'write_conflict', 'sync_started', 'sync_succeeded', 'sync_failed',
    'notification_created', 'setting_changed', 'assignment_changed', 'other'
));
