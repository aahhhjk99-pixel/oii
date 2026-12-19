-- "بانتظار رد التاجر": agent-parked tickets waiting for the merchant to reply (operational DB only; sheet untouched).
CREATE TABLE IF NOT EXISTS public.ticket_merchant_wait (
  ticket_number text PRIMARY KEY REFERENCES public.review_receipts(ticket_number) ON DELETE CASCADE,
  note text,
  set_by uuid NOT NULL REFERENCES public.app_users(user_id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_merchant_wait_note_len CHECK (char_length(coalesce(note,'')) <= 300)
);
ALTER TABLE public.ticket_merchant_wait ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS ticket_merchant_wait_created_idx ON public.ticket_merchant_wait (created_at);
