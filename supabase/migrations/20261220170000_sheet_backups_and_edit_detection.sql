-- In-app backups of the follow-up columns K:U and detection of manual edits in the sheet.
create table if not exists public.sheet_snapshots (
  snapshot_id bigserial primary key,
  ticket_number text not null,
  fingerprint text not null,
  values jsonb not null,
  captured_at timestamptz not null default now(),
  unique (ticket_number, fingerprint)
);
create index if not exists sheet_snapshots_ticket_idx on public.sheet_snapshots (ticket_number, captured_at desc);
alter table public.sheet_snapshots enable row level security;
revoke all on public.sheet_snapshots from anon, authenticated;

create table if not exists public.sheet_row_state (
  ticket_number text primary key,
  fingerprint text not null,
  captured_at timestamptz not null default now()
);
alter table public.sheet_row_state enable row level security;
revoke all on public.sheet_row_state from anon, authenticated;

alter table public.notifications drop constraint if exists notifications_notification_type_check;
alter table public.notifications add constraint notifications_notification_type_check check (notification_type in (
  'new_review','call_due','repeat_store_issue','merchant_at_risk','sync_failed','write_conflict',
  'followup_overdue','write_pending','call_exhausted','callback_due','assignment','manual','call_update',
  'login_alert','daily_digest','daily_brief','weekly_report','weekly_digest','note_added','priority_changed',
  'sheet_edit_detected','other'
));

-- Keep 60 days of history.
create or replace function public.nawras_prune_snapshots() returns void language sql security definer set search_path to 'public' as $$
  delete from public.sheet_snapshots where captured_at < now() - interval '60 days';
$$;
select cron.schedule('nawras_prune_snapshots', '30 2 * * *', 'select public.nawras_prune_snapshots()');
