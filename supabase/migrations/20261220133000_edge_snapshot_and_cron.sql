-- Shared Google Sheets snapshot for serverless instances (Supabase Edge Functions).
-- Service-role only: RLS is enabled and no policies are granted.
create table if not exists public.sheets_review_snapshot (
  snapshot_key text primary key,
  payload jsonb not null,
  fetched_at timestamptz not null default now()
);

alter table public.sheets_review_snapshot enable row level security;
revoke all on public.sheets_review_snapshot from anon, authenticated;

-- Scheduled notifications + Sheets snapshot refresh (replaces the Node setInterval loops).
-- The cron secret is read from server_secrets (service-role only table).
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.nawras_edge_cron()
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  cron_secret text;
begin
  select value into cron_secret from public.server_secrets where name = 'NAWRAS_CRON_SECRET';
  if cron_secret is null or length(cron_secret) < 32 then
    return;
  end if;
  perform net.http_post(
    url := 'https://oqveornzaibizvsxhkqb.supabase.co/functions/v1/api/_cron',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', cron_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
end;
$$;

revoke all on function public.nawras_edge_cron() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('nawras_edge_cron');
exception when others then
  null;
end;
$$;

select cron.schedule('nawras_edge_cron', '* * * * *', $$select public.nawras_edge_cron();$$);
