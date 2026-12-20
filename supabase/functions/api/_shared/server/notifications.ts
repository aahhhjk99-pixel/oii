import type { SystemRole } from '../src/domain/types.ts';
import { getAdminClient } from './db.ts';
import { sendTelegramMany, telegramConfigured } from './telegram.ts';

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'danger';

export const NOTIFICATION_TYPE_LABELS: Record<string, string> = {
  new_review: 'تقييم سلبي جديد',
  call_due: 'موعد الاتصال يقترب',
  repeat_store_issue: 'تكرار تقييمات لمتجر',
  merchant_at_risk: 'التاجر يفكّر يوقف التعامل',
  sync_failed: 'فشل في المزامنة',
  write_conflict: 'تعارض في بيانات المتابعة',
  followup_overdue: 'تجاوز مهلة 24 ساعة',
  write_pending: 'تحديث بانتظار الإرسال',
  call_exhausted: 'استنفاد محاولات الاتصال الثلاث',
  callback_due: 'موعد إعادة الاتصال',
  assignment: 'إسناد تذكرة لك',
  manual: 'رسالة من الإدارة',
  daily_brief: 'مهامك لليوم',
  weekly_report: 'التقرير الأسبوعي',
  sheet_edit_detected: 'تعديل يدوي في الشيت',
  daily_digest: 'الملخص الصباحي',
  other: 'تنبيه عام',
};

export interface NotificationDraft {
  type: string;
  title: string;
  message: string;
  severity?: NotificationSeverity;
  ticketNumber?: string | null;
  /** Specific recipients (user ids). Always resolved to real accounts. */
  recipients: string[];
  /** Role shown on the card; defaults to null when recipients belong to mixed roles. */
  targetRole?: SystemRole | null;
  /** When present, the same recipient will not receive the same key twice. */
  dedupeKey?: string | null;
  createdBy?: string | null;
  isManual?: boolean;
}

export interface NotificationRow {
  recipient_user_id: string;
  notification_type: string;
  title: string;
  message: string;
  severity: NotificationSeverity;
  ticket_number: string | null;
  target_role: string | null;
  dedupe_key: string | null;
  created_by: string | null;
  is_manual: boolean;
}

/** Read-only map of active accounts: user id -> role. */
export async function activeAccounts(): Promise<Map<string, SystemRole>> {
  const { data, error } = await getAdminClient().from('app_users')
    .select('user_id,role').eq('is_active', true).is('deleted_at', null).limit(500);
  if (error) throw new Error('تعذر قراءة الحسابات النشطة.');
  return new Map((data || []).map((row) => [row.user_id as string, row.role as SystemRole]));
}

export function recipientsForRoles(accounts: Map<string, SystemRole>, roles: readonly SystemRole[]): string[] {
  const wanted = new Set(roles);
  return [...accounts.entries()].filter(([, role]) => wanted.has(role)).map(([id]) => id);
}

/**
 * Insert notification rows, skipping duplicates of (recipient, dedupe_key).
 * Never throws for a single duplicate; returns the number of rows stored.
 */
export async function deliverNotifications(drafts: NotificationDraft[]): Promise<number> {
  const admin = getAdminClient();
  const rows: NotificationRow[] = [];
  for (const draft of drafts) {
    const uniqueRecipients = [...new Set(draft.recipients)].filter(Boolean);
    for (const recipient of uniqueRecipients) {
      rows.push({
        recipient_user_id: recipient,
        notification_type: draft.type,
        title: draft.title.slice(0, 200),
        message: draft.message.slice(0, 1000),
        severity: draft.severity || 'info',
        ticket_number: draft.ticketNumber || null,
        target_role: draft.targetRole || null,
        dedupe_key: draft.dedupeKey || null,
        created_by: draft.createdBy || null,
        is_manual: draft.isManual === true,
      });
    }
  }
  if (!rows.length) return 0;

  // Per-user preferences: mute chosen types (manual admin messages can also be muted) and Telegram opt-out.
  const recipients = [...new Set(rows.map((row) => row.recipient_user_id))];
  const [{ data: prefs }, { data: users }] = await Promise.all([
    admin.from('user_notification_prefs').select('user_id,muted_types,telegram_enabled').in('user_id', recipients).limit(1000),
    admin.from('app_users').select('user_id,telegram_chat_id').is('deleted_at', null).in('user_id', recipients).limit(1000),
  ]).catch(() => [{ data: [] }, { data: [] }] as Array<{ data: Array<Record<string, unknown>> | null }>);
  const prefsByUser = new Map((prefs || []).map((row) => [row.user_id as string, row]));
  const chatByUser = new Map((users || []).map((row) => [row.user_id as string, row.telegram_chat_id as string | null]));
  const kept = rows.filter((row) => {
    const pref = prefsByUser.get(row.recipient_user_id);
    const muted = (pref?.muted_types as string[] | undefined) || [];
    return !muted.includes(row.notification_type);
  });
  if (!kept.length) return 0;
  if (telegramConfigured()) {
    const messages = kept
      .filter((row) => chatByUser.get(row.recipient_user_id) && prefsByUser.get(row.recipient_user_id)?.telegram_enabled !== false)
      .map((row) => ({ chatId: chatByUser.get(row.recipient_user_id) as string, text: `${row.title}\n${row.message}${row.ticket_number ? `\nالتذكرة: ${row.ticket_number}` : ''}` }));
    if (messages.length) void sendTelegramMany(messages).catch(() => undefined);
  }
  rows.splice(0, rows.length, ...kept);

  let pending = rows;
  const keyed = rows.filter((row) => row.dedupe_key);
  if (keyed.length) {
    const { data: existing, error: lookupError } = await admin.from('notifications')
      .select('recipient_user_id,dedupe_key').not('dedupe_key', 'is', null).limit(20000);
    if (lookupError) throw new Error('تعذر التحقق من التنبيهات السابقة.');
    const seen = new Set((existing || []).map((row) => `${row.recipient_user_id}|${row.dedupe_key}`));
    pending = rows.filter((row) => !row.dedupe_key || !seen.has(`${row.recipient_user_id}|${row.dedupe_key}`));
  }
  if (!pending.length) return 0;
  const { error } = await admin.from('notifications').insert(pending);
  if (error) {
    // A concurrent sweep may have inserted the same dedupe key; retry one row at a time.
    let stored = 0;
    for (const row of pending) {
      const { error: singleError } = await admin.from('notifications').insert(row);
      if (!singleError) stored += 1;
      else if (singleError.code !== '23505') throw new Error('تعذر حفظ التنبيه.');
    }
    return stored;
  }
  return pending.length;
}
