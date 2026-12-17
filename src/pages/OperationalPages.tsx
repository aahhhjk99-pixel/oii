import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle, Bell, Check, Clock3, FileClock, FileText, LockKeyhole,
  Phone, Plus, RefreshCw, ShieldCheck, UserRound, Users,
} from 'lucide-react';
import { EmptyState, FormField, LoadingState, Notice, PageHeading, Panel, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatArabicDate, formatNumber } from '../lib/api';
import type { AlertItem, AuditEvent, CallAttempt, UserProfile } from '../types';
import type { SystemRole } from '../domain/types';

const roleLabels: Record<SystemRole, string> = {
  system_admin: 'مدير النظام',
  company_manager: 'مدير الشركة',
  quality_manager: 'مدير الجودة',
  review_agent: 'موظف التقييمات',
  viewer: 'مشاهد فقط',
};
const assignableRoles: SystemRole[] = ['company_manager', 'quality_manager', 'review_agent', 'viewer'];

function useRefreshable<T>(path: string, accessToken?: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    void apiFetch<T>(path, accessToken)
      .then((result) => { if (active) { setData(result); setError(null); } })
      .catch((reason) => { if (active) { setData(null); setError(reason instanceof ApiError ? reason : new ApiError('تعذر تحميل البيانات.', 0)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path, accessToken, revision]);
  return { data, error, loading, refresh };
}

function ServiceUnavailable({ error, subject }: { error: ApiError | null; subject: string }) {
  const notReady = !error || error.status === 503 || error.status === 0;
  return (
    <div className="panel operational-empty-panel">
      <EmptyState icon={<LockKeyhole size={24} />} title={notReady ? `${subject} غير متاح حالياً` : 'تعذر الوصول'} description={notReady ? 'لم يتم توصيل قاعدة التشغيل أو مصدر Google الدائم بعد. لن نعرض سجلات أو أرقاماً وهمية.' : error.message} />
    </div>
  );
}

export function AlertsPage() {
  const { session } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{ items: AlertItem[] }>('/api/alerts', session?.access_token);
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');

  async function markRead(id: string) {
    setBusyId(id); setMessage('');
    try {
      await apiFetch(`/api/alerts/${encodeURIComponent(id)}/read`, session?.access_token, { method: 'PATCH' });
      setMessage('تم تحديث حالة التنبيه.'); refresh();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'تعذر تحديث التنبيه.');
    } finally { setBusyId(''); }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow="مركز التنبيه" title="التنبيهات" description="تنبيهات حسب دورك، مثل تكرار تقييم المتجر أو متابعة حالة حساسة." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> تحديث</button>} />
      {message && <Notice title="حالة العملية" tone="info">{message}</Notice>}
      {loading ? <Panel><LoadingState label="جاري تحميل التنبيهات" /></Panel> : error ? <ServiceUnavailable error={error} subject="التنبيهات" /> : data?.items.length ? (
        <div className="operational-list">
          {data.items.map((item) => (
            <article className={`operational-card alert-card ${item.read_at ? 'is-read' : ''}`} key={item.notification_id}>
              <span className="operational-icon"><Bell size={19} /></span>
              <div className="operational-card-content">
                <div className="operational-card-title"><strong>{alertLabel(item.notification_type)}</strong><StatusBadge value={item.read_at ? 'مقروء' : 'جديد'} /></div>
                <p>{item.ticket_number ? `رقم التذكرة ${item.ticket_number}` : 'تنبيه تشغيل عام'}</p>
                <small>{formatArabicDate(item.created_at, true)}{item.target_role ? ` · موجّه إلى ${roleLabels[item.target_role]}` : ''}</small>
              </div>
              {!item.read_at && <button className="button button-small button-outline" onClick={() => void markRead(item.notification_id)} disabled={busyId === item.notification_id}>{busyId === item.notification_id ? '...' : <><Check size={14} /> تم الاطلاع</>}</button>}
            </article>
          ))}
        </div>
      ) : <div className="panel"><EmptyState icon={<Bell size={24} />} title="ما فيش تنبيهات حالياً" description="ستظهر هنا تنبيهات التكرار والمهلة والتصعيد عند توصيل بيانات التشغيل." /></div>}
    </div>
  );
}

