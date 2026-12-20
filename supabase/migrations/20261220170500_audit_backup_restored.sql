alter table public.audit_events drop constraint if exists audit_events_event_type_check;
alter table public.audit_events add constraint audit_events_event_type_check check (event_type = any (array[
  'user_created','user_disabled','user_role_changed','column_permission_granted','column_permission_revoked',
  'call_logged','assignment_changed','followup_updated','write_queued','write_succeeded','write_failed','write_conflict',
  'sync_started','sync_succeeded','sync_failed','notification_created','setting_changed','note_added','note_deleted',
  'priority_changed','login_alert','signout_all','notifications_archived','password_change_completed','user_updated',
  'user_email_changed','user_password_reset','permission_group_created','permission_group_updated','permission_group_deleted',
  'user_permissions_changed','feature_toggled','user_deleted','backup_restored','other'
]));
