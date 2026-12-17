import { Router, type Request, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { SystemRole } from '../src/domain/types';
import { CALL_SCRIPT } from '../src/data/callScript';
import { authOf, requireAuth, requireRoles } from './auth';
import {
  appConfiguration, NAWRAS_BOOTSTRAP_TOKEN, SUPABASE_PUBLISHABLE_KEY,
} from './config';
import { getAdminClient, ServiceConfigurationError } from './db';

export const apiRouter = Router();
const roles: SystemRole[] = ['system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer'];
const createUserSchema = z.object({
  fullName: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(128),
  role: z.enum(['company_manager', 'quality_manager', 'review_agent', 'viewer']),
});
const updateUserSchema = z.object({
  role: z.enum(['company_manager', 'quality_manager', 'review_agent', 'viewer']).optional(),
  isActive: z.boolean().optional(),
}).refine((value) => value.role !== undefined || value.isActive !== undefined);
const bootstrapSchema = z.object({
  fullName: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(128),
  token: z.string().min(24).max(512),
});

const setupAttempts = new Map<string, { count: number; expiresAt: number }>();

function sendError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function sameOriginRequest(req: Request): boolean {
  const origin = req.get('origin');
  if (!origin) return false;
  const originalHost = req.get('x-original-host');
  const forwardedHost = req.get('x-forwarded-host');
  const host = originalHost || forwardedHost || req.get('host');
  if (!host || host.includes(',')) return false;
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const protocol = forwardedProto === 'https' || originalHost ? 'https' : forwardedProto === 'http' ? 'http' : req.protocol;
  try {
    const candidate = new URL(origin);
    const normalizedHost = host.toLowerCase().replace(protocol === 'https' ? /:443$/ : /:80$/, '');
    return candidate.origin === `${protocol}://${normalizedHost}`;
  } catch {
    return false;
  }
}

async function addAudit(input: {
  actorUserId?: string | null;
  eventType: string;
  subjectType: 'review' | 'user' | 'system';
  subjectUserId?: string | null;
  ticketNumber?: string | null;
  changedColumns?: string[];
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, unknown>;
  outcome?: 'success' | 'failure' | 'conflict' | 'info';
}) {
  const { error } = await getAdminClient().from('audit_events').insert({
    actor_user_id: input.actorUserId || null,
    event_type: input.eventType,
    subject_type: input.subjectType,
    subject_user_id: input.subjectUserId || null,
    ticket_number: input.ticketNumber || null,
    changed_columns: input.changedColumns || [],
    old_values: input.oldValues || {},
    new_values: input.newValues || {},
    outcome: input.outcome || 'success',
  });
  if (error) throw new Error('تعذر حفظ سجل التدقيق.');
}

function publicConfig() {
  return {
    supabaseUrl: appConfiguration.supabaseUrl,
    publishableKey: SUPABASE_PUBLISHABLE_KEY || null,
    supabaseConfigured: appConfiguration.supabaseConfigured,
    bootstrapConfigured: appConfiguration.bootstrapConfigured,
    sheetsReadConfigured: false,
    sheetsWriteEnabled: false as const,
    appMode: 'preview' as const,
  };
}

apiRouter.get('/health', (_req, res) => res.status(200).json({ ok: true, service: 'nawras-api' }));
apiRouter.get('/public-config', (_req, res) => res.status(200).json(publicConfig()));

apiRouter.get('/setup/status', async (_req, res) => {
  try {
    if (!appConfiguration.bootstrapConfigured) {
      return res.json({ setupRequired: false, available: false, reason: 'server_secrets_missing' });
    }
    const admin = getAdminClient();
    const { data: firstAdmin, error } = await admin.from('app_users')
      .select('user_id').eq('role', 'system_admin').limit(1).maybeSingle();
    if (error) {
      console.error('Bootstrap status database query failed', {
        errorKeys: Object.keys(error),
        errorName: error.name,
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      return sendError(res, 503, 'database_not_ready', 'قاعدة التشغيل غير مهيأة بعد.');
    }
    return res.json({ setupRequired: !firstAdmin, available: true });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'server_secrets_missing', error.message);
    return sendError(res, 503, 'setup_unavailable', 'تعذر التحقق من حالة الإعداد.');
  }
});

apiRouter.post('/setup/bootstrap', async (req, res) => {
  if (!sameOriginRequest(req)) return sendError(res, 403, 'origin_rejected', 'طلب الإعداد غير صادر من نفس الموقع.');
  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_setup', 'تأكد من صحة الاسم والبريد وكلمة المرور ورمز الإعداد.');
  if (!appConfiguration.bootstrapConfigured || !NAWRAS_BOOTSTRAP_TOKEN) {
    return sendError(res, 503, 'bootstrap_not_configured', 'إعداد المدير الأول غير مهيأ على الخادم.');
  }

  const bucketKey = req.ip || 'unknown';
  const now = Date.now();
  const bucket = setupAttempts.get(bucketKey);
  if (bucket && bucket.expiresAt > now && bucket.count >= 5) return sendError(res, 429, 'too_many_attempts', 'تجاوزت محاولات الإعداد؛ انتظر قليلاً.');
  if (!safeCompare(parsed.data.token, NAWRAS_BOOTSTRAP_TOKEN)) {
    const current = bucket && bucket.expiresAt > now ? bucket : { count: 0, expiresAt: now + 15 * 60 * 1000 };
    setupAttempts.set(bucketKey, { count: current.count + 1, expiresAt: current.expiresAt });
    return sendError(res, 401, 'invalid_bootstrap_token', 'رمز الإعداد غير صحيح.');
  }

  try {
    const admin = getAdminClient();
    const { data: firstAdmin, error: countError } = await admin.from('app_users')
      .select('user_id').eq('role', 'system_admin').limit(1).maybeSingle();
    if (countError) return sendError(res, 503, 'database_not_ready', 'قاعدة التشغيل غير مهيأة بعد.');
    if (firstAdmin) return sendError(res, 409, 'bootstrap_already_used', 'تم إنشاء مدير النظام الأول مسبقاً.');

    const { data: claim, error: claimError } = await admin.from('app_settings')
      .update({ setting_value: true, updated_at: new Date().toISOString() })
      .eq('setting_key', 'bootstrap_used')
      .eq('setting_value', false)
      .select('setting_key')
      .maybeSingle();
    if (claimError || !claim) return sendError(res, 409, 'bootstrap_already_used', 'تم استهلاك رمز الإعداد أو لم يُجهّز قفل الإعداد.');

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: parsed.data.email.toLowerCase(),
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName },
    });
    if (createError || !created.user) {
      await admin.from('app_settings').update({ setting_value: false, updated_at: new Date().toISOString() }).eq('setting_key', 'bootstrap_used').eq('setting_value', true);
      return sendError(res, 400, 'admin_creation_failed', 'تعذر إنشاء حساب المدير. راجع البريد وكلمة المرور وإعداد Supabase.');
    }

    const { error: profileError } = await admin.from('app_users').insert({
      user_id: created.user.id,
      full_name: parsed.data.fullName,
      email: parsed.data.email.toLowerCase(),
      role: 'system_admin',
      is_active: true,
      must_change_password: false,
      created_by: null,
    });
    if (profileError) return sendError(res, 500, 'admin_profile_failed', 'تم إنشاء حساب المصادقة لكن تعذر تجهيز ملف المدير؛ أوقفنا الإعداد للمراجعة.');

    await addAudit({
      eventType: 'user_created', subjectType: 'user', subjectUserId: created.user.id,
      changedColumns: ['role', 'is_active', 'must_change_password', 'full_name'],
      newValues: { role: 'system_admin', is_active: true, must_change_password: false, full_name: parsed.data.fullName },
      outcome: 'success',
    });
    setupAttempts.delete(bucketKey);
    return res.status(201).json({ ok: true, message: 'تم إنشاء حساب مدير النظام الأول.' });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', error.message);
    return sendError(res, 503, 'setup_unavailable', 'تعذر إكمال إعداد المدير الأول. رمز التهيئة يبقى مقفلاً للمراجعة.');
  }
});

