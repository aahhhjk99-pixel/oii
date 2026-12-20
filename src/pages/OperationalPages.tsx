import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import type { ReasonStat, WeeklyReport } from '../domain/reports';
import {
  AlertOctagon, AlertTriangle, Bell, BellRing, Check, CheckCheck, ClipboardList, Clock3, FileClock, FileText,
  BarChart3, Gauge, History, LockKeyhole, LogOut, Phone, PhoneCall, PhoneOff, Plus, Printer, RefreshCw, Send, ShieldCheck, Table2, Trash2, UserCheck, UserRound, Users, Pencil, KeySquare, ArrowRight,
  ListTodo,
} from 'lucide-react';
import { EmptyState, FormField, LoadingState, Notice, PageHeading, Panel, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatArabicDate, formatNumber } from '../lib/api';
import type { AlertItem, AuditEvent, CallAttempt, CallQueueItem, DirectoryUser, NotificationSeverity, Review, UserProfile } from '../types';
import { CALL_OUTCOME_LABELS as callOutcomeLabels, logCallAttempt, type CallOutcome } from '../lib/calls';
import type { SystemRole } from '../domain/types';
import { QuickCall, CopyTicketButton } from '../components/QuickTools';
import { PrioritySelect } from '../components/PrioritySelect';
import { exportXlsx, printPage } from '../lib/export';
import { can } from '../lib/access';
import { AccountEditModal } from '../components/AccountEditModal';
import { ToggleSwitch } from '../components/ToggleSwitch';
import { MerchantWaitControl } from '../components/MerchantWait';
import { UserAccessModal } from '../components/UserAccessModal';
import { useKeptState } from '../lib/persist';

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
  const silentRef = useRef(false);
  const retriesRef = useRef(0);
  const refresh = useCallback((silent = false) => { silentRef.current = silent; setRevision((value) => value + 1); }, []);
  useEffect(() => {
    let active = true;
    if (!silentRef.current) setLoading(true);
    let retryTimer: number | undefined;
    void apiFetch<T>(path, accessToken)
      .then((result) => { if (active) { retriesRef.current = 0; setData(result); setError(null); } })
      .catch((reason) => {
        if (!active) return;
        const apiError = reason instanceof ApiError ? reason : new ApiError('تعذر تحميل البيانات.', 0);
        setData(null); setError(apiError);
        const transient = apiError.code === 'timeout' || apiError.status === 503 || apiError.status === 0;
        if (transient && retriesRef.current < 3) retryTimer = window.setTimeout(() => { if (active) { retriesRef.current += 1; setRevision((value) => value + 1); } }, 5_000);
      })
      .finally(() => { if (active) { setLoading(false); silentRef.current = false; } });
    return () => { active = false; window.clearTimeout(retryTimer); };
  }, [path, accessToken, revision]);
  return { data, error, loading, refresh };
}

/** Silently re-fetches every `ms` while the tab is visible. */
function useLiveRefresh(refresh: (silent?: boolean) => void, ms = 60_000) {
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) latest.current(true); }, ms);
    return () => window.clearInterval(timer);
  }, [ms]);
}

function ServiceUnavailable({ error, subject, onRetry }: { error: ApiError | null; subject: string; onRetry?: () => void }) {
  const notReady = !error || error.status === 503 || error.status === 0 || error.code === 'timeout';
  const description = !error ? 'لم يتم توصيل قاعدة التشغيل أو مصدر Google الدائم بعد.'
    : error.code === 'timeout' ? 'مصدر البيانات تأخر في الرد. جرّب مرة ثانية؛ البيانات تنقرا أول مرة أبطأ شوية وبعدها تصير جاهزة.'
    : notReady ? 'تعذر قراءة البيانات من المصدر حالياً. ما نعرضوش أرقام وهمية.' : error.message;
  return (
    <div className="panel operational-empty-panel">
      <EmptyState icon={<LockKeyhole size={24} />} title={notReady ? `${subject} غير متاح حالياً` : 'تعذر الوصول'} description={description} />
      {onRetry && <button type="button" className="button button-primary" onClick={onRetry}><RefreshCw size={15} /> إعادة المحاولة</button>}
    </div>
  );
}

const canSendManual = (role?: SystemRole) => role === 'system_admin' || role === 'company_manager' || role === 'quality_manager';

const severityLabels: Record<string, string> = { info: 'معلومة', success: 'نجاح', warning: 'تنبيه', danger: 'عاجل' };

function alertIcon(type: string) {
  if (type === 'new_review') return <BellRing size={19} />;
  if (type === 'followup_overdue') return <AlertOctagon size={19} />;
  if (type === 'call_exhausted') return <PhoneOff size={19} />;
  if (type === 'callback_due' || type === 'call_due') return <Clock3 size={19} />;
  if (type === 'assignment') return <UserCheck size={19} />;
  if (type === 'manual') return <Send size={19} />;
  if (type === 'merchant_at_risk') return <AlertTriangle size={19} />;
  if (type === 'call_update') return <Phone size={19} />;
  if (type === 'daily_digest' || type === 'weekly_report') return <ClipboardList size={19} />;
  if (type === 'daily_brief') return <ListTodo size={19} />;
  if (type === 'sheet_edit_detected') return <AlertTriangle size={19} />;
  if (type === 'login_alert') return <ShieldCheck size={19} />;
  if (type === 'note_added') return <FileText size={19} />;
  if (type === 'priority_changed') return <AlertOctagon size={19} />;
  return <Bell size={19} />;
}

