alter table public.notifications drop constraint if exists notifications_notification_type_check;
alter table public.notifications add constraint notifications_notification_type_check check (notification_type in (
  'new_review','call_due','repeat_store_issue','merchant_at_risk','sync_failed','write_conflict',
  'followup_overdue','write_pending','call_exhausted','callback_due','assignment','manual','call_update',
  'login_alert','daily_digest','daily_brief','weekly_report','weekly_digest','note_added','priority_changed','other'
));