export function CallsPage() {
  const { session } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{ items: CallAttempt[] }>('/api/calls?limit=100', session?.access_token);
  return (
    <div className="page-stack">
      <PageHeading eyebrow="توثيق المتابعة" title="سجل الاتصالات" description="كل محاولة محفوظة كتسجيل مستقل باسم الموظف ووقتها ونتيجتها." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> تحديث</button>} />
      <Notice title="قواعد الاتصال" tone="info"><span>ثلاث محاولات في أوقات مختلفة. عند عدم الرد، حدّد موعداً مناسباً للمحاولة التالية، ولا تعد التاجر بتعويض.</span></Notice>
      {loading ? <Panel><LoadingState label="جاري تحميل سجل الاتصالات" /></Panel> : error ? <ServiceUnavailable error={error} subject="سجل الاتصالات" /> : data?.items.length ? (
        <div className="table-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>التذكرة</th><th>المحاولة</th><th>النتيجة</th><th>الموظف</th><th>التاريخ</th><th>إعادة الاتصال</th><th>الملاحظة</th></tr></thead><tbody>
          {data.items.map((item) => <tr key={item.call_attempt_id}><td className="mono-value">{item.ticket_number}</td><td>{formatNumber(item.attempt_number)}</td><td><StatusBadge value={callLabel(item.outcome)} /></td><td>{item.performed_by_name || 'موظف'}</td><td>{formatArabicDate(item.attempted_at, true)}</td><td>{formatArabicDate(item.callback_at, true)}</td><td className="table-notes">{item.notes || '—'}</td></tr>)}
        </tbody></table></div></div>
      ) : <div className="panel"><EmptyState icon={<Phone size={24} />} title="ما فيش اتصالات مسجلة" description="ستظهر المحاولات هنا بعد إعداد قاعدة التشغيل؛ لن تُنشأ سجلات اختبار." /></div>}
    </div>
  );
}