apiRouter.use(requireAuth);

apiRouter.get('/me', (req, res) => {
  const profile = authOf(req).profile;
  return res.json({ profile });
});

apiRouter.post('/me/password-changed', async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: profile, error: profileError } = await admin.from('app_users')
      .select('created_at,must_change_password').eq('user_id', auth.userId).maybeSingle();
    if (profileError || !profile) return sendError(res, 503, 'profile_update_failed', 'تعذر التحقق من حالة كلمة المرور.');
    if (!profile.must_change_password) return res.json({ ok: true });
    const { data: authRecord, error: authError } = await admin.auth.admin.getUserById(auth.userId);
    const changedAfterProvisioning = Boolean(authRecord.user?.updated_at && profile.created_at && new Date(authRecord.user.updated_at).getTime() > new Date(profile.created_at).getTime());
    if (authError || !changedAfterProvisioning) return sendError(res, 409, 'password_change_not_confirmed', 'غيّر كلمة المرور عبر شاشة الأمان أولاً.');
    const { error } = await admin.from('app_users').update({ must_change_password: false, updated_at: new Date().toISOString() }).eq('user_id', auth.userId);
    if (error) return sendError(res, 503, 'profile_update_failed', 'تعذر تحديث حالة كلمة المرور.');
    await addAudit({ actorUserId: auth.userId, eventType: 'password_change_completed', subjectType: 'user', subjectUserId: auth.userId, changedColumns: ['must_change_password'], oldValues: { must_change_password: true }, newValues: { must_change_password: false } });
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, 'profile_update_failed', 'تعذر تحديث حالة كلمة المرور.');
  }
});

