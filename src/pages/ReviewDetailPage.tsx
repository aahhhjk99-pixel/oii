import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Check, Clock3, FileText, History, LoaderCircle, Phone, ShieldAlert, Star } from 'lucide-react';
import { EmptyState, FormField, LoadingState, Notice, PageHeading, Panel, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatArabicDate } from '../lib/api';
import { SHEET_LISTS } from '../data/sheetLists';
import type { CallAttempt, Review } from '../types';

interface ReviewDetailResponse {
  review: Review;
  calls: CallAttempt[];
  duplicateTicket: boolean;
}
interface ScriptResponse {
  title: string;
  beforeCall: string;
  stages: Array<{ title: string; merchantText: string; employeeNote: string; sheetFields: string }>;
  rules: Array<{ title: string; text: string }>;
  source: string;
}

type FollowupForm = {
  contactedAt: string;
  connectionStatus: string;
  dissatisfactionReason: string;
  responsibleParty: string;
  issueOngoing: string;
  actionTaken: string;
  satisfaction: string;
  traderStatus: string;
  traderNotes: string;
  followupStatus: string;
  contactedBy: string;
};

const baseForm: FollowupForm = {
  contactedAt: '', connectionStatus: '', dissatisfactionReason: '', responsibleParty: '',
  issueOngoing: '', actionTaken: '', satisfaction: '', traderStatus: '', traderNotes: '',
  followupStatus: '', contactedBy: '',
};