export function AlertsPage() {
  const { session, profile } = useAuth();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [alertsVisible, setAlertsVisible] = useState(30);
  const { data, error, loading, refresh } = useRefreshable<{ items: AlertItem[] }>(
    `/api/alerts?limit=150${onlyUnread ? '&unread=1' : ''}`, session?.access_token,
  );
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');
  const [formError, setFormError] = useState('');
  const [sending, setSending] = useState(false);
  const [sendRevision, setSendRevision] = useState(0);
  useLiveRefresh(refresh, 60_000);
  const [directory, setDirectory] = useState<DirectoryUser[] | null>(null);
  const canSend = canSendManual(profile?.role);

  const [audience, setAudience] = useState<'user' | 'role' | 'all'>('user');
  const [recipient, setRecipient] = useState('');
  const [roleTarget, setRoleTarget] = useState<SystemRole>('review_agent');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [severity, setSeverity] = useState<NotificationSeverity>('info');
  const [ticket, setTicket] = useState('');

  useEffect(() => {
    if (!canSend || !session?.access_token) return;
    let alive = true;
    void apiFetch<{ items: DirectoryUser[] }>('/api/users/directory', session.access_token)
      .then((result) => { if (alive) setDirectory(result.items.filter((user) => user.isActive)); })
      .catch(() => { if (alive) setDirectory([]); });
    return () => { alive = false; };
  }, [canSend, session?.access_token, sendRevision]);

  async function markRead(id: string) {
    setBusyId(id); setMessage('');
    try {
      await apiFetch(`/api/alerts/${encodeURIComponent(id)}/read`, session?.access_token, { method: 'PATCH' });
      refresh();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'تعذر تحديث الإشعار.');
    } finally { setBusyId(''); }
  }

  async function markAllRead() {
    setBusyId('all');
    try {
      const result = await apiFetch<{ count: number }>('/api/alerts/read-all', session?.access_token, { method: 'POST' });
      setMessage(`تم تعليم ${formatNumber(result.count)} إشعار كمقروء.`);
      refresh();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'تعذر تحديث الإشعارات.');
    } finally { setBusyId(''); }
  }

  async function deleteOne(id: string) {
    if (!window.confirm('حذف هذا الإشعار نهائياً؟')) return;
    setBusyId(id); setMessage('');
    try {
      await apiFetch(`/api/alerts/${encodeURIComponent(id)}`, session?.access_token, { method: 'DELETE' });
      setMessage('تم حذف الإشعار.');
      refresh();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'تعذر حذف الإشعار.');
    } finally { setBusyId(''); }
  }

  async function deleteRead() {
    if (!window.confirm('حذف كل الإشعارات المقروءة نهائياً؟')) return;
    setBusyId('delete-read'); setMessage('');
    try {
      const result = await apiFetch<{ count: number }>('/api/alerts/delete-read', session?.access_token, { method: 'POST' });
      setMessage(result.count ? `تم حذف ${formatNumber(result.count)} إشعار مقروء.` : 'ما فيش إشعارات مقروءة للحذف.');
      refresh();
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'تعذر حذف الإشعارات.');
    } finally { setBusyId(''); }
  }

  async function sendMessage(event: FormEvent) {
    event.preventDefault();
    if (sending) return;
    setSending(true); setFormError(''); setMessage('');
    try {
      const result = await apiFetch<{ message: string }>('/api/alerts/send', session?.access_token, {
        method: 'POST',
        body: JSON.stringify({
          audience,
          role: audience === 'role' ? roleTarget : undefined,
          recipientUserId: audience === 'user' ? recipient : undefined,
          title: title.trim(),
          message: body.trim(),
          severity,
          ticketNumber: ticket.trim() || undefined,
        }),
      });
      setMessage(result.message);
      setTitle(''); setBody(''); setTicket('');
      refresh();
    } catch (reason) {
      setFormError(reason instanceof Error ? reason.message : 'تعذر إرسال الإشعار.');
    } finally { setSending(false); }
  }

  const unreadCount = (data?.items || []).filter((item) => !item.read_at).length;
  const readCount = (data?.items || []).filter((item) => item.read_at).length;

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="مركز الإشعارات"
        title="الإشعارات"
        description="إشعارات تلقائية من الشيت ومهل الاتصال، ورسائل مباشرة من الإدارة لكل الحسابات."
        action={<div className="filter-chips">
          <button className={`chip ${!onlyUnread ? 'chip-active' : ''}`} onClick={() => setOnlyUnread(false)}>الكل</button>
          <button className={`chip ${onlyUnread ? 'chip-active' : ''}`} onClick={() => setOnlyUnread(true)}>غير المقروءة{unreadCount ? ` (${formatNumber(unreadCount)})` : ''}</button>
        </div>}
      />
      {message && <Notice title="تم" tone="success">{message}</Notice>}

      <div className="alerts-layout">
        <div className="alerts-main">
          <div className="list-toolbar">
            <span className="form-microcopy">{data ? `${formatNumber(data.items.length)} إشعار` : ''}</span>
            <div className="list-toolbar-actions">
              <button className="button button-small button-outline" disabled={!unreadCount || busyId === 'all'} onClick={() => void markAllRead()}><CheckCheck size={14} /> تعليم الكل كمقروء</button>
              <button className="button button-small button-outline button-danger-outline" disabled={!readCount || busyId === 'delete-read'} onClick={() => void deleteRead()}><Trash2 size={14} /> حذف المقروءة</button>
              <button className="button button-small button-outline" onClick={() => refresh()}><RefreshCw size={14} /> تحديث</button>
            </div>
          </div>
          {loading ? <Panel><LoadingState label="جاري تحميل الإشعارات" /></Panel> : error ? <ServiceUnavailable error={error} subject="الإشعارات" /> : data?.items.length ? (
            <>
            {data.items.length > alertsVisible && <div className="load-more-row"><button className="button button-outline" onClick={() => setAlertsVisible((value) => value + 30)}>عرض المزيد ({formatNumber(data.items.length - alertsVisible)} متبقية)</button></div>}
            <div className="operational-list">
              {data.items.slice(0, alertsVisible).map((item) => (
                <article className={`operational-card alert-card alert-${item.severity} ${item.read_at ? 'is-read' : ''}`} key={item.notification_id}>
                  <span className={`operational-icon alert-icon-${item.severity}`}>{alertIcon(item.notification_type)}</span>
                  <div className="operational-card-content">
                    <div className="operational-card-title">
                      <strong>{item.title || alertLabel(item.notification_type)}</strong>
                      <StatusBadge value={severityLabels[item.severity] || 'معلومة'} />
                      {!item.read_at && <StatusBadge value="جديد" />}
                    </div>
                    {item.message && <p className="alert-message">{item.message}</p>}
                    <small>
                      {formatArabicDate(item.created_at, true)}
                      {item.created_by_name ? ` · من ${item.created_by_name}` : ''}
                      {item.target_role && item.is_manual ? ` · إلى ${roleLabels[item.target_role]}` : ''}
                      {item.ticket_number && <> · <Link className="text-link" to={`/reviews/${encodeURIComponent(item.ticket_number)}`}>فتح التذكرة {item.ticket_number}</Link></>}
                    </small>
                  </div>
                  {!item.read_at && <button className="button button-small button-outline" onClick={() => void markRead(item.notification_id)} disabled={busyId === item.notification_id}>{busyId === item.notification_id ? '...' : <><Check size={14} /> تم الاطلاع</>}</button>}
                  {item.read_at && <button className="button button-small button-outline button-danger-outline" onClick={() => void deleteOne(item.notification_id)} disabled={busyId === item.notification_id} aria-label="حذف الإشعار"><Trash2 size={14} /> {busyId === item.notification_id ? '...' : 'حذف'}</button>}
                </article>
              ))}
            </div>
            </>
          ) : (
            <div className="panel"><EmptyState icon={<Bell size={24} />} title={onlyUnread ? 'ما فيش إشعارات غير مقروءة' : 'ما فيش إشعارات حالياً'} description="توصلك هنا إشعارات التذاكر الجديدة، وتجاوز مهلة 24 ساعة، ومواعيد إعادة الاتصال، والإسنادات، ورسائل الإدارة." /></div>
          )}
        </div>

        {canSend && (
          <aside className="alerts-side">
            <Panel title="إرسال إشعار" subtitle="متاح لمدير النظام ومدير الشركة ومدير الجودة فقط.">
              {formError && <Notice title="تعذر الإرسال" tone="danger">{formError}</Notice>}
              <form className="form-grid alert-send-form" onSubmit={sendMessage}>
                <FormField label="المستلمون" required>
                  <select value={audience} onChange={(event) => setAudience(event.target.value as 'user' | 'role' | 'all')}>
                    <option value="user">حساب محدد</option>
                    <option value="role">كل حسابات دور</option>
                    <option value="all">كل الحسابات النشطة</option>
                  </select>
                </FormField>
                {audience === 'user' && (
                  <FormField label="الحساب" required>
                    <select value={recipient} onChange={(event) => setRecipient(event.target.value)} required>
                      <option value="">اختر الحساب…</option>
                      {(directory || []).map((user) => <option key={user.userId} value={user.userId}>{user.fullName} · {roleLabels[user.role]}</option>)}
                    </select>
                  </FormField>
                )}
                {audience === 'role' && (
                  <FormField label="الدور" required>
                    <select value={roleTarget} onChange={(event) => setRoleTarget(event.target.value as SystemRole)}>
                      {(['system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer'] as SystemRole[]).map((role) => <option key={role} value={role}>{roleLabels[role]}</option>)}
                    </select>
                  </FormField>
                )}
                <FormField label="الأولوية">
                  <select value={severity} onChange={(event) => setSeverity(event.target.value as NotificationSeverity)}>
                    <option value="info">معلومة</option>
                    <option value="warning">تنبيه</option>
                    <option value="danger">عاجل</option>
                    <option value="success">إشادة</option>
                  </select>
                </FormField>
                <FormField label="عنوان الإشعار" required><input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={120} placeholder="مثال: اجتماع فريق الجودة" /></FormField>
                <div className="form-field field-wide"><FormField label="نص الإشعار" required><textarea rows={4} maxLength={1000} value={body} onChange={(event) => setBody(event.target.value)} required placeholder="اكتب الرسالة…" /></FormField></div>
                <FormField label="رقم تذكرة (اختياري)" hint="لربط الإشعار بتذكرة محددة."><input value={ticket} onChange={(event) => setTicket(event.target.value)} maxLength={128} className="mono-value" /></FormField>
                <div className="form-actions field-wide"><button className="button button-primary" disabled={sending}>{sending ? 'جاري الإرسال…' : <><Send size={15} /> إرسال الإشعار</>}</button></div>
              </form>
            </Panel>
          </aside>
        )}
      </div>
    </div>
  );
}

function AttemptsProgress({ used }: { used: number }) {
  return (
    <span className="attempts-progress" title={`${used} من 3 محاولات`} aria-label={`${used} من 3 محاولات`}>
      {[1, 2, 3].map((step) => <i key={step} className={step <= used ? (used >= 3 ? 'is-full' : 'is-used') : ''} />)}
      <small>{used}/3</small>
    </span>
  );
}