apiRouter.get('/dashboard', requireRoles(...roles), (_req, res) => sendError(res, 503, 'sheets_not_configured', 'لم يتم توصيل Google Sheets بالخادم بعد؛ لا توجد أرقام تجريبية.'));
apiRouter.get('/reviews', requireRoles(...roles), (_req, res) => sendError(res, 503, 'sheets_not_configured', 'لم يتم توصيل Google Sheets بالخادم بعد.'));
apiRouter.get('/reviews/:ticketNumber', requireRoles(...roles), (_req, res) => sendError(res, 503, 'sheets_not_configured', 'التقييمات لا تُعرض حتى يتوفر مصدر قراءة دائم وآمن.'));
apiRouter.post('/reviews/:ticketNumber/updates', requireRoles('system_admin', 'review_agent', 'quality_manager'), (_req, res) => sendError(res, 503, 'sheets_write_disabled', 'الكتابة إلى الشيت متوقفة حتى موافقتك الصريحة وربط المصدر.'));
apiRouter.post('/reviews/:ticketNumber/calls', requireRoles('system_admin', 'review_agent', 'quality_manager'), (_req, res) => sendError(res, 503, 'sheets_not_configured', 'يلزم تهيئة قاعدة التشغيل ومصدر القراءة قبل تسجيل اتصال على تقييم.'));
apiRouter.get('/reports', requireRoles(...roles), (_req, res) => sendError(res, 503, 'sheets_not_configured', 'التقارير تظهر بعد توصيل مصدر التقييمات.'));
apiRouter.get('/call-script', requireRoles(...roles), (_req, res) => res.json(CALL_SCRIPT));

apiRouter.get('/sync/status', requireRoles('system_admin', 'company_manager', 'quality_manager'), async (_req, res) => {
  try {
    const { data } = await getAdminClient().from('sync_state').select('status,last_attempt_at,last_success_at,rows_seen,rows_accepted,rows_rejected,error_code').eq('state_key', 'sheets').maybeSingle();
    return res.json({ sync: data || { status: 'not_configured', last_attempt_at: null, last_success_at: null, rows_seen: 0, rows_accepted: 0, rows_rejected: 0, error_code: null }, writeEnabled: false });
  } catch {
    return res.json({ sync: { status: 'not_configured', last_attempt_at: null, last_success_at: null, rows_seen: 0, rows_accepted: 0, rows_rejected: 0, error_code: null }, writeEnabled: false });
  }
});

apiRouter.post('/sync', requireRoles('system_admin'), (_req, res) => sendError(res, 503, 'sheets_not_configured', 'لم يتم إعداد تفويض Google الدائم بعد؛ لم تُشغّل مزامنة.'));

apiRouter.get('/alerts', async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    let query = admin.from('notifications').select('notification_id,notification_type,ticket_number,target_role,recipient_user_id,created_at,read_at').order('created_at', { ascending: false }).limit(100);
    query = query.or(`target_role.eq.${auth.profile.role},recipient_user_id.eq.${auth.userId}`);
    const { data, error } = await query;
    if (error) return sendError(res, 503, 'alerts_unavailable', 'تعذر تحميل التنبيهات.');
    return res.json({ items: data || [] });
  } catch {
    return sendError(res, 503, 'alerts_unavailable', 'قاعدة التنبيهات غير متاحة.');
  }
});

