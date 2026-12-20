import type { SystemRole } from './types.ts';

export type PermissionKind = 'page' | 'action' | 'widget';

export interface PermissionDef {
  key: string;
  kind: PermissionKind;
  /** Grouping section shown in the admin screen. */
  section: string;
  label: string;
  description?: string;
  /** Route for page permissions (used for navigation). */
  path?: string;
  /** Roles that hold this permission by default. */
  defaultRoles: readonly SystemRole[];
  /** Core pages that can never be switched off globally, so the admin can't lock themselves out. */
  locked?: boolean;
}

const ALL: SystemRole[] = ['system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer'];
const STAFF: SystemRole[] = ['system_admin', 'company_manager', 'quality_manager', 'review_agent'];
const WRITERS: SystemRole[] = ['system_admin', 'quality_manager', 'review_agent'];
const MANAGERS: SystemRole[] = ['system_admin', 'company_manager', 'quality_manager'];
const ADMIN: SystemRole[] = ['system_admin'];

const PAGES = 'الصفحات';
const ACTIONS = 'الإجراءات';
const WIDGETS = 'العناصر والمكونات';

export const PERMISSIONS: readonly PermissionDef[] = [
  { key: 'page_dashboard', kind: 'page', section: PAGES, label: 'لوحة التحكم', path: '/', defaultRoles: ALL, locked: true },
  { key: 'page_reviews', kind: 'page', section: PAGES, label: 'التقييمات', path: '/reviews', defaultRoles: ALL, locked: true },
  { key: 'page_review_detail', kind: 'page', section: PAGES, label: 'تفاصيل التذكرة', path: '/reviews/:id', defaultRoles: ALL },
  { key: 'page_alerts', kind: 'page', section: PAGES, label: 'الإشعارات', path: '/alerts', defaultRoles: ALL },
  { key: 'page_reports', kind: 'page', section: PAGES, label: 'التقارير', path: '/reports', defaultRoles: ALL },
  { key: 'page_calls', kind: 'page', section: PAGES, label: 'الاتصالات', path: '/calls', defaultRoles: STAFF },
  { key: 'page_performance', kind: 'page', section: PAGES, label: 'أداء الفريق', path: '/performance', defaultRoles: STAFF },
  { key: 'page_preferences', kind: 'page', section: PAGES, label: 'تفضيلات الإشعارات', path: '/preferences', defaultRoles: ALL },
  { key: 'page_help', kind: 'page', section: PAGES, label: 'دليل الاستخدام', path: '/help', defaultRoles: ALL, locked: true },
  { key: 'page_backups', kind: 'page', section: PAGES, label: 'النسخ الاحتياطي', path: '/backups', defaultRoles: MANAGERS },
  { key: 'page_audit', kind: 'page', section: PAGES, label: 'سجل التدقيق', path: '/audit', defaultRoles: ADMIN },
  { key: 'page_users', kind: 'page', section: PAGES, label: 'إدارة الحسابات', path: '/users', defaultRoles: ADMIN, locked: true },
  { key: 'page_settings', kind: 'page', section: PAGES, label: 'الإعدادات', path: '/settings', defaultRoles: ADMIN, locked: true },
  { key: 'page_access', kind: 'page', section: PAGES, label: 'المجموعات والصلاحيات', path: '/access', defaultRoles: ADMIN, locked: true },

  { key: 'act_update_review', kind: 'action', section: ACTIONS, label: 'تعديل حقول المتابعة والخلايا', defaultRoles: WRITERS },
  { key: 'act_log_calls', kind: 'action', section: ACTIONS, label: 'تسجيل محاولات الاتصال', defaultRoles: WRITERS },
  { key: 'act_assign', kind: 'action', section: ACTIONS, label: 'إسناد التذاكر للفريق', defaultRoles: STAFF },
  { key: 'act_notes_add', kind: 'action', section: ACTIONS, label: 'إضافة ملاحظات داخلية', defaultRoles: ALL },
  { key: 'act_notes_delete', kind: 'action', section: ACTIONS, label: 'حذف ملاحظات الآخرين', defaultRoles: MANAGERS },
  { key: 'act_priority', kind: 'action', section: ACTIONS, label: 'تغيير الأولوية', defaultRoles: ALL },
  { key: 'act_alerts_send', kind: 'action', section: ACTIONS, label: 'إرسال إشعار يدوي للفريق', defaultRoles: MANAGERS },
  { key: 'act_alerts_delete', kind: 'action', section: ACTIONS, label: 'حذف الإشعارات المقروءة', defaultRoles: ALL },
  { key: 'act_view_quality', kind: 'action', section: ACTIONS, label: 'تقرير جودة المتاجر', defaultRoles: STAFF },
  { key: 'act_directory', kind: 'action', section: ACTIONS, label: 'قائمة الفريق (الدليل)', defaultRoles: MANAGERS },
  { key: 'act_export', kind: 'action', section: ACTIONS, label: 'تصدير Excel', defaultRoles: ALL },
  { key: 'act_sync', kind: 'action', section: ACTIONS, label: 'مزامنة وقراءة الشيت', defaultRoles: ADMIN },
  { key: 'act_manage_users', kind: 'action', section: ACTIONS, label: 'إدارة الحسابات والأعمدة', defaultRoles: ADMIN },
  { key: 'act_manage_permissions', kind: 'action', section: ACTIONS, label: 'إدارة المجموعات وتشغيل المكونات', defaultRoles: ADMIN },

  { key: 'widget_quick_call', kind: 'widget', section: WIDGETS, label: 'زر الاتصال السريع', defaultRoles: ALL },
  { key: 'widget_whatsapp', kind: 'widget', section: WIDGETS, label: 'زر واتساب', defaultRoles: ALL },
  { key: 'widget_notes', kind: 'widget', section: WIDGETS, label: 'الملاحظات الداخلية', defaultRoles: ALL },
  { key: 'widget_activity_log', kind: 'widget', section: WIDGETS, label: 'سجل نشاط التذكرة', defaultRoles: ALL },
  { key: 'widget_quality_report', kind: 'widget', section: WIDGETS, label: 'لوحة تقرير الجودة', defaultRoles: STAFF },
  { key: 'widget_live_refresh', kind: 'widget', section: WIDGETS, label: 'التحديث الحي التلقائي', defaultRoles: ALL },
  { key: 'widget_language_switch', kind: 'widget', section: WIDGETS, label: 'زر تبديل اللغة', defaultRoles: ALL },
  { key: 'widget_call_script', kind: 'widget', section: WIDGETS, label: 'نص المكالمة', defaultRoles: ALL },
];

