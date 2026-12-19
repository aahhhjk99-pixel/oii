-- Support-ticket KPIs: explicit "I started working on this ticket" marker + KPI targets.
-- Operational DB only; the sheet stays the source of truth and is never written by these tables.
CREATE TABLE IF NOT EXISTS public.ticket_work_starts (
  ticket_number text PRIMARY KEY REFERENCES public.review_receipts(ticket_number) ON DELETE CASCADE,
  started_by uuid NOT NULL REFERENCES public.app_users(user_id) ON DELETE RESTRICT,
  started_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto'))
);
CREATE INDEX IF NOT EXISTS ticket_work_starts_started_idx ON public.ticket_work_starts (started_by, started_at);
ALTER TABLE public.ticket_work_starts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.kpi_settings (
  id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  targets jsonb NOT NULL DEFAULT '{"reachRate":80,"slaOnTime":90,"firstTouch":70,"firstTouchResolution":50,"qualityClosure":80}'::jsonb,
  updated_by uuid REFERENCES public.app_users(user_id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.kpi_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
ALTER TABLE public.kpi_settings ENABLE ROW LEVEL SECURITY;