export function ReportsPage() {
  const { session } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{
    sourceReadAt: string;
    rowsSeen: number;
    rowsAccepted: number;
    rowsRejected: number;
    duplicateTickets: string[];
    missingTicketCount: number;
    statusBreakdown: Array<{ label: string; count: number }>;
    reasonBreakdown: Array<{ label: string; count: number }>;
    repeatedStores: Array<{ store: string; count: number }>;
  }>('/api/reports', session?.access_token);
  return (
    <div className="page-stack">
      <PageHeading eyebrow="تحليل الأداء" title="التقارير" description="تقارير مبنية على كامل نتائج الشيت، وليست على صيغ اللوحة المختصرة داخله." />
      <Panel title="قراءة المصدر" subtitle="قراءة مباشرة دون تغيير الملف أو قاعدة التشغيل.">
        <div className="report-controls"><span className="form-microcopy">آخر قراءة: {data?.sourceReadAt ? formatArabicDate(data.sourceReadAt, true) : '—'}</span><button className="button button-primary" disabled={loading} onClick={refresh}><FileText size={16} /> تحديث القراءة</button></div>
      </Panel>
      {loading ? <Panel><LoadingState label="جاري التحقق من المصدر" /></Panel> : error ? <ServiceUnavailable error={error} subject="التقارير" /> : !data ? <Notice title="لا توجد بيانات متاحة" tone="info">لم يكتمل اتصال القراءة بعد.</Notice> : null}
      {data && (
        <>
          <div className="report-indicator-grid">
            <div><FileText size={19} /><strong>الصفوف المقروءة</strong><span>{formatNumber(data.rowsSeen)}</span></div>
            <div><Check size={19} /><strong>المقبولة للعرض</strong><span>{formatNumber(data.rowsAccepted)}</span></div>
            <div><AlertTriangle size={19} /><strong>المستبعدة للمراجعة</strong><span>{formatNumber(data.rowsRejected)}</span></div>
            <div><LockKeyhole size={19} /><strong>التذاكر المكررة</strong><span>{formatNumber(data.duplicateTickets.length)} · بلا تحديث</span></div>
          </div>
          <div className="dashboard-columns">
            <Panel title="الحالات" subtitle="من السجلات المقبولة فقط">
              {data.statusBreakdown.length ? <div className="report-breakdown">{data.statusBreakdown.map((item) => <div key={item.label}><span>{item.label}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <EmptyState icon={<FileText size={22} />} title="لا توجد حالات" description="تظهر النتائج بعد قراءة المصدر." />}
            </Panel>
            <Panel title="أسباب عدم الرضا" subtitle="أعلى الأسباب المسجلة في الشيت">
              {data.reasonBreakdown.length ? <div className="report-breakdown">{data.reasonBreakdown.map((item) => <div key={item.label}><span>{item.label}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <EmptyState icon={<FileText size={22} />} title="لا توجد أسباب مسجلة" description="لا نستبدل القيم الفارغة بقيم تقديرية." />}
            </Panel>
          </div>
          {data.missingTicketCount > 0 && <Notice title="صفوف تحتاج مراجعة" tone="warning">هناك {formatNumber(data.missingTicketCount)} صفوف غير فارغة من دون رقم تذكرة؛ لم تُدرج في التقارير التشغيلية.</Notice>}
        </>
      )}
      {data && <Panel title="المتاجر المتكررة خلال 30 يوماً" subtitle="يعتمد على العمود I عندما يكون متاحاً، وإلا على تواريخ المصدر.">
        {data.repeatedStores.length ? <div className="report-breakdown">{data.repeatedStores.map((item) => <div key={item.store}><span>{item.store}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <EmptyState icon={<AlertTriangle size={22} />} title="لا يوجد تكرار مسجل" description="لا نضيف قيماً تقديرية عند غياب بيانات المصدر." />}
      </Panel>}
      <Panel title="حدود التقرير" className="report-preview">
        <div className="report-indicator-grid"><div><Clock3 size={19} /><strong>مهلة 24 ساعة</strong><span>وقت الوصول التاريخي غير متاح لكل السجلات القديمة.</span></div><div><Phone size={19} /><strong>محاولات الاتصال</strong><span>تحتاج إلى تهيئة قاعدة التشغيل قبل إظهار سجلها.</span></div><div><AlertTriangle size={19} /><strong>التكرار والتصعيد</strong><span>أرقام التذاكر المكررة مستبعدة للمراجعة.</span></div><div><ShieldCheck size={19} /><strong>لا كتابة</strong><span>هذا التقرير قراءة فقط، ولا يغيّر الشيت.</span></div></div>
      </Panel>
    </div>
  );
}

export function AuditPage() {
  const { session } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{ items: AuditEvent[]; columnPermissionAuditAvailable?: boolean }>('/api/audit?limit=100', session?.access_token);
  return (
    <div className="page-stack">
      <PageHeading eyebrow="تتبع العمليات" title="سجل التدقيق" description="سجل قراءة فقط؛ لا يوجد في النظام مسار لتعديل أحداث التدقيق أو حذفها." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> تحديث</button>} />
      {data?.columnPermissionAuditAvailable === false && <Notice title="سجل منح الأعمدة غير متاح" tone="warning">لم يُفعّل بعد مخطط سجل الصلاحيات في قاعدة التشغيل؛ لن نعرض هذه الأحداث على أنها موجودة.</Notice>}
      {loading ? <Panel><LoadingState label="جاري تحميل سجل التدقيق" /></Panel> : error ? <ServiceUnavailable error={error} subject="سجل التدقيق" /> : data?.items.length ? (
        <div className="table-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>الوقت</th><th>المستخدم</th><th>العملية</th><th>الموضوع</th><th>الحقول المتغيرة</th><th>النتيجة</th></tr></thead><tbody>
          {data.items.map((event) => <tr key={event.audit_event_id}><td>{formatArabicDate(event.created_at, true)}</td><td>{event.actor_name || 'النظام'}</td><td>{auditLabel(event.event_type)}</td><td>{event.ticket_number ? `تذكرة ${event.ticket_number}` : event.subject_type === 'user' ? `حساب ${event.subject_user_id?.slice(0, 8) || ''}` : 'تشغيل'}</td><td>{event.changed_columns.length ? event.changed_columns.join('، ') : '—'}</td><td><StatusBadge value={event.outcome === 'success' ? 'نجاح' : event.outcome === 'failure' ? 'فشل' : event.outcome === 'conflict' ? 'تعارض' : 'معلومة'} /></td></tr>)}
        </tbody></table></div></div>
      ) : <div className="panel"><EmptyState icon={<FileClock size={24} />} title="ما فيش أحداث بعد" description="كل تغيير تشغيلي سينضاف هنا مع المنفّذ والوقت والنتيجة." /></div>}
    </div>
  );
}

export function UsersPage() {
  const { session, profile } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{ items: UserProfile[] }>('/api/users', session?.access_token);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<SystemRole>('review_agent');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [selectedPermissionUserId, setSelectedPermissionUserId] = useState('');
  const [permissionData, setPermissionData] = useState<{ implicit: boolean; columns: Array<{ column: string; label: string; granted: boolean }> } | null>(null);
  const [permissionLoading, setPermissionLoading] = useState(false);
  const [permissionError, setPermissionError] = useState('');
  const [permissionRevision, setPermissionRevision] = useState(0);
  const [permissionBusyColumn, setPermissionBusyColumn] = useState('');

  useEffect(() => {
    if (!selectedPermissionUserId) {
      setPermissionData(null);
      setPermissionError('');
      return;
    }
    let active = true;
    setPermissionLoading(true);
    setPermissionError('');
    void apiFetch<{ implicit: boolean; columns: Array<{ column: string; label: string; granted: boolean }> }>(
      `/api/users/${encodeURIComponent(selectedPermissionUserId)}/column-permissions`, session?.access_token,
    ).then((result) => { if (active) setPermissionData(result); })
      .catch((reason) => { if (active) { setPermissionData(null); setPermissionError(reason instanceof Error ? reason.message : 'تعذر تحميل منح الأعمدة.'); } })
      .finally(() => { if (active) setPermissionLoading(false); });
    return () => { active = false; };
  }, [selectedPermissionUserId, session?.access_token, permissionRevision]);

  async function createUser(event: FormEvent) {
    event.preventDefault(); setBusy(true); setFormError(''); setNotice('');
    try {
      const result = await apiFetch<{ message: string }>('/api/users', session?.access_token, {
        method: 'POST', body: JSON.stringify({ fullName: fullName.trim(), email: email.trim(), password, role }),
      });
      setNotice(result.message); setFullName(''); setEmail(''); setPassword(''); setRole('review_agent'); refresh();
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'تعذر إنشاء الحساب.'); }
    finally { setBusy(false); }
  }

  async function toggleActive(user: UserProfile) {
    setPendingId(user.userId); setNotice(''); setFormError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/users/${encodeURIComponent(user.userId)}`, session?.access_token, {
        method: 'PATCH', body: JSON.stringify({ isActive: !user.isActive }),
      });
      setNotice(result.message); refresh();
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'تعذر تحديث الحساب.'); }
    finally { setPendingId(''); }
  }

  async function toggleColumnGrant(column: string, granted: boolean) {
    if (!selectedPermissionUserId || permissionBusyColumn) return;
    setPermissionBusyColumn(column); setPermissionError(''); setNotice('');
    try {
      const result = await apiFetch<{ message: string }>(
        `/api/users/${encodeURIComponent(selectedPermissionUserId)}/column-permissions`, session?.access_token,
        { method: 'PUT', body: JSON.stringify({ column, granted }) },
      );
      setNotice(result.message);
      setPermissionRevision((value) => value + 1);
    } catch (reason) {
      setPermissionError(reason instanceof Error ? reason.message : 'تعذر حفظ منحة العمود.');
    } finally { setPermissionBusyColumn(''); }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow="إدارة الوصول" title="الحسابات والصلاحيات" description="أنشئ حسابات بأدوار محددة، وعطّل الحساب عند الحاجة بدلاً من حذفه." action={<span className="role-count"><Users size={16} /> {data ? formatNumber(data.items.length) : '—'} حساب</span>} />
      <Notice title="حماية الحسابات" tone="info"><span>لا يوجد تسجيل عام. كلمة المرور لا تُحفظ في سجل التدقيق، والمستخدم يغيّر كلمة المرور عند أول دخول.</span></Notice>
      {formError && <Notice title="تعذر إكمال العملية" tone="danger">{formError}</Notice>}
      {notice && <Notice title="تم" tone="success">{notice}</Notice>}
      <div className="users-layout">
        <Panel title="إنشاء حساب" subtitle="الدور يطبق على الخادم ولا يُقبل من الواجهة وحدها.">
          <form className="form-grid user-create-form" onSubmit={createUser}>
            <FormField label="الاسم الكامل" required><input value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={160} autoComplete="name" /></FormField>
            <FormField label="البريد الإلكتروني" required><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="email" /></FormField>
            <FormField label="كلمة مرور مؤقتة" required hint="12 حرفاً على الأقل؛ لن تظهر بعد الإرسال."><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12} maxLength={128} autoComplete="new-password" /></FormField>
            <FormField label="الدور" required><select value={role} onChange={(e) => setRole(e.target.value as SystemRole)}>{assignableRoles.map((item) => <option key={item} value={item}>{roleLabels[item]}</option>)}</select></FormField>
            <button className="button button-primary" disabled={busy || profile?.role !== 'system_admin'}>{busy ? 'جاري الإنشاء…' : <><Plus size={16} /> إنشاء الحساب</>}</button>
          </form>
        </Panel>
        <Panel title="الحسابات الحالية" subtitle="مدير النظام الأول محمي من التعديل أو التعطيل.">
          {loading ? <LoadingState label="جاري تحميل الحسابات" /> : error ? <ServiceUnavailable error={error} subject="إدارة الحسابات" /> : data?.items.length ? (
            <div className="user-list">
              {data.items.map((user) => <article className="user-row" key={user.userId}>
                <span className="user-avatar user-avatar-large"><UserRound size={18} /></span>
                <div className="user-row-main"><strong>{user.fullName}</strong><small dir="ltr">{user.email}</small><div className="user-row-tags"><StatusBadge value={roleLabels[user.role]} /><StatusBadge value={user.isActive ? 'نشط' : 'معطل'} /></div></div>
                {user.role !== 'system_admin' && <button className="button button-small button-outline" onClick={() => setSelectedPermissionUserId((current) => current === user.userId ? '' : user.userId)}>{selectedPermissionUserId === user.userId ? 'إخفاء الأعمدة' : 'صلاحيات الأعمدة'}</button>}
                <button className={`button button-small ${user.isActive ? 'button-outline' : 'button-primary'}`} disabled={pendingId === user.userId || user.role === 'system_admin' || user.userId === profile?.userId} onClick={() => void toggleActive(user)}>{pendingId === user.userId ? '...' : user.isActive ? 'تعطيل' : 'تفعيل'}</button>
              </article>)}
            </div>
          ) : <EmptyState icon={<Users size={22} />} title="لا توجد حسابات ظاهرة" description="يظهر الحساب بعد توصيل قاعدة التشغيل." />}
          {selectedPermissionUserId && <div className="column-permissions-panel">
            <h3>منح الكتابة لكل عمود</h3>
            <p className="form-microcopy">الحساب المحدد: {data?.items.find((user) => user.userId === selectedPermissionUserId)?.fullName || '—'}. الخلايا ذات الصيغ تبقى محمية دائماً.</p>
            {permissionError && <Notice title="تعذر تحديث صلاحيات الأعمدة" tone="danger">{permissionError}</Notice>}
            {permissionLoading ? <LoadingState label="جاري تحميل المنح" /> : permissionData ? permissionData.implicit ? <Notice title="صلاحية ضمنية" tone="info">هذا الحساب مدير نظام؛ صلاحياته لا تُدار بمنح منفصلة.</Notice> : <div className="column-permission-grid">
              {permissionData.columns.map((item) => <label className="column-permission-item" key={item.column}>
                <input type="checkbox" checked={item.granted} disabled={Boolean(permissionBusyColumn)} onChange={(event) => void toggleColumnGrant(item.column, event.target.checked)} />
                <span><strong>{item.column} · {item.label}</strong><small>{permissionBusyColumn === item.column ? 'جاري الحفظ…' : item.granted ? 'ممنوح، ما لم تكن الخلية صيغة' : 'غير ممنوح'}</small></span>
              </label>)}
            </div> : !permissionError ? <Notice title="منح الأعمدة غير متاح" tone="warning">تأكد من إعداد مخطط الصلاحيات قبل تغيير أي منحة.</Notice> : null}
          </div>}
        </Panel>
      </div>
    </div>
  );
}

export function SettingsPage() {
  const { session, config, refreshConfig } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{
    sheetsReadConfigured: boolean;
    sheetsSupabaseWriteEnabled: boolean;
    sheetsAppsScriptWriteEnabled: boolean | null;
    sheetsWriteEnabled: boolean;
    bootstrapUsed: boolean;
    note: string;
  }>('/api/settings', session?.access_token);
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [writeBusy, setWriteBusy] = useState(false);
  const [writeMessage, setWriteMessage] = useState('');
  const [writeError, setWriteError] = useState('');
  const [verifyError, setVerifyError] = useState('');
  const [verification, setVerification] = useState<{ rowsSeen: number; rowsAccepted: number; rowsRejected: number; duplicateTickets: string[]; missingTicketCount: number } | null>(null);

  async function verifyReadOnlySource() {
    if (!config?.sheetsReadConfigured) return;
    setVerifyBusy(true); setVerifyError(''); setVerification(null);
    try {
      const result = await apiFetch<{ rowsSeen: number; rowsAccepted: number; rowsRejected: number; duplicateTickets: string[]; missingTicketCount: number }>('/api/sync', session?.access_token, { method: 'POST' });
      setVerification({
        rowsSeen: result.rowsSeen,
        rowsAccepted: result.rowsAccepted,
        rowsRejected: result.rowsRejected,
        duplicateTickets: result.duplicateTickets,
        missingTicketCount: result.missingTicketCount,
      });
    } catch (reason) {
      setVerifyError(reason instanceof ApiError ? reason.message : 'تعذر اختبار القراءة؛ لم تُكتب أي بيانات إلى الشيت.');
    } finally {
      setVerifyBusy(false);
    }
  }

  async function toggleSheetWrites() {
    if (!data || writeBusy) return;
    setWriteBusy(true); setWriteError(''); setWriteMessage('');
    try {
      const result = await apiFetch<{ sheetsWriteEnabled: boolean; message: string }>('/api/settings/sheets-write', session?.access_token, {
        method: 'PATCH', body: JSON.stringify({ enabled: !data.sheetsSupabaseWriteEnabled }),
      });
      setWriteMessage(result.message);
      await Promise.all([refreshConfig(), Promise.resolve(refresh())]);
    } catch (reason) {
      setWriteError(reason instanceof ApiError ? reason.message : 'تعذر تغيير حالة الكتابة. بقيت الكتابة مغلقة إذا لم يؤكد الخادم نجاح التغيير.');
      refresh();
      void refreshConfig().catch(() => undefined);
    } finally {
      setWriteBusy(false);
    }
  }
  return (
    <div className="page-stack">
      <PageHeading eyebrow="إعدادات التشغيل" title="المصدر والأمان" description="حالة الربط كما يراها الخادم. لا تظهر مفاتيح أو رموز في هذه الشاشة." action={<button className="button button-outline" onClick={refresh}><RefreshCw size={16} /> تحديث الحالة</button>} />
      {loading ? <Panel><LoadingState label="جاري قراءة حالة الإعدادات" /></Panel> : error && error.status !== 503 ? <Notice title="تعذر قراءة الإعدادات" tone="danger">{error.message}</Notice> : null}
      {error && <ServiceUnavailable error={error} subject="إعدادات التشغيل" />}
      <div className="settings-grid">
        <Panel title="Google Sheets" subtitle="الملف الأصلي يظل المرجع النهائي للتقييمات.">
          <div className="setting-status-row"><span className="setting-status-icon setting-warning"><FileText size={21} /></span><div><strong>{data?.sheetsReadConfigured ? 'اتصال Apps Script مهيأ' : 'القراءة الدائمة غير مهيأة'}</strong><small>تُقرأ حالة Apps Script عبر GET موقّع، وتبقى الكتابة مغلقة عند تعذر الاتصال أو التحقق.</small></div><StatusBadge value={data?.sheetsReadConfigured ? 'مهيأ' : 'غير مهيأ'} /></div>
          <div className="form-actions"><button className="button button-outline" onClick={() => void verifyReadOnlySource()} disabled={!config?.sheetsReadConfigured || verifyBusy}>{verifyBusy ? 'جاري الاختبار…' : 'اختبار قراءة فقط'}</button><span className="form-microcopy">لا يكتب الاختبار إلى الشيت؛ يحفظ فقط حالة التشغيل والتدقيق في Supabase.</span></div>
          {verification && <Notice title="تم اختبار القراءة" tone="success">تمت قراءة {formatNumber(verification.rowsSeen)} صفوف؛ قُبل {formatNumber(verification.rowsAccepted)} واستُبعد {formatNumber(verification.rowsRejected)} للمراجعة. التذاكر المكررة: {formatNumber(verification.duplicateTickets.length)}، والصفوف بلا رقم: {formatNumber(verification.missingTicketCount)}. لا كتابة.</Notice>}
          {verifyError && <Notice title="فشل اختبار القراءة" tone="danger">{verifyError}</Notice>}
          <div className="setting-info-box"><strong>نطاق الكتابة المصرّح به</strong><p>التفويض Google واسع تقنياً، لكن جسر التطبيق يثبت ملفاً وتبويباً بعينهما. النطاق المنطقي هو خلايا البيانات A وC:U، مع استثناء B والصف الأول وأي خلية تحتوي صيغة. لا حذف أو إدراج أو نقل صفوف ولا إعادة كتابة صف كامل. الاختبارات معزولة فقط.</p></div>
          <div className="setting-status-row"><span className={`setting-status-icon ${data?.sheetsSupabaseWriteEnabled ? 'setting-purple' : 'setting-locked'}`}><ShieldCheck size={20} /></span><div><strong>بوابة Supabase</strong><small>إعداد التطبيق المستقل في قاعدة التشغيل.</small></div><StatusBadge value={data?.sheetsSupabaseWriteEnabled ? 'مفتوحة' : 'مغلقة'} /></div>
          <div className="setting-status-row"><span className={`setting-status-icon ${data?.sheetsAppsScriptWriteEnabled === true ? 'setting-purple' : 'setting-locked'}`}><LockKeyhole size={20} /></span><div><strong>بوابة Apps Script</strong><small>حالة المفتاح المستقل كما أعادها GET الموقّع؛ «غير متحققة» تعني أن قراءتها تعذرت.</small></div><StatusBadge value={data?.sheetsAppsScriptWriteEnabled === true ? 'مفتوحة' : data?.sheetsAppsScriptWriteEnabled === false ? 'مغلقة' : 'غير متحققة'} /></div>
          <div className="setting-status-row setting-write-row"><span className={`setting-status-icon ${data?.sheetsWriteEnabled ? 'setting-purple' : 'setting-locked'}`}><LockKeyhole size={20} /></span><div><strong>{data?.sheetsWriteEnabled ? 'بوابة الكتابة العامة مفعّلة' : 'بوابة الكتابة العامة متوقفة'}</strong><small>الصلاحيات تفصل الأعمدة لكل حساب، وتظل الخلايا ذات الصيغ والعمود B محمية.</small></div><StatusBadge value={data?.sheetsWriteEnabled ? 'مفعّلة' : 'متوقفة'} /></div>
          <div className="form-actions"><button className={data?.sheetsSupabaseWriteEnabled ? 'button button-outline' : 'button button-primary'} onClick={() => void toggleSheetWrites()} disabled={!data || writeBusy || (!data.sheetsSupabaseWriteEnabled && (!config?.sheetsReadConfigured || data.sheetsAppsScriptWriteEnabled !== true))}>{writeBusy ? 'جاري التحقق والحفظ…' : data?.sheetsSupabaseWriteEnabled ? 'إيقاف بوابة Supabase' : 'تفعيل الكتابة بعد تحقق البوابتين'}</button><span className="form-microcopy">هذا الزر يغيّر بوابة التطبيق فقط؛ لا يغيّر Apps Script ولا يكتب اختباراً على الشيت.</span></div>
          {writeMessage && <Notice title="تغير إعداد الكتابة" tone="success">{writeMessage}</Notice>}
          {writeError && <Notice title="تعذر تغيير إعداد الكتابة" tone="danger">{writeError}</Notice>}
          <div className="setting-info-box"><strong>حالة Apps Script</strong><p>تعديلات الجسر الحالية محلية ولم تُحدّث النسخة المنشورة. لا تُفعّل الكتابة أو تنشر التطبيق قبل نجاح الاختبارات المعزولة ومراجعة تحديث السكربت. بوابة Apps Script المستقلة هي <code>NAWRAS_SHEETS_WRITE_ENABLED</code> في Script Properties؛ لا تُعرض قيم الأسرار أو رموز HMAC هنا. يثبت الجسر الشيت والتبويب ويكتب خلايا منفردة في A وC:U فقط، مع فحص الصيغ مباشرة قبل الكتابة.</p></div>
          <p className="settings-note">{data?.note || 'لا يظهر أي سر أو رابط حساس في هذه الصفحة.'}</p>
        </Panel>
        <Panel title="قاعدة التشغيل" subtitle="Supabase للحسابات وسجل الاتصالات والتدقيق والمزامنة فقط.">
          <div className="setting-status-row"><span className="setting-status-icon setting-purple"><ShieldCheck size={21} /></span><div><strong>{error ? 'التهيئة تحتاج استكمالاً' : 'إعدادات قاعدة التشغيل'}</strong><small>المفتاح السري يبقى في بيئة الخادم ولا يُرسل للمتصفح.</small></div><StatusBadge value={error ? 'غير جاهز' : 'محمي'} /></div>
          <div className="setting-info-box"><strong>الإعداد الأولي لمرة واحدة</strong><p>{data?.bootstrapUsed ? 'تم استهلاك إعداد المدير الأول. الحسابات الجديدة ينشئها مدير النظام.' : 'مدير النظام الأول يُنشأ برمز خادمي أحادي الاستخدام؛ لا يوجد تسجيل عام.'}</p></div>
          <p className="settings-note">لا تُحفظ نسخة كاملة من التقييمات في Supabase، ولا تُستخدم قاعدة التشغيل بديلاً عن الشيت.</p>
        </Panel>
      </div>
      <Panel title="سياسة المزامنة" className="sync-policy-panel">
        <ol className="sync-policy-list"><li><span>1</span>قراءة المصدر والتحقق من تفرّد رقم التذكرة.</li><li><span>2</span>إيقاف التحديث عند وجود رقم مكرر أو تعارض خلايا.</li><li><span>3</span>الكتابة المعتمدة خلوية: A وC:U، باستثناء B والعناوين والصيغ؛ صلاحيات الأعمدة منفصلة لكل حساب.</li><li><span>4</span>تسجيل النتيجة والفاعل والقيم السابقة والجديدة في سجل التدقيق.</li></ol>
      </Panel>
    </div>
  );
}

function alertLabel(value: string) {
  const labels: Record<string, string> = {
    new_review: 'تقييم سلبي جديد', call_due: 'موعد اتصال مستحق', repeat_store_issue: 'تكرار تقييمات لمتجر',
    merchant_at_risk: 'التاجر يفكر في إيقاف التعامل', sync_failed: 'فشل في المزامنة',
    write_conflict: 'تعارض في بيانات المتابعة', followup_overdue: 'متابعة متأخرة', write_pending: 'تحديث بانتظار الإرسال',
  };
  return labels[value] || 'تنبيه متابعة';
}
function callLabel(value: string) {
  const labels: Record<string, string> = { answered: 'تم الرد', no_answer: 'لم يرد', invalid_number: 'رقم غير صحيح', callback_requested: 'طلب الاتصال لاحقاً' };
  return labels[value] || value;
}
function auditLabel(value: string) {
  const labels: Record<string, string> = {
    user_created: 'إنشاء حساب', user_disabled: 'تعطيل حساب', user_role_changed: 'تغيير دور',
    column_permission_granted: 'منح صلاحية عمود', column_permission_revoked: 'سحب صلاحية عمود', call_logged: 'تسجيل اتصال',
    followup_updated: 'تحديث متابعة', write_queued: 'إضافة تحديث معلّق', write_succeeded: 'نجاح كتابة',
    write_failed: 'فشل كتابة', write_conflict: 'تعارض كتابة', sync_started: 'بدء مزامنة', sync_succeeded: 'نجاح مزامنة',
    sync_failed: 'فشل مزامنة', notification_created: 'إنشاء تنبيه', setting_changed: 'تغيير إعداد', other: 'عملية أخرى',
  };
  return labels[value] || value;
}