function slaLabel(review: Review) {
  if (review.followupStatus === 'مغلق') return 'مغلق';
  if (review.slaState === 'overdue') return 'متأخر';
  if (review.slaState === 'due_soon') return 'يقترب';
  if (review.slaState === 'on_track') return 'ضمن المهلة';
  return 'وقت غير معروف';
}

function QueueCard({ item, token, canAssign, directory, onDone }: {
  item: CallQueueItem;
  token?: string;
  canAssign: boolean;
  directory: DirectoryUser[];
  onDone: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<CallOutcome>('no_answer');
  const [callback, setCallback] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const review = item.review;
  const exhausted = item.attemptsUsed >= 3;
  const [priority, setPriority] = useState<string | null>(item.priority || null);
  const [merchantWait, setMerchantWait] = useState<{ note: string | null; since: string; name?: string } | null>(item.merchantWait || null);

  async function setTicketPriority(value: string | null) {
    const previous = priority;
    setPriority(value); setError('');
    try {
      await apiFetch(`/api/reviews/${encodeURIComponent(review.ticketNumber)}/priority`, token, { method: 'POST', body: JSON.stringify({ priority: value }) });
      onDone(value ? `تم ضبط الأولوية على «${value}».` : 'عادت الأولوية إلى التلقائية.');
    } catch (reason) {
      setPriority(previous);
      setError(reason instanceof Error ? reason.message : 'تعذر حفظ الأولوية.');
    }
  }
  const needsCallback = outcome === 'no_answer' || outcome === 'callback_requested';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const result = await logCallAttempt(review.ticketNumber, token, {
        outcome, notes,
        callbackAt: callback ? new Date(callback).toISOString() : null,
      });
      onDone(`${result.message} ${result.sheetMessage}`);
      setOpen(false); setNotes(''); setCallback('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذر تسجيل المحاولة.');
    } finally { setBusy(false); }
  }

  async function assign(userId: string | null) {
    setBusy(true); setError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/reviews/${encodeURIComponent(review.ticketNumber)}/assign`, token, {
        method: 'POST', body: JSON.stringify({ userId }),
      });
      onDone(result.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذر حفظ الإسناد.');
    } finally { setBusy(false); }
  }

  return (
    <article className={`queue-card sla-${review.slaState}`}>
      <div className="queue-card-main">
        <div className="queue-card-title">
          <Link to={`/reviews/${encodeURIComponent(review.ticketNumber)}`} className="text-link"><strong>{review.store || 'متجر غير محدد'}</strong></Link>
          <StatusBadge value={slaLabel(review)} />
          {review.stars ? <span className="queue-stars">{review.stars} ★</span> : null}
        </div>
        <div className="queue-meta">
          <span>تذكرة <Link to={`/reviews/${encodeURIComponent(review.ticketNumber)}`} className="text-link mono-value">{review.ticketNumber}</Link></span>
          <span>الاتصال قبل {formatArabicDate(review.contactBefore)}</span>
          {review.badReviews30Days !== null && <span>{formatNumber(review.badReviews30Days)} تقييمات سيئة / 30 يوماً</span>}
        </div>
        {review.ticketSubject && <p className="queue-subject">{review.ticketSubject}</p>}
        {item.nextStep && item.nextStep.tone !== 'done' && (
          <div className={`next-step-chip next-step-${item.nextStep.tone}`} title={item.nextStep.detail}>
            <ArrowRight size={13} /> <b>{item.nextStep.step}</b> <span>{item.nextStep.detail}</span>
          </div>
        )}
        {(item.idleHours ?? 0) >= 24 && <span className="idle-chip">بلا حركة {item.idleHours} ساعة</span>}
      </div>
      <div className="queue-card-side">
        <AttemptsProgress used={item.attemptsUsed} />
        <PrioritySelect value={priority} suggested={item.suggestedPriority} disabled={busy} onChange={(value) => void setTicketPriority(value)} />
        {item.lastOutcome && <small>آخر نتيجة: {callLabel(item.lastOutcome)}{item.lastPerformedBy ? ` · ${item.lastPerformedBy}` : ''}</small>}
        {item.callbackAt && <small>إعادة الاتصال: {formatArabicDate(item.callbackAt, true)}</small>}
        <div className="queue-assign">
          {canAssign ? (
            <select value={item.assignment?.userId || ''} disabled={busy} onChange={(event) => void assign(event.target.value || null)} aria-label="إسناد التذكرة">
              <option value="">غير مسندة</option>
              {directory.map((user) => <option key={user.userId} value={user.userId}>{user.fullName}</option>)}
            </select>
          ) : (
            <span className="form-microcopy">{item.assignment ? `مسندة إلى ${item.assignment.name}` : 'غير مسندة'}</span>
          )}
        </div>
        <MerchantWaitControl ticketNumber={review.ticketNumber} token={token} value={merchantWait} compact onChange={(next, message) => { setMerchantWait(next); onDone(message); }} />
        <div className="queue-actions-row"><QuickCall ticketNumber={review.ticketNumber} phone={item.storePhone} /><CopyTicketButton ticketNumber={review.ticketNumber} /></div>
        {exhausted ? (
          <span className="queue-note">استُخدمت المحاولات الثلاث — أغلِق المتابعة</span>
        ) : (
          <button className={`button button-small ${open ? 'button-outline' : 'button-primary'}`} onClick={() => setOpen((value) => !value)}>
            {open ? 'إغلاق' : <><PhoneCall size={14} /> محاولة {item.attemptsUsed + 1}</>}
          </button>
        )}
      </div>
      {open && !exhausted && (
        <form className="queue-call-form form-grid" onSubmit={submit}>
          {error && <div className="field-wide"><Notice title="تعذر الإجراء" tone="danger">{error}</Notice></div>}
          <FormField label="النتيجة" required>
            <select value={outcome} onChange={(event) => setOutcome(event.target.value as CallOutcome)}>
              <option value="no_answer">لم يرد</option>
              <option value="answered">تم الرد</option>
              <option value="callback_requested">طلب الاتصال لاحقاً</option>
              <option value="invalid_number">رقم غير صحيح</option>
            </select>
          </FormField>
          <FormField label="موعد إعادة الاتصال" required={needsCallback} hint={needsCallback ? 'مطلوب' : 'اختياري'}>
            <input type="datetime-local" value={callback} onChange={(event) => setCallback(event.target.value)} required={needsCallback} />
          </FormField>
          <div className="form-field field-wide"><FormField label="ملاحظة مختصرة"><input value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} placeholder="ما الذي حدث في المكالمة…" /></FormField></div>
          <div className="form-actions field-wide"><button className="button button-primary" disabled={busy}>{busy ? 'جاري الحفظ…' : <><Check size={14} /> حفظ المحاولة {item.attemptsUsed + 1} من 3</>}</button><span className="form-microcopy">يُحدَّث الشيت تلقائياً في K وL وU حسب صلاحية حسابك.</span></div>
        </form>
      )}
    </article>
  );
}

export function CallsPage() {
  const { session, profile } = useAuth();
  const [tab, setTab] = useState<'queue' | 'history'>('queue');
  const [queueFilter, setQueueFilter] = useKeptState<'all' | 'mine' | 'unassigned' | 'overdue' | 'callback' | 'merchant_wait'>('calls:filter', 'all');
  const [historyMine, setHistoryMine] = useState(false);
  const queue = useRefreshable<{ items: CallQueueItem[] }>(`/api/calls/queue?filter=${queueFilter}`, session?.access_token);
  useEffect(() => { setQueueVisible(30); }, [queueFilter]);
  const history = useRefreshable<{ items: CallAttempt[] }>(`/api/calls?limit=150${historyMine ? '&mine=1' : ''}`, session?.access_token);
  useLiveRefresh(queue.refresh, 60_000);
  const [message, setMessage] = useState('');
  const [queueVisible, setQueueVisible] = useState(30);
  const [directory, setDirectory] = useState<DirectoryUser[]>([]);
  const canAssign = profile?.role === 'system_admin' || profile?.role === 'company_manager' || profile?.role === 'quality_manager';
  const canCall = canAssign || profile?.role === 'review_agent';

  useEffect(() => {
    if (!canAssign || !session?.access_token) return;
    let alive = true;
    void apiFetch<{ items: DirectoryUser[] }>('/api/users/directory', session.access_token)
      .then((result) => { if (alive) setDirectory(result.items.filter((user) => user.isActive && ['system_admin', 'company_manager', 'quality_manager', 'review_agent'].includes(user.role))); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [canAssign, session?.access_token]);

  function handleDone(text: string) {
    setMessage(text);
    queue.refresh();
    history.refresh();
  }

  const queueItems = queue.data?.items || [];
  const counts = {
    overdue: queueItems.filter((item) => item.review.slaState === 'overdue').length,
    mine: queueItems.filter((item) => item.assignment?.userId === profile?.userId).length,
    callback: queueItems.filter((item) => item.callbackAt && Date.parse(item.callbackAt) <= Date.now()).length,
    merchantWait: queueItems.filter((item) => item.merchantWait).length,
  };

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="نظام الاتصالات"
        title="الاتصالات ومحاولات المتابعة"
        description="ثلاث محاولات لكل تذكرة، كل محاولة باسم الحساب الذي نفّذها. بعد الثالثة دون رد تُغلق المتابعة."
        action={<div className="filter-chips">
          <button className="button button-outline" onClick={() => { queue.refresh(); history.refresh(); }}><RefreshCw size={16} /> تحديث</button>
          {tab === 'history' && can('act_export') && <button className="button button-outline" disabled={!history.data?.items.length} onClick={() => {
            void exportXlsx(`calls-${new Date().toISOString().slice(0, 10)}.xlsx`, 'البيانات',
              ['التذكرة', 'المحاولة', 'النتيجة', 'الموظف', 'التاريخ', 'إعادة الاتصال', 'الملاحظة'],
              (history.data?.items || []).map((row) => [row.ticket_number, row.attempt_number, callLabel(row.outcome), row.performed_by_name || '', formatArabicDate(row.attempted_at, true), formatArabicDate(row.callback_at, true), row.notes || '']));
          }}><Table2 size={16} /> تصدير Excel</button>}
          {tab === 'history' && <button className="button button-outline" onClick={() => printPage('سجل الاتصالات')}><Printer size={16} /> طباعة / PDF</button>}
        </div>}
      />
      {message && <Notice title="تم تسجيل الإجراء" tone="success">{message}</Notice>}
      <Notice title="قواعد الاتصال" tone="info"><span>ثلاث محاولات في أوقات مختلفة. عند عدم الرد سجّل موعد إعادة الاتصال، ولا تعد التاجر بتعويض. المحاولة الرابعة غير متاحة.</span></Notice>

      <div className="tabs">
        <button className={`tab ${tab === 'queue' ? 'tab-active' : ''}`} onClick={() => setTab('queue')}><ClipboardList size={15} /> تذاكر تحتاج اتصال {queueItems.length ? <span className="tab-count">{formatNumber(queueItems.length)}</span> : null}</button>
        <button className={`tab ${tab === 'history' ? 'tab-active' : ''}`} onClick={() => setTab('history')}><History size={15} /> سجل المحاولات</button>
      </div>

      {tab === 'queue' ? (
        <>
          <div className="filter-chips">
            <button className={`chip ${queueFilter === 'all' ? 'chip-active' : ''}`} onClick={() => setQueueFilter('all')}>كل المفتوحة</button>
            <button className={`chip ${queueFilter === 'mine' ? 'chip-active' : ''}`} onClick={() => setQueueFilter('mine')}>مسندة لي{counts.mine ? ` (${counts.mine})` : ''}</button>
            <button className={`chip ${queueFilter === 'unassigned' ? 'chip-active' : ''}`} onClick={() => setQueueFilter('unassigned')}>غير مسندة</button>
            <button className={`chip ${queueFilter === 'overdue' ? 'chip-active' : ''}`} onClick={() => setQueueFilter('overdue')}>متأخرة{counts.overdue ? ` (${counts.overdue})` : ''}</button>
            <button className={`chip ${queueFilter === 'merchant_wait' ? 'chip-active' : ''}`} onClick={() => setQueueFilter('merchant_wait')}>بانتظار رد التاجر{counts.merchantWait ? ` (${counts.merchantWait})` : ''}</button>
            <button className={`chip ${queueFilter === 'callback' ? 'chip-active' : ''}`} onClick={() => setQueueFilter('callback')}>مواعيد إعادة الاتصال{counts.callback ? ` (${counts.callback})` : ''}</button>
          </div>
          {!queue.loading && !queue.error && queueItems.length > queueVisible && <div className="load-more-row"><button className="button button-outline" onClick={() => setQueueVisible((value) => value + 30)}>عرض المزيد ({formatNumber(queueItems.length - queueVisible)} متبقية)</button></div>}
          {queue.loading ? <Panel><LoadingState label="جاري تحميل قائمة الاتصالات" /></Panel> : queue.error ? <ServiceUnavailable error={queue.error} subject="قائمة الاتصالات" onRetry={() => queue.refresh()} /> : queueItems.length ? (
            <div className="queue-list">
              {queueItems.slice(0, queueVisible).map((item) => <QueueCard key={item.review.ticketNumber} item={item} token={session?.access_token} canAssign={canAssign} directory={directory} onDone={handleDone} />)}
            </div>
          ) : <div className="panel"><EmptyState icon={<Phone size={24} />} title="ما فيش تذاكر مفتوحة تحتاج اتصال" description="كل التذاكر المفتوحة تم الرد عليها، أو استُخدمت محاولاتها الثلاث. غيّر الفلتر لرؤية الأخرى." /></div>}
        </>
      ) : (
        <>
          <div className="print-only"><h2>سجل محاولات الاتصال</h2><small>تاريخ الطباعة: {formatArabicDate(new Date().toISOString(), true)}</small></div>
          <div className="list-toolbar">
            <span className="form-microcopy">{canCall ? 'كل محاولة محفوظة باسم الموظف ووقتها ونتيجتها.' : ''}</span>
            <div className="filter-chips">
              <button className={`chip ${!historyMine ? 'chip-active' : ''}`} onClick={() => setHistoryMine(false)}>الكل</button>
              <button className={`chip ${historyMine ? 'chip-active' : ''}`} onClick={() => setHistoryMine(true)}>محاولاتي</button>
            </div>
          </div>
          {history.loading ? <Panel><LoadingState label="جاري تحميل سجل الاتصالات" /></Panel> : history.error ? <ServiceUnavailable error={history.error} subject="سجل الاتصالات" /> : history.data?.items.length ? (
            <div className="table-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>التذكرة</th><th>المحاولة</th><th>النتيجة</th><th>الموظف</th><th>التاريخ</th><th>إعادة الاتصال</th><th>الملاحظة</th></tr></thead><tbody>
              {history.data.items.map((item) => <tr key={item.call_attempt_id}><td className="mono-value"><Link className="text-link" to={`/reviews/${encodeURIComponent(item.ticket_number)}`}>{item.ticket_number}</Link></td><td>{formatNumber(item.attempt_number)} / 3</td><td><StatusBadge value={callLabel(item.outcome)} /></td><td>{item.performed_by_name || 'موظف'}</td><td>{formatArabicDate(item.attempted_at, true)}</td><td>{formatArabicDate(item.callback_at, true)}</td><td className="table-notes">{item.notes || '—'}</td></tr>)}
            </tbody></table></div></div>
          ) : <div className="panel"><EmptyState icon={<Phone size={24} />} title="ما فيش محاولات مسجلة" description="سجّل أول محاولة من صفحة «تذاكر تحتاج اتصال» أو من تفاصيل التذكرة." /></div>}
        </>
      )}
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
    reasonStats: ReasonStat[];
    closureBreakdown: Array<{ label: string; count: number }>;
    closureCoverage: { closed: number; withReason: number };
    weekly: WeeklyReport;
  }>('/api/reports', session?.access_token);
  return (
    <div className="page-stack">
      <div className="print-only"><h2>تقرير التقييمات السيئة</h2><small>تاريخ الطباعة: {formatArabicDate(new Date().toISOString(), true)}</small></div>
      <PageHeading eyebrow="تحليل الأداء" title="التقارير" description="تقارير مبنية على كامل نتائج الشيت، وليست على صيغ اللوحة المختصرة داخله." action={data ? <div className="filter-chips">
        {can('act_export') && <button className="button button-outline" onClick={() => {
          const rows: Array<Array<string | number>> = [['الملخص', 'القيمة'], ['الصفوف المقروءة', data.rowsSeen], ['المقبولة', data.rowsAccepted], ['المستبعدة', data.rowsRejected], ['التذاكر المكررة', data.duplicateTickets.length], [], ['الحالات', 'العدد'], ...data.statusBreakdown.map((i) => [i.label, i.count]), [], ['أسباب عدم الرضا', 'العدد'], ...data.reasonBreakdown.map((i) => [i.label, i.count]), [], ['المتاجر المتكررة (30 يوماً)', 'العدد'], ...data.repeatedStores.map((i) => [i.store, i.count]), [], ['أسباب الإغلاق', 'العدد'], ...data.closureBreakdown.map((i) => [i.label, i.count]), [], ['إحصائيات أسباب المشاكل', ''], ['السبب', 'التذاكر', 'مفتوحة', 'مغلقة', 'نسبة الإغلاق %', 'المتاجر', 'أكثر متجر', 'الجهة المسؤولة', 'أول استجابة (ساعة)'], ...data.reasonStats.map((r) => [r.reason, r.tickets, r.open, r.closed, r.closedRate ?? '', r.stores, r.topStore ? `${r.topStore} (${r.topStoreCount})` : '', r.topParty || '', r.avgFirstResponseHours ?? ''])];
          void exportXlsx(`report-${new Date().toISOString().slice(0, 10)}.xlsx`, 'التقرير', ['البنود', 'القيم'], rows);
        }}><Table2 size={16} /> تصدير Excel</button>}
        <button className="button button-outline" onClick={() => printPage('تقرير التقييمات')}><Printer size={16} /> طباعة / PDF</button>
      </div> : undefined} />
      <Panel title="قراءة المصدر" subtitle="قراءة مباشرة دون تغيير الملف أو قاعدة التشغيل.">
        <div className="report-controls"><span className="form-microcopy">آخر قراءة: {data?.sourceReadAt ? formatArabicDate(data.sourceReadAt, true) : '—'}</span><button className="button button-primary" disabled={loading} onClick={() => refresh()}><FileText size={16} /> تحديث القراءة</button></div>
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
      {data && (
        <>
          <Panel title="التقرير الأسبوعي (آخر 7 أيام)" subtitle="يُرسل تلقائياً لمديري الشركة والجودة والنظام صباح كل أحد.">
            <div className="perf-grid">
              <div className="perf-card"><strong><BellRing size={13} /> جديد</strong><span>{formatNumber(data.weekly.newThisWeek)}</span></div>
              <div className="perf-card"><strong><Check size={13} /> مغلق</strong><span>{formatNumber(data.weekly.closedThisWeek)}</span></div>
              <div className="perf-card"><strong><ClipboardList size={13} /> مفتوح</strong><span>{formatNumber(data.weekly.open)}</span></div>
              <div className="perf-card"><strong><AlertOctagon size={13} /> متأخر</strong><span>{formatNumber(data.weekly.overdueOpen)}</span></div>
              <div className="perf-card"><strong><Clock3 size={13} /> بانتظار رد التاجر</strong><span>{formatNumber(data.weekly.merchantWait)}</span></div>
              <div className="perf-card"><strong><AlertTriangle size={13} /> يفكّر يوقف</strong><span>{formatNumber(data.weekly.merchantAtRisk)}</span></div>
            </div>
            <div className="dashboard-columns">
              <div><h4 className="panel-subtitle">أكثر متابعة هذا الأسبوع</h4>{data.weekly.contactedByWeek.length ? <div className="report-breakdown">{data.weekly.contactedByWeek.map((item) => <div key={item.name}><span>{item.name}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <p className="form-microcopy">ما فيش متابعات مغلقة هذا الأسبوع بعد.</p>}</div>
              <div><h4 className="panel-subtitle">أكثر أسباب عدم الرضا</h4>{data.weekly.topReasons.length ? <div className="report-breakdown">{data.weekly.topReasons.map((item) => <div key={item.label}><span>{item.label}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <p className="form-microcopy">ما فيش أسباب مسجلة.</p>}</div>
            </div>
          </Panel>
          <Panel title="إحصائيات أسباب المشاكل" subtitle="لكل سبب: عدد التذاكر والمتاجر المتأثرة، والجهة المسؤولة، وسرعة أول استجابة.">
            {data.reasonStats.length ? (
              <div className="table-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>السبب</th><th>التذاكر</th><th>مفتوحة</th><th>نسبة الإغلاق</th><th>المتاجر</th><th>أكثر متجر</th><th>الجهة</th><th>أول استجابة</th></tr></thead><tbody>
                {data.reasonStats.map((row) => <tr key={row.reason}>
                  <td><strong>{row.reason}</strong></td>
                  <td>{formatNumber(row.tickets)}</td>
                  <td>{row.open ? <StatusBadge value={`${formatNumber(row.open)} مفتوحة`} /> : '—'}</td>
                  <td><span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span className="rate-bar"><i style={{ width: `${row.closedRate ?? 0}%` }} /></span>{row.closedRate ?? 0}%</span></td>
                  <td>{formatNumber(row.stores)}</td>
                  <td>{row.topStore ? <>{row.topStore} <small>· {formatNumber(row.topStoreCount)}</small></> : '—'}</td>
                  <td>{row.topParty || '—'}</td>
                  <td>{row.avgFirstResponseHours === null ? '—' : `${formatNumber(row.avgFirstResponseHours)} س`}</td>
                </tr>)}
              </tbody></table></div></div>
            ) : <EmptyState icon={<BarChart3 size={22} />} title="ما فيش أسباب مسجلة" description="تظهر بعد ما الموظفة تحدد سبب عدم الرضا في التذاكر." />}
          </Panel>
          <Panel title="أسباب إغلاق التذاكر" subtitle={`مُحددة من ${formatNumber(data.closureCoverage.withReason)} من ${formatNumber(data.closureCoverage.closed)} تذكرة مغلقة`}>
            {data.closureBreakdown.length ? <div className="report-breakdown">{data.closureBreakdown.map((item) => <div key={item.label}><span>{item.label}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <EmptyState icon={<Check size={22} />} title="لا توجد تذاكر مغلقة" description="يظهر السبب بعد إغلاق أول تذكرة." />}
          </Panel>
        </>
      )}
      {data && <Panel title="المتاجر المتكررة خلال 30 يوماً" subtitle="يعتمد على العمود I عندما يكون متاحاً، وإلا على تواريخ المصدر.">
        {data.repeatedStores.length ? <div className="report-breakdown">{data.repeatedStores.map((item) => <div key={item.store}><span>{item.store}</span><strong>{formatNumber(item.count)}</strong></div>)}</div> : <EmptyState icon={<AlertTriangle size={22} />} title="لا يوجد تكرار مسجل" description="لا نضيف قيماً تقديرية عند غياب بيانات المصدر." />}
      </Panel>}
      {can('widget_quality_report') && <QualityReportPanel token={session?.access_token} />}
      <Panel title="حدود التقرير" className="report-preview">
        <div className="report-indicator-grid"><div><Clock3 size={19} /><strong>مهلة 24 ساعة</strong><span>وقت الوصول التاريخي غير متاح لكل السجلات القديمة.</span></div><div><Phone size={19} /><strong>محاولات الاتصال</strong><span>تحتاج إلى تهيئة قاعدة التشغيل قبل إظهار سجلها.</span></div><div><AlertTriangle size={19} /><strong>التكرار والتصعيد</strong><span>أرقام التذاكر المكررة مستبعدة للمراجعة.</span></div><div><ShieldCheck size={19} /><strong>لا كتابة</strong><span>هذا التقرير قراءة فقط، ولا يغيّر الشيت.</span></div></div>
      </Panel>
    </div>
  );
}

interface PerformanceRow {
  userId: string; fullName: string; role: SystemRole; isActive: boolean;
  attempts: number; answered: number; answeredRate: number | null; ticketsTouched: number;
  avgFirstResponseHours: number | null; assignedOpen: number; assignedOverdue: number; assignedTotal: number;
}
interface PerformanceData {
  items: PerformanceRow[];
  summary: { totalAttempts: number; totalAnswered: number; answeredRate: number | null; activeAgents: number; openTickets: number; overdueTickets: number };
}

export function PerformancePage() {
  const { session } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<PerformanceData>('/api/performance', session?.access_token);
  const items = data?.items || [];
  const summary = data?.summary;
  const exportRows = () => void exportXlsx(`performance-${new Date().toISOString().slice(0, 10)}.xlsx`, 'البيانات',
    ['الموظف', 'الدور', 'المحاولات', 'تم الرد', 'نسبة الرد', 'تذاكر تم العمل عليها', 'متوسط أول استجابة (ساعة)', 'مفتوحة مسندة', 'متأخرة مسندة'],
    items.map((row) => [row.fullName, roleLabels[row.role], row.attempts, row.answered, row.answeredRate === null ? '' : `${row.answeredRate}%`, row.ticketsTouched, row.avgFirstResponseHours ?? '', row.assignedOpen, row.assignedOverdue]));
  return (
    <div className="page-stack">
      <div className="print-only"><h2>لوحة أداء الفريق</h2><small>تاريخ الطباعة: {formatArabicDate(new Date().toISOString(), true)}</small></div>
      <PageHeading eyebrow="أداء الفريق" title="لوحة الأداء" description="أداء كل حساب من محاولات الاتصال المسجلة والإسنادات، مبنياً على بيانات التشغيل لا على تقديرات." action={<div className="filter-chips">
        <button className="button button-outline" onClick={() => refresh()}><RefreshCw size={16} /> تحديث</button>
        {can('act_export') && <button className="button button-outline" disabled={!items.length} onClick={exportRows}><Table2 size={16} /> تصدير Excel</button>}
        <button className="button button-outline" disabled={!items.length} onClick={() => printPage('لوحة الأداء')}><Printer size={16} /> طباعة / PDF</button>
      </div>} />
      {loading ? <Panel><LoadingState label="جاري حساب الأداء" /></Panel> : error ? <ServiceUnavailable error={error} subject="لوحة الأداء" /> : !data ? null : (
        <>
          <div className="perf-grid">
            <div className="perf-card"><strong><PhoneCall size={13} /> إجمالي المحاولات</strong><span>{formatNumber(summary?.totalAttempts || 0)}</span></div>
            <div className="perf-card"><strong><Check size={13} /> محاولات تم الرد عليها</strong><span>{formatNumber(summary?.totalAnswered || 0)}</span></div>
            <div className="perf-card"><strong><Gauge size={13} /> نسبة الرد</strong><span>{summary?.answeredRate === null ? '—' : `${summary?.answeredRate ?? 0}%`}</span></div>
            <div className="perf-card"><strong><Users size={13} /> موظفون نشطون</strong><span>{formatNumber(summary?.activeAgents || 0)}</span></div>
            <div className="perf-card"><strong><ClipboardList size={13} /> تذاكر مفتوحة</strong><span>{formatNumber(summary?.openTickets || 0)}</span></div>
            <div className="perf-card"><strong><AlertOctagon size={13} /> متأخرة</strong><span>{formatNumber(summary?.overdueTickets || 0)}</span></div>
          </div>
          {items.length ? (
            <div className="table-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>الموظف</th><th>الدور</th><th>المحاولات</th><th>تم الرد</th><th>نسبة الرد</th><th>تذاكر</th><th>متوسط أول استجابة</th><th>مسند له</th><th>متأخرة</th></tr></thead><tbody>
              {items.map((row) => <tr key={row.userId}>
                <td><strong>{row.fullName}</strong>{!row.isActive && <small> · معطل</small>}</td>
                <td>{roleLabels[row.role]}</td>
                <td>{formatNumber(row.attempts)}</td>
                <td>{formatNumber(row.answered)}</td>
                <td>{row.answeredRate === null ? '—' : <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}><span className="rate-bar"><i style={{ width: `${row.answeredRate}%` }} /></span>{row.answeredRate}%</span>}</td>
                <td>{formatNumber(row.ticketsTouched)}</td>
                <td>{row.avgFirstResponseHours === null ? '—' : `${formatNumber(row.avgFirstResponseHours)} س`}</td>
                <td>{formatNumber(row.assignedOpen)} / {formatNumber(row.assignedTotal)}</td>
                <td>{row.assignedOverdue ? <StatusBadge value={`${formatNumber(row.assignedOverdue)} متأخرة`} /> : '—'}</td>
              </tr>)}
            </tbody></table></div></div>
          ) : <div className="panel"><EmptyState icon={<Gauge size={24} />} title="ما فيش بيانات أداء بعد" description="تظهر هنا بعد تسجيل أول محاولات اتصال أو إسناد تذاكر." /></div>}
        </>
      )}
    </div>
  );
}

function QualityReportPanel({ token }: { token?: string }) {
  const { data, error, loading } = useRefreshable<{ items: Array<{ store: string; total: number; open: number; overdue: number; contactRate: number | null; avgFirstResponseHours: number | null; topReason: string | null; topParty: string | null }>; summary: { stores: number; overdue: number; avgFirstResponseHours: number | null } }>('/api/quality', token);
  return (
    <Panel title="جودة البيانات حسب المتجر" subtitle="المتأخر أولاً، مع نسبة الاتصال ومتوسط أول استجابة (ساعة).">
      {loading ? <LoadingState label="جاري حساب جودة المتاجر" /> : error ? <ServiceUnavailable error={error} subject="تقرير الجودة" /> : data?.items.length ? (
        <>
          <div className="form-microcopy" style={{ marginBottom: 8 }}>المتاجر: {formatNumber(data.summary.stores)} · متأخرة: {formatNumber(data.summary.overdue)}{data.summary.avgFirstResponseHours !== null ? ` · متوسط أول استجابة ${formatNumber(data.summary.avgFirstResponseHours)} س` : ''}</div>
          <div className="table-panel"><div className="table-scroll"><table className="data-table"><thead><tr><th>المتجر</th><th>التقييمات</th><th>مفتوحة</th><th>متأخرة</th><th>نسبة الاتصال</th><th>أول استجابة (س)</th><th>أكثر سبب</th><th>الجهة</th></tr></thead><tbody>
            {data.items.slice(0, 15).map((row) => <tr key={row.store}><td><strong>{row.store}</strong></td><td>{formatNumber(row.total)}</td><td>{formatNumber(row.open)}</td><td>{row.overdue ? <StatusBadge value={`${formatNumber(row.overdue)} متأخرة`} /> : '—'}</td><td>{row.contactRate === null ? '—' : `${row.contactRate}%`}</td><td>{row.avgFirstResponseHours ?? '—'}</td><td>{row.topReason || '—'}</td><td>{row.topParty || '—'}</td></tr>)}
          </tbody></table></div></div>
          {can('act_export') && <div className="form-actions"><button className="button button-small button-outline" onClick={() => void exportXlsx(`stores-quality-${new Date().toISOString().slice(0, 10)}.xlsx`, 'المتاجر', ['المتجر', 'التقييمات', 'مفتوحة', 'متأخرة', 'نسبة الاتصال', 'أول استجابة (س)', 'أكثر سبب', 'الجهة'], data.items.map((row) => [row.store, row.total, row.open, row.overdue, row.contactRate, row.avgFirstResponseHours, row.topReason, row.topParty]))}><Table2 size={14} /> تصدير المتاجر</button></div>}
        </>
      ) : <EmptyState icon={<BarChart3 size={22} />} title="لا توجد بيانات متاجر" description="تظهر بعد قراءة المصدر." />}
    </Panel>
  );
}

export function AuditPage() {
  const { session } = useAuth();
  const { data, error, loading, refresh } = useRefreshable<{ items: AuditEvent[]; columnPermissionAuditAvailable?: boolean }>('/api/audit?limit=100', session?.access_token);
  return (
    <div className="page-stack">
      <PageHeading eyebrow="تتبع العمليات" title="سجل التدقيق" description="سجل قراءة فقط؛ لا يوجد في النظام مسار لتعديل أحداث التدقيق أو حذفها." action={<button className="button button-outline" onClick={() => refresh()}><RefreshCw size={16} /> تحديث</button>} />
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
  const [showDeleted, setShowDeleted] = useState(false);
  const { data, error, loading, refresh } = useRefreshable<{ items: UserProfile[]; telegramConfigured?: boolean }>(showDeleted ? '/api/users?includeDeleted=1' : '/api/users', session?.access_token);
  const [telegramDraft, setTelegramDraft] = useState<Record<string, string>>({});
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
  const [editUser, setEditUser] = useState<UserProfile | null>(null);
  const [accessUser, setAccessUser] = useState<UserProfile | null>(null);

  async function signOutUser(user: UserProfile) {
    if (!window.confirm(`إنهاء كل جلسات «${user.fullName}»؟`)) return;
    setPendingId(user.userId); setNotice(''); setFormError('');
    try {
      const result = await apiFetch<{ message: string }>('/api/auth/signout-all', session?.access_token, { method: 'POST', body: JSON.stringify({ userId: user.userId }) });
      setNotice(result.message);
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'تعذر إنهاء جلسات الحساب.'); }
    finally { setPendingId(''); }
  }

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

  async function deleteUser(user: UserProfile) {
    if (!window.confirm(`حذف حساب «${user.fullName}» نهائياً من الاستخدام؟ سيتوقف الدخول فوراً، وتُلغى صلاحياته وإسناداته، ويتحرر البريد.`)) return;
    setPendingId(user.userId); setNotice(''); setFormError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/users/${encodeURIComponent(user.userId)}`, session?.access_token, { method: 'DELETE' });
      setNotice(result.message); refresh();
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'تعذر حذف الحساب.'); }
    finally { setPendingId(''); }
  }

  async function restoreUser(user: UserProfile) {
    const email = window.prompt(`استعادة «${user.fullName}». أدخل البريد الإلكتروني الجديد للحساب:`, '');
    if (!email || !email.trim()) return;
    setPendingId(user.userId); setNotice(''); setFormError('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/users/${encodeURIComponent(user.userId)}/restore`, session?.access_token, { method: 'POST', body: JSON.stringify({ email: email.trim() }) });
      setNotice(result.message); refresh();
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'تعذر استعادة الحساب.'); }
    finally { setPendingId(''); }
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

  async function saveTelegram(user: UserProfile) {
    const value = (telegramDraft[user.userId] ?? user.telegramChatId ?? '').trim();
    setPendingId(user.userId); setNotice(''); setFormError('');
    try {
      await apiFetch(`/api/users/${encodeURIComponent(user.userId)}`, session?.access_token, { method: 'PATCH', body: JSON.stringify({ telegramChatId: value || null }) });
      setNotice(value ? `تم ربط تيليجرام للحساب ${user.fullName}.` : `تم إلغاء ربط تيليجرام للحساب ${user.fullName}.`);
      refresh();
    } catch (reason) { setFormError(reason instanceof Error ? reason.message : 'تعذر حفظ معرّف تيليجرام.'); }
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
      <PageHeading eyebrow="إدارة الوصول" title="الحسابات والصلاحيات" description="أنشئ حسابات، وعدّل اسم وبريد وكلمة مرور أي حساب، واجمع صلاحياته في مجموعات جاهزة." action={<span className="role-count"><Users size={16} /> {data ? formatNumber(data.items.length) : '—'} حساب</span>} />
      <Notice title="حماية الحسابات" tone="info"><span>لا يوجد تسجيل عام. كلمة المرور لا تُحفظ في سجل التدقيق، والمستخدم يغيّر كلمة المرور عند أول دخول.</span></Notice>
      <Notice title="ربط تيليجرام" tone="info"><span>لتفعيل إشعارات تيليجرام: أنشئ بوتاً من @BotFather وخذ رمزه، وكل مستخدم يفتح @userinfobot ليأخذ معرّف الدردشة، ثم أدخله بجانب اسمه هنا. اختبار الرمز ومعرّف الدردشة يتطلب رمز البوت على الخادم{data?.telegramConfigured === false ? ' (غير مهيأ حالياً)' : ''}.</span></Notice>
      {formError && <Notice title="تعذر إكمال العملية" tone="danger">{formError}</Notice>}
      {notice && <Notice title="تم" tone="success">{notice}</Notice>}
      {editUser && <AccountEditModal user={editUser} isSelf={editUser.userId === profile?.userId} token={session?.access_token} onClose={() => setEditUser(null)} onSaved={(message) => { setNotice(message); refresh(); }} />}
      {accessUser && <UserAccessModal userId={accessUser.userId} fullName={accessUser.fullName} role={accessUser.role} token={session?.access_token} onClose={() => setAccessUser(null)} onSaved={(message) => { setNotice(message); refresh(); }} />}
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
          <div className="toggle-row toggle-row-card users-filter-row"><span>عرض الحسابات المحذوفة</span><ToggleSwitch checked={showDeleted} onChange={setShowDeleted} label="عرض الحسابات المحذوفة" /></div>
          {loading ? <LoadingState label="جاري تحميل الحسابات" /> : error ? <ServiceUnavailable error={error} subject="إدارة الحسابات" /> : data?.items.length ? (
            <div className="user-list">
              {data.items.map((user) => user.deletedAt ? <article className="user-row user-row-deleted" key={user.userId}>
                <span className="user-avatar user-avatar-large"><UserRound size={18} /></span>
                <div className="user-row-main"><strong>{user.fullName}</strong><div className="user-row-tags"><StatusBadge value="محذوف" tone="danger" /></div></div>
                <button className="button button-small button-primary" disabled={pendingId === user.userId} onClick={() => void restoreUser(user)}>استعادة</button>
              </article> : <article className="user-row" key={user.userId}>
                <span className="user-avatar user-avatar-large"><UserRound size={18} /></span>
                <div className="user-row-main"><strong>{user.fullName}</strong><small dir="ltr">{user.email}</small><div className="user-row-tags"><StatusBadge value={roleLabels[user.role]} /><StatusBadge value={user.isActive ? 'نشط' : 'معطل'} />{user.telegramChatId && <StatusBadge value="تيليجرام مرتبط" />}</div>
                  <div className="telegram-row"><input dir="ltr" inputMode="numeric" className="priority-select mono-value" placeholder="معرّف دردشة تيليجرام" aria-label="معرّف دردشة تيليجرام" value={telegramDraft[user.userId] ?? user.telegramChatId ?? ''} onChange={(event) => setTelegramDraft((current) => ({ ...current, [user.userId]: event.target.value }))} maxLength={21} /><button className="button button-small button-outline" disabled={pendingId === user.userId} onClick={() => void saveTelegram(user)}>حفظ تيليجرام</button></div>
                </div>
                <div className="user-row-actions">
                  <button className="button button-small button-outline" onClick={() => setEditUser(user)}><Pencil size={13} /> تعديل</button>
                  {user.role !== 'system_admin' && <button className="button button-small button-outline" onClick={() => setAccessUser(user)}><KeySquare size={13} /> الصلاحيات</button>}
                  <button className={`button button-small ${user.isActive ? 'button-outline' : 'button-primary'}`} disabled={pendingId === user.userId || user.role === 'system_admin' || user.userId === profile?.userId} onClick={() => void toggleActive(user)}>{pendingId === user.userId ? '…' : user.isActive ? 'تعطيل' : 'تفعيل'}</button>
                  <details className="row-menu">
                    <summary className="button button-small button-outline" aria-label={`إجراءات أخرى لـ ${user.fullName}`}>⋯</summary>
                    <div className="row-menu-list">
                      {user.role !== 'system_admin' && <button type="button" onClick={(event) => { (event.currentTarget.closest('details') as HTMLDetailsElement).open = false; setSelectedPermissionUserId((current) => current === user.userId ? '' : user.userId); }}>{selectedPermissionUserId === user.userId ? 'إخفاء أعمدة الكتابة' : 'منح الكتابة لكل عمود'}</button>}
                      {user.isActive && <button type="button" disabled={pendingId === user.userId} onClick={(event) => { (event.currentTarget.closest('details') as HTMLDetailsElement).open = false; void signOutUser(user); }}><LogOut size={13} /> إنهاء جلسات الأجهزة</button>}
                    </div>
                  </details>
                  <button className="button button-small button-danger-outline" title="حذف الحساب" disabled={pendingId === user.userId || user.userId === profile?.userId || (user.role === 'system_admin')} onClick={() => void deleteUser(user)}><Trash2 size={13} /> حذف</button>
                </div>
              </article>)}
            </div>
          ) : <EmptyState icon={<Users size={22} />} title="لا توجد حسابات ظاهرة" description="يظهر الحساب بعد توصيل قاعدة التشغيل." />}
          {selectedPermissionUserId && <div className="column-permissions-panel">
            <h3>منح الكتابة لكل عمود</h3>
            <p className="form-microcopy">الحساب المحدد: {data?.items.find((user) => user.userId === selectedPermissionUserId)?.fullName || '—'}. الخلايا ذات الصيغ تبقى محمية دائماً.</p>
            {permissionError && <Notice title="تعذر تحديث صلاحيات الأعمدة" tone="danger">{permissionError}</Notice>}
            {permissionLoading ? <LoadingState label="جاري تحميل المنح" /> : permissionData ? permissionData.implicit ? <Notice title="صلاحية ضمنية" tone="info">هذا الحساب مدير نظام؛ صلاحياته لا تُدار بمنح منفصلة.</Notice> : <div className="column-permission-grid">
              {permissionData.columns.map((item) => <label className="column-permission-item" key={item.column}>
                <ToggleSwitch checked={item.granted} disabled={Boolean(permissionBusyColumn)} onChange={(value) => void toggleColumnGrant(item.column, value)} label={`كتابة العمود ${item.column}`} />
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
  const { signOut } = useAuth();
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutMessage, setSignOutMessage] = useState('');

  async function signOutAllDevices() {
    if (!window.confirm('إنهاء جميع الجلسات على كل الأجهزة؟ ستحتاج لتسجيل الدخول من جديد.')) return;
    setSignOutBusy(true); setSignOutMessage('');
    try {
      await apiFetch('/api/auth/signout-all', session?.access_token, { method: 'POST', body: '{}' });
      await signOut();
    } catch (reason) {
      setSignOutMessage(reason instanceof Error ? reason.message : 'تعذر إنهاء الجلسات.');
    } finally { setSignOutBusy(false); }
  }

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
      <PageHeading eyebrow="إعدادات التشغيل" title="المصدر والأمان" description="حالة الربط كما يراها الخادم. لا تظهر مفاتيح أو رموز في هذه الشاشة." action={<button className="button button-outline" onClick={() => refresh()}><RefreshCw size={16} /> تحديث الحالة</button>} />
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
        <Panel title="حماية الدخول" subtitle="تنبيه عند الدخول من جهاز جديد وإمكانية إنهاء كل الجلسات.">
          <div className="setting-info-box"><strong>تنبيه الأجهزة الجديدة</strong><p>عند تسجيل الدخول من جهاز جديد يصلك إشعار في صفحة الإشعارات، ويصل تنبيه لمدير النظام أيضاً.</p></div>
          {signOutMessage && <Notice title="تعذر تنفيذ الطلب" tone="danger">{signOutMessage}</Notice>}
          <div className="form-actions"><button className="button button-outline button-danger-outline" disabled={signOutBusy} onClick={() => void signOutAllDevices()}><LogOut size={15} /> {signOutBusy ? 'جاري الإنفاذ…' : 'تسجيل الخروج من كل الأجهزة'}</button></div>
        </Panel>
        <KpiTargetsPanel token={session?.access_token} />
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
    write_conflict: 'تعارض في بيانات المتابعة', followup_overdue: 'تجاوز مهلة 24 ساعة', write_pending: 'تحديث بانتظار الإرسال',
    call_exhausted: 'استنفاد المحاولات الثلاث', callback_due: 'موعد إعادة الاتصال', assignment: 'إسناد تذكرة', manual: 'رسالة من الإدارة', call_update: 'تحديث اتصال', daily_digest: 'ملخص اليوم', daily_brief: 'مهامك لليوم', weekly_report: 'التقرير الأسبوعي', sheet_edit_detected: 'تعديل يدوي في الشيت', login_alert: 'دخول جديد', note_added: 'ملاحظة داخلية', priority_changed: 'تغيير أولوية',
  };
  return labels[value] || 'تنبيه متابعة';
}
function callLabel(value: string) {
  return callOutcomeLabels[value] || value;
}
function auditLabel(value: string) {
  const labels: Record<string, string> = {
    user_created: 'إنشاء حساب', user_disabled: 'تعطيل حساب', user_role_changed: 'تغيير دور',
    column_permission_granted: 'منح صلاحية عمود', column_permission_revoked: 'سحب صلاحية عمود', call_logged: 'تسجيل اتصال', assignment_changed: 'إسناد/إلغاء إسناد',
    followup_updated: 'تحديث متابعة', write_queued: 'إضافة تحديث معلّق', write_succeeded: 'نجاح كتابة', backup_restored: 'استرجاع نسخة احتياطية',
    write_failed: 'فشل كتابة', write_conflict: 'تعارض كتابة', sync_started: 'بدء مزامنة', sync_succeeded: 'نجاح مزامنة',
    sync_failed: 'فشل مزامنة', notification_created: 'إنشاء تنبيه', setting_changed: 'تغيير إعداد', other: 'عملية أخرى',
    note_added: 'إضافة ملاحظة', note_deleted: 'حذف ملاحظة', priority_changed: 'تغيير أولوية', login_alert: 'دخول جديد', signout_all: 'خروج من كل الأجهزة', notifications_archived: 'أرشفة إشعارات قديمة', password_change_completed: 'تغيير كلمة المرور', user_deleted: 'حذف حساب', user_updated: 'تعديل بيانات حساب', user_email_changed: 'تغيير بريد الحساب', user_password_reset: 'إعادة تعيين كلمة المرور', permission_group_created: 'إنشاء مجموعة صلاحيات', permission_group_updated: 'تعديل مجموعة صلاحيات', permission_group_deleted: 'حذف مجموعة صلاحيات', user_permissions_changed: 'تغيير صلاحيات حساب', feature_toggled: 'تشغيل/إيقاف مكون',
  };
  return labels[value] || value;
}


const KPI_TARGET_FIELDS: Array<{ key: 'reachRate' | 'slaOnTime' | 'firstTouch' | 'firstTouchResolution' | 'qualityClosure'; label: string; hint: string }> = [
  { key: 'reachRate', label: 'نسبة الوصول للتاجر', hint: 'تم الرد ÷ مجموع المحاولات' },
  { key: 'slaOnTime', label: 'الإغلاق قبل المهلة', hint: 'من التذاكر اللي أغلقت' },
  { key: 'firstTouch', label: 'الاستلام خلال 24 ساعة', hint: 'من تاريخ التقييم لأول عمل على التذكرة' },
  { key: 'firstTouchResolution', label: 'الحل من أول لمسة', hint: 'إغلاق خلال محاولتين بدون انتظار التاجر' },
  { key: 'qualityClosure', label: 'إغلاق سليم', hint: 'المشكلة انتهت والرضا مسجّل' },
];

/** System admin only: daily KPI targets used by the quality score on «إنجازاتي». */
function KpiTargetsPanel({ token }: { token?: string }) {
  const { can } = useAuth();
  const canEdit = can('page_settings');
  const { data, error, loading, refresh } = useRefreshable<{ targets: Record<string, number>; updatedAt: string | null }>('/api/kpi/settings', token);
  const [draft, setDraft] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  useEffect(() => { if (data?.targets) setDraft({ ...data.targets }); }, [data]);
  async function save() {
    setBusy(true); setMessage(''); setSaveError('');
    try {
      await apiFetch('/api/kpi/settings', token, { method: 'PUT', body: JSON.stringify({ targets: draft }) });
      setMessage('تم حفظ أهداف المؤشرات.');
      refresh(true);
    } catch (reason) {
      setSaveError(reason instanceof ApiError ? reason.message : 'تعذر حفظ الأهداف.');
    } finally { setBusy(false); }
  }
  return (
    <Panel title="أهداف مؤشرات جودة الدعم" subtitle="تُستخدم في درجة الجودة اليومية داخل صفحة «إنجازاتي». القيمة نسبة مئوية من 0 إلى 100.">
      {loading && !data ? <LoadingState label="جاري تحميل الأهداف" /> : error ? <ServiceUnavailable error={error} subject="أهداف المؤشرات" /> : data ? (
        <>
          <div className="form-grid">
            {KPI_TARGET_FIELDS.map((field) => (
              <FormField key={field.key} label={field.label} hint={field.hint}>
                <input type="number" min={0} max={100} step={1} value={draft[field.key] ?? ''} disabled={!canEdit || busy}
                  onChange={(event) => setDraft((current) => ({ ...current, [field.key]: Number(event.target.value) }))} />
              </FormField>
            ))}
          </div>
          {canEdit ? (
            <div className="form-actions"><button type="button" className="button button-primary button-small" disabled={busy} onClick={() => void save()}>{busy ? 'جاري الحفظ…' : 'حفظ الأهداف'}</button>
              {data.updatedAt && <span className="form-microcopy">آخر تعديل: {formatArabicDate(data.updatedAt, true)}</span>}</div>
          ) : <p className="form-microcopy">العرض فقط؛ التعديل متاح لمدير النظام.</p>}
          {message && <Notice title="تم" tone="success">{message}</Notice>}
          {saveError && <Notice title="تعذر الحفظ" tone="danger">{saveError}</Notice>}
        </>
      ) : null}
    </Panel>
  );
}