apiRouter.patch('/alerts/:id/read', async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: item, error: readError } = await admin.from('notifications')
      .select('notification_id,target_role,recipient_user_id')
      .eq('notification_id', req.params.id)
      .maybeSingle();
    if (readError || !item) return sendError(res, 404, 'alert_not_found', 'التنبيه غير موجود.');
    if (item.recipient_user_id !== auth.userId && item.target_role !== auth.profile.role) return sendError(res, 403, 'forbidden', 'ليس لديك صلاحية لهذا التنبيه.');
    const { error } = await admin.from('notifications').update({ read_at: new Date().toISOString() }).eq('notification_id', req.params.id);
    if (error) return sendError(res, 503, 'alert_update_failed', 'تعذر تحديث التنبيه.');
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, 'alert_update_failed', 'تعذر تحديث التنبيه.');
  }
});

apiRouter.get('/calls', requireRoles('system_admin', 'company_manager', 'quality_manager', 'review_agent'), async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    let query = getAdminClient().from('call_attempts').select('call_attempt_id,ticket_number,attempt_number,outcome,notes,callback_at,attempted_at,performed_by').order('attempted_at', { ascending: false }).limit(limit);
    if (ticket) query = query.eq('ticket_number', ticket);
    const { data, error } = await query;
    if (error) return sendError(res, 503, 'calls_unavailable', 'تعذر تحميل سجل الاتصالات.');
    const actorIds = [...new Set((data || []).map((row) => row.performed_by))];
    const names = new Map<string, string>();
    if (actorIds.length) {
      const { data: users } = await getAdminClient().from('app_users').select('user_id,full_name').in('user_id', actorIds);
      for (const user of users || []) names.set(user.user_id, user.full_name);
    }
    return res.json({ items: (data || []).map((row) => ({ ...row, performed_by_name: names.get(row.performed_by) || 'مستخدم' })) });
  } catch {
    return sendError(res, 503, 'calls_unavailable', 'قاعدة الاتصالات غير متاحة.');
  }
});

apiRouter.get('/audit', requireRoles('system_admin'), async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const { data, error } = await getAdminClient().from('audit_events')
      .select('audit_event_id,actor_user_id,event_type,subject_type,subject_user_id,ticket_number,changed_columns,old_values,new_values,outcome,created_at')
      .order('created_at', { ascending: false }).limit(limit);
    if (error) return sendError(res, 503, 'audit_unavailable', 'تعذر تحميل سجل التدقيق.');
    const actorIds = [...new Set((data || []).flatMap((row) => [row.actor_user_id, row.subject_user_id]).filter((id): id is string => Boolean(id)))];
    const names = new Map<string, string>();
    if (actorIds.length) {
      const { data: users } = await getAdminClient().from('app_users').select('user_id,full_name').in('user_id', actorIds);
      for (const user of users || []) names.set(user.user_id, user.full_name);
    }
    return res.json({ items: (data || []).map((row) => ({ ...row, actor_name: row.actor_user_id ? names.get(row.actor_user_id) || 'مستخدم' : 'إعداد أولي' })) });
  } catch {
    return sendError(res, 503, 'audit_unavailable', 'قاعدة التدقيق غير متاحة.');
  }
});

apiRouter.get('/users', requireRoles('system_admin'), async (_req, res) => {
  try {
    const { data, error } = await getAdminClient().from('app_users')
      .select('user_id,full_name,email,role,is_active,must_change_password,created_at,updated_at')
      .order('created_at', { ascending: false }).limit(100);
    if (error) return sendError(res, 503, 'users_unavailable', 'تعذر تحميل الحسابات.');
    return res.json({ items: (data || []).map((row) => ({
      userId: row.user_id, fullName: row.full_name, email: row.email, role: row.role,
      isActive: row.is_active, mustChangePassword: row.must_change_password,
      createdAt: row.created_at, updatedAt: row.updated_at,
    })) });
  } catch {
    return sendError(res, 503, 'users_unavailable', 'قاعدة الحسابات غير متاحة.');
  }
});