export const PERMISSION_KEYS = new Set(PERMISSIONS.map((item) => item.key));
export const PERMISSION_BY_KEY = new Map(PERMISSIONS.map((item) => [item.key, item]));

export function defaultPermissionsFor(role: SystemRole): string[] {
  return PERMISSIONS.filter((item) => item.defaultRoles.includes(role)).map((item) => item.key);
}

export interface AccessInput {
  role: SystemRole;
  groupPermissions: Iterable<string>;
  overrides: Iterable<{ permission: string; granted: boolean }>;
  disabledFeatures: Iterable<string>;
}

/** Effective permission set. System admins always hold every permission so they can never lock themselves out. */
export function computePermissions(input: AccessInput): Set<string> {
  const result = new Set<string>();
  if (input.role === 'system_admin') {
    for (const item of PERMISSIONS) result.add(item.key);
    return result;
  }
  for (const key of defaultPermissionsFor(input.role)) result.add(key);
  for (const key of input.groupPermissions) if (PERMISSION_KEYS.has(key)) result.add(key);
  for (const override of input.overrides) {
    if (!PERMISSION_KEYS.has(override.permission)) continue;
    if (override.granted) result.add(override.permission); else result.delete(override.permission);
  }
  for (const key of input.disabledFeatures) result.delete(key);
  return result;
}

/** First route a user may open, used to redirect away from a disabled page. */
export function firstAllowedPath(permissions: ReadonlySet<string>): string {
  for (const key of ['page_dashboard', 'page_reviews', 'page_alerts', 'page_preferences']) {
    if (permissions.has(key)) return PERMISSION_BY_KEY.get(key)?.path || '/';
  }
  const fallback = PERMISSIONS.find((item) => item.kind === 'page' && permissions.has(item.key));
  return fallback?.path?.replace('/:id', '') || '/preferences';
}