export function ReviewDetailPage() {
  const { ticketNumber = '' } = useParams();
  const { session, profile } = useAuth();
  const navigate = useNavigate();
  const [detail, setDetail] = useState<ReviewDetailResponse | null>(null);
  const [script, setScript] = useState<ScriptResponse | null>(null);
  const [form, setForm] = useState<FollowupForm>(baseForm);
  const [callOutcome, setCallOutcome] = useState('no_answer');
  const [callNotes, setCallNotes] = useState('');
  const [callbackAt, setCallbackAt] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void Promise.all([
      apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token),
      apiFetch<ScriptResponse>('/api/call-script', session?.access_token).catch(() => null),
    ]).then(([response, callScript]) => {
      if (!alive) return;
      setDetail(response);
      setScript(callScript);
      setForm({
        contactedAt: response.review.contactedAt || '',
        connectionStatus: response.review.connectionStatus || '',
        dissatisfactionReason: response.review.dissatisfactionReason || '',
        responsibleParty: response.review.responsibleParty || '',
        issueOngoing: response.review.issueOngoing || '',
        actionTaken: response.review.actionTaken || '',
        satisfaction: response.review.satisfaction || '',
        traderStatus: response.review.traderStatus || '',
        traderNotes: response.review.traderNotes || '',
        followupStatus: response.review.followupStatus || '',
        contactedBy: response.review.contactedBy || '',
      });
      setError(null);
    }).catch((reason) => {
      if (!alive) return;
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر تحميل تفاصيل التقييم.', 0));
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [ticketNumber, session?.access_token]);

  function update<K extends keyof FollowupForm>(key: K, value: FollowupForm[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function saveFollowup(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    setBusy(true);
    setSuccess('');
    setError(null);
    const changes: Record<string, string> = {};
    const mapping: Array<[keyof FollowupForm, keyof Review]> = [
      ['contactedAt', 'contactedAt'], ['connectionStatus', 'connectionStatus'],
      ['dissatisfactionReason', 'dissatisfactionReason'], ['responsibleParty', 'responsibleParty'],
      ['issueOngoing', 'issueOngoing'], ['actionTaken', 'actionTaken'], ['satisfaction', 'satisfaction'],
      ['traderStatus', 'traderStatus'], ['traderNotes', 'traderNotes'],
      ['followupStatus', 'followupStatus'], ['contactedBy', 'contactedBy'],
    ];
    for (const [field, reviewField] of mapping) {
      const next = form[field];
      const previous = detail.review[reviewField] as string | null;
      if (next !== (previous || '')) changes[field] = next;
    }
    if (Object.keys(changes).length === 0) {
      setSuccess('ما فيش تغييرات جديدة للحفظ.');
      setBusy(false);
      return;
    }
    try {
      const result = await apiFetch<{ status: string; message: string }>(
        `/api/reviews/${encodeURIComponent(ticketNumber)}/updates`, session?.access_token,
        { method: 'POST', body: JSON.stringify({ requestId: crypto.randomUUID(), changes }) },
      );
      setSuccess(result.message || 'تم حفظ التحديث.');
      const fresh = await apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token);
      setDetail(fresh);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر حفظ التحديث.', 0));
    } finally {
      setBusy(false);
    }
  }

  async function recordAttempt(event: FormEvent) {
    event.preventDefault();
    if (!detail) return;
    setBusy(true);
    setSuccess('');
    setError(null);
    try {
      const result = await apiFetch<{ message: string }>(`/api/reviews/${encodeURIComponent(ticketNumber)}/calls`, session?.access_token, {
        method: 'POST',
        body: JSON.stringify({
          outcome: callOutcome,
          notes: callNotes,
          callbackAt: callbackAt ? new Date(callbackAt).toISOString() : null,
          attemptedAt: new Date().toISOString(),
          requestId: crypto.randomUUID(),
        }),
      });
      setSuccess(result.message || 'تم تسجيل المحاولة.');
      setCallNotes('');
      const fresh = await apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token);
      setDetail(fresh);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر تسجيل الاتصال.', 0));
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <div className="page-stack"><LoadingState label="جاري تحميل تفاصيل التقييم" /></div>;
  if (error && !detail) return (
    <div className="page-stack">
      <Link to="/reviews" className="back-link"><ArrowRight size={16} /> العودة للتقييمات</Link>
      <Notice title={error.code === 'duplicate_ticket_number' ? 'رقم التذكرة غير فريد' : 'تعذر فتح التقييم'} tone="danger">{error.message}</Notice>
      <div className="panel"><EmptyState icon={<ShieldAlert size={25} />} title="التحديث متوقف للحماية" description="لن نستخدم رقم الصف أو نخمن تذكرة بديلة عند وجود تعارض." /></div>
    </div>
  );
  if (!detail) return null;

  const review = detail.review;
  const editorAllowed = ['system_admin', 'review_agent', 'quality_manager'].includes(profile?.role || '');

  return (
    <div className="page-stack">
      <Link to="/reviews" className="back-link"><ArrowRight size={16} /> العودة إلى قائمة التقييمات</Link>
      <PageHeading
        eyebrow={`التذكرة ${review.ticketNumber}`}
        title={review.store || 'تفاصيل التقييم'}
        description={review.ticketSubject || review.category || 'متابعة تقييم سلبي'}
        action={<StatusBadge value={review.operationalStatus || review.followupStatus || 'جديد'} />}
      />
      {detail.duplicateTicket && <Notice title="التذكرة مكررة في المصدر" tone="danger">القراءة متاحة للمراجعة فقط؛ لن يُسمح بالتحديث أو الكتابة لهذه التذكرة.</Notice>}
      {error && <Notice title="تعذر إكمال الإجراء" tone="danger">{error.message}</Notice>}
      {success && <Notice title="تم تسجيل الإجراء" tone="success">{success}</Notice>}
      {review.slaState === 'unknown' && <Notice title="وقت الوصول التاريخي غير معروف" tone="info">يظهر موعد العمود J كما هو، ولا نفترض وقت وصول قديم غير موجود في الشيت.</Notice>}
      {review.slaState === 'overdue' && review.followupStatus !== 'مغلق' && <Notice title="المهلة متجاوزة" tone="danger">راجع الحالة وحدد خطوة متابعة. ستظل الأعمدة الأصلية A:J للعرض فقط.</Notice>}

      <div className="detail-grid">
        <div className="detail-main-column">
          <Panel title="بيانات التقييم الأصلية" subtitle="من Google Sheets · للعرض فقط">
            <div className="original-fields-grid">
              <ReadOnlyField label="رقم التذكرة" value={review.ticketNumber} mono />
              <ReadOnlyField label="كود الطلبية" value={review.orderCode} mono />
              <ReadOnlyField label="المتجر" value={review.store} />
              <ReadOnlyField label="التصنيف" value={review.category} />
              <ReadOnlyField label="موضوع التذكرة" value={review.ticketSubject} wide />
              <ReadOnlyField label="موظف الدعم" value={review.supportEmployee} />
              <ReadOnlyField label="تاريخ الإغلاق" value={formatArabicDate(review.closedAt)} />
              <ReadOnlyField label="التقييم" value={review.stars ? `${review.stars} من 5` : '—'} icon={<Star size={14} />} />
              <ReadOnlyField label="تقييمات سيئة خلال 30 يوماً" value={review.badReviews30Days === null ? '—' : String(review.badReviews30Days)} />
              <ReadOnlyField label="الاتصال قبل" value={formatArabicDate(review.contactBefore)} />
              <ReadOnlyField label="وقت أول ظهور بالتطبيق" value={formatArabicDate(review.firstSeenAt, true)} />
            </div>
          </Panel>

          <Panel title="تسجيل محاولة اتصال" subtitle="كل محاولة تُحفظ منفصلة في سجل الاتصالات">
            <form onSubmit={recordAttempt} className="form-grid">
              <FormField label="نتيجة المحاولة" required>
                <select value={callOutcome} onChange={(event) => setCallOutcome(event.target.value)}>
                  <option value="no_answer">لم يرد</option>
                  <option value="answered">تم الرد</option>
                  <option value="invalid_number">رقم غير صحيح</option>
                  <option value="callback_requested">طلب الاتصال لاحقاً</option>
                </select>
              </FormField>
              <FormField label="موعد إعادة الاتصال" hint="مطلوب عند عدم الرد أو طلب الاتصال لاحقاً.">
                <input type="datetime-local" value={callbackAt} onChange={(event) => setCallbackAt(event.target.value)} />
              </FormField>
              <FormField label="ملاحظات المحاولة" hint="لا تسجل وعداً بتعويض أو مبلغ." >
                <textarea rows={3} maxLength={1000} value={callNotes} onChange={(event) => setCallNotes(event.target.value)} placeholder="ملخص مختصر لما حدث…" />
              </FormField>
              <div className="form-actions"><button className="button button-primary" disabled={busy || !editorAllowed || detail.duplicateTicket}>{busy ? <LoaderCircle className="spin" size={16} /> : <Phone size={16} />} تسجيل المحاولة</button><span className="form-microcopy">الكتابة للشيت غير مفعّلة حالياً.</span></div>
            </form>
          </Panel>

          <Panel title="حقول المتابعة" subtitle="يمكن تعديل K:U فقط؛ تُرسل الخلايا المتغيرة بعد التحقق من التعارض.">
            {!editorAllowed && <Notice title="صلاحية قراءة فقط" tone="info">حسابك لا يملك صلاحية تعديل حقول المتابعة.</Notice>}
            {!detail.duplicateTicket && (
              <form onSubmit={saveFollowup} className="form-grid followup-form">
                <FormField label="تاريخ ووقت الاتصال"><input type="datetime-local" value={toLocalInput(form.contactedAt)} onChange={(event) => update('contactedAt', event.target.value ? new Date(event.target.value).toISOString() : '')} /></FormField>
                <ListSelect label="حالة الاتصال" value={form.connectionStatus} values={SHEET_LISTS.connectionStatus} onChange={(v) => update('connectionStatus', v)} />
                <ListSelect label="سبب عدم الرضا" value={form.dissatisfactionReason} values={SHEET_LISTS.dissatisfactionReason} onChange={(v) => update('dissatisfactionReason', v)} />
                <ListSelect label="الجهة المسؤولة" value={form.responsibleParty} values={SHEET_LISTS.responsibleParty} onChange={(v) => update('responsibleParty', v)} />
                <ListSelect label="هل المشكلة قائمة؟" value={form.issueOngoing} values={SHEET_LISTS.issueOngoing} onChange={(v) => update('issueOngoing', v)} />
                <ListSelect label="الإجراء المتخذ" value={form.actionTaken} values={SHEET_LISTS.actionTaken} onChange={(v) => update('actionTaken', v)} />
                <ListSelect label="الرضا بعد الاتصال" value={form.satisfaction} values={SHEET_LISTS.satisfaction} onChange={(v) => update('satisfaction', v)} />
                <ListSelect label="وضع التاجر" value={form.traderStatus} values={SHEET_LISTS.traderStatus} onChange={(v) => update('traderStatus', v)} />
                <ListSelect label="حالة المتابعة" value={form.followupStatus} values={SHEET_LISTS.followupStatus} onChange={(v) => update('followupStatus', v)} />
                <FormField label="الموظف الذي اتصل"><input value={form.contactedBy} onChange={(event) => update('contactedBy', event.target.value)} maxLength={160} /></FormField>
                <div className="form-field field-wide"><FormField label="ملاحظات التاجر بكلامه" hint="لا تُدخل بيانات مالية أو وعوداً غير مصرح بها."><textarea rows={4} value={form.traderNotes} onChange={(event) => update('traderNotes', event.target.value)} maxLength={3000} placeholder="اكتب الملاحظة كما قالها التاجر…" /></FormField></div>
                <div className="form-actions field-wide"><button type="submit" className="button button-primary" disabled={busy || !editorAllowed}>{busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />} حفظ التغييرات</button><span className="form-microcopy">لا يمكن حذف التقييم أو تعديل A:J.</span></div>
              </form>
            )}
          </Panel>
        </div>

        <aside className="detail-side-column">
          <Panel title={script?.title || 'سكربت الاتصال الأصلي'} subtitle="من صفحة «سكربت المكالمة» في الشيت">
            {script?.stages?.length ? (
              <div className="script-stages">
                <p className="script-intro">{script.beforeCall}</p>
                {script.stages.map((stage, index) => <details key={`${index}-${stage.title}`} open={index === 0}><summary><span className="script-step">{index + 1}</span><strong>{stage.title}</strong></summary><p>{stage.merchantText}</p><div className="script-stage-meta"><strong>ملاحظة للموظف:</strong> {stage.employeeNote}<br /><strong>شن تسجّل في الشيت:</strong> {stage.sheetFields}</div></details>)}
                <div className="script-rules"><strong>قواعد العمل</strong>{script.rules.map((rule) => <p key={rule.title}><b>{rule.title}:</b> {rule.text}</p>)}</div>
                <small className="script-source">المصدر: {script.source}</small>
              </div>
            ) : (
              <EmptyState icon={<FileText size={22} />} title="نص السكربت غير متاح بعد" description="سيظهر النص الأصلي كما هو بعد توصيل قراءة الشيت أو تضمينه من النسخة التي جرى فحصها." />
            )}
          </Panel>
          <Panel title="سجل المحاولات" subtitle="توثيق داخلي لا يُستبدل بآخر نتيجة في الشيت">
            {detail.calls.length ? (
              <div className="call-timeline">
                {detail.calls.map((attempt) => (
                  <div className="timeline-item" key={attempt.call_attempt_id}>
                    <span className="timeline-dot"><Phone size={13} /></span>
                    <div><strong>محاولة {attempt.attempt_number}: {attempt.outcome}</strong><small>{formatArabicDate(attempt.attempted_at, true)} · {attempt.performed_by_name || 'موظف'}</small>{attempt.notes && <p>{attempt.notes}</p>}</div>
                  </div>
                ))}
              </div>
            ) : <EmptyState icon={<History size={22} />} title="ما فيش محاولات مسجلة" description="ستظهر كل محاولة هنا بعد اتصال الخادم بقاعدة التشغيل." />}
          </Panel>
          <div className="privacy-card"><ShieldAlert size={18} /><p><strong>حماية المصدر</strong><span>لا نستخدم رقم الصف كهوية، ولا نرسل إلا حقول المتابعة المعتمدة.</span></p></div>
        </aside>
      </div>
    </div>
  );
}

function ReadOnlyField({ label, value, mono, wide, icon }: { label: string; value: string | number | null | undefined; mono?: boolean; wide?: boolean; icon?: React.ReactNode }) {
  return <div className={`readonly-field ${wide ? 'field-wide' : ''}`}><span>{label}</span><strong className={mono ? 'mono-value' : ''}>{icon}{value || '—'}</strong></div>;
}

function ListSelect({ label, value, values, onChange }: { label: string; value: string; values: readonly string[]; onChange: (value: string) => void }) {
  const isLegacy = Boolean(value && !values.includes(value));
  return (
    <FormField label={label}>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">اختر…</option>
        {isLegacy && <option value={value} disabled>{value} — قيمة موجودة تحتاج مراجعة</option>}
        {values.map((item) => <option key={item} value={item}>{item}</option>)}
      </select>
    </FormField>
  );
}

function toLocalInput(value: string) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}