apiRouter.post('/users', requireRoles('system_admin'), async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_user', 'أدخل اسماً وبريداً وكلمة مرور من 12 حرفاً على الأقل ودوراً صالحاً.');
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    const email = parsed.data.email.toLowerCase();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName },
    });
    if (createError || !created.user) return sendError(res, 400, 'user_creation_failed', 'تعذر إنشاء الحساب؛ تحقق من البريد أو من وجود حساب سابق.');

    const { error: profileError } = await admin.from('app_users').insert({
      user_id: created.user.id,
      full_name: parsed.data.fullName,
      email,
      role: parsed.data.role,
      is_active: true,
      must_change_password: true,
      created_by: auth.userId,
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return sendError(res, 500, 'profile_creation_failed', 'تعذر حفظ دور الحساب؛ لم يكتمل الإنشاء.');
    }
    await addAudit({
      actorUserId: auth.userId, eventType: 'user_created', subjectType: 'user', subjectUserId: created.user.id,
      changedColumns: ['role', 'is_active', 'must_change_password', 'full_name'],
      newValues: { role: parsed.data.role, is_active: true, must_change_password: true, full_name: parsed.data.fullName },
    });
    return res.status(201).json({ ok: true, userId: created.user.id, message: 'تم إنشاء الحساب. سيُطلب من المستخدم تغيير كلمة المرور عند أول دخول.' });
  } catch {
    return sendError(res, 503, 'user_creation_failed', 'تعذر إنشاء الحساب حالياً.');
  }
});

apiRouter.patch('/users/:id', requireRoles('system_admin'), async (req, res) => {
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_user_update', 'التغيير المطلوب غير صالح.');
  const actor = authOf(req);
  if (actor.userId === req.params.id) return sendError(res, 409, 'self_change_blocked', 'لا يمكنك تغيير دورك أو تعطيل حسابك من هذه الشاشة.');
  try {
    const admin = getAdminClient();
    const { data: previous, error: readError } = await admin.from('app_users')
      .select('user_id,full_name,role,is_active,must_change_password')
      .eq('user_id', req.params.id).maybeSingle();
    if (readError || !previous) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if (previous.role === 'system_admin') return sendError(res, 403, 'admin_role_protected', 'لا يمكن تغيير حساب مدير النظام الأول من هذه الشاشة.');
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.role !== undefined) patch.role = parsed.data.role;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    const { error } = await admin.from('app_users').update(patch).eq('user_id', req.params.id);
    if (error) return sendError(res, 503, 'user_update_failed', 'تعذر حفظ التغيير.');
    const changedColumns: string[] = [];
    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};
    if (parsed.data.role !== undefined && parsed.data.role !== previous.role) {
      changedColumns.push('role'); oldValues.role = previous.role; newValues.role = parsed.data.role;
    }
    if (parsed.data.isActive !== undefined && parsed.data.isActive !== previous.is_active) {
      changedColumns.push('is_active'); oldValues.is_active = previous.is_active; newValues.is_active = parsed.data.isActive;
    }
    if (changedColumns.length) await addAudit({
      actorUserId: actor.userId,
      eventType: parsed.data.isActive === false ? 'user_disabled' : parsed.data.role ? 'user_role_changed' : 'other',
      subjectType: 'user', subjectUserId: req.params.id, changedColumns, oldValues, newValues,
    });
    return res.json({ ok: true, message: 'تم تحديث الحساب.' });
  } catch {
    return sendError(res, 503, 'user_update_failed', 'تعذر تحديث الحساب حالياً.');
  }
});

apiRouter.get('/settings', requireRoles('system_admin'), async (_req, res) => {
  try {
    const { data, error } = await getAdminClient().from('app_settings')
      .select('setting_key,setting_value,updated_at')
      .in('setting_key', ['sheets_write_enabled', 'bootstrap_used']);
    if (error) return sendError(res, 503, 'settings_unavailable', 'تعذر تحميل إعدادات التشغيل.');
    return res.json({
      sheetsReadConfigured: false,
      sheetsWriteEnabled: false,
      bootstrapUsed: Boolean(data?.find((row) => row.setting_key === 'bootstrap_used')?.setting_value),
      settings: data || [],
      note: 'اتصال Google المتاح لجلسة البناء لا ينتقل تلقائياً إلى الخادم المنشور.',
    });
  } catch {
    return res.json({ sheetsReadConfigured: false, sheetsWriteEnabled: false, bootstrapUsed: false, settings: [], note: 'مفاتيح الخادم غير مهيأة بعد.' });
  }
});

apiRouter.use((req, res) => sendError(res, 404, 'not_found', 'المسار المطلوب غير موجود.'));
