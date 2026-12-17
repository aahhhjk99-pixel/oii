-- Internal team notes, ticket priority, login alerts, and new notification types.

CREATE TABLE IF NOT EXISTS public.ticket_notes (
    note_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_number text NOT NULL REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
    created_by uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ticket_notes_ticket_idx ON public.ticket_notes (ticket_number, created_at DESC);
ALTER TABLE public.ticket_notes ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.ticket_priorities (
    ticket_number text PRIMARY KEY REFERENCES public.review_receipts (ticket_number) ON DELETE RESTRICT,
    priority text NOT NULL CHECK (priority IN ('عاجل', 'عادي', 'منخفض')),
    set_by uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ticket_priorities ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.login_events (
    login_event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.app_users (user_id) ON DELETE RESTRICT,
    device_hash text NOT NULL CHECK (device_hash ~ '^[a-f0-9]{16,64}$'),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS login_events_user_device_key ON public.login_events (user_id, device_hash);
ALTER TABLE public.login_events ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_notification_type_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_notification_type_check CHECK (notification_type IN (
    'new_review', 'call_due', 'repeat_store_issue', 'merchant_at_risk', 'sync_failed',
    'write_conflict', 'followup_overdue', 'write_pending', 'call_exhausted', 'callback_due',
    'assignment', 'manual', 'call_update', 'login_alert', 'daily_digest', 'note_added', 'priority_changed', 'other'
));
