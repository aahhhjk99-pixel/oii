import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CLOSURE_REASONS } from '../domain/reports';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight, Check, Clock3, PlayCircle, FileText, History, LoaderCircle, MessageSquarePlus, Phone, ShieldAlert, Trash2, UserRound, Star } from 'lucide-react';
import { EmptyState, FormField, LoadingState, Notice, PageHeading, Panel, StatusBadge } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatArabicDate } from '../lib/api';
import { SHEET_LISTS } from '../data/sheetLists';
import type { CallAttempt, Review } from '../types';
import { CALL_OUTCOME_LABELS, logCallAttempt, type CallOutcome } from '../lib/calls';
import { QuickCall, CopyTicketButton } from '../components/QuickTools';
import { useCan } from '../lib/access';
import { PrioritySelect } from '../components/PrioritySelect';
import { MessageTemplates } from '../components/MessageTemplates';
import { MerchantWaitControl, type MerchantWait } from '../components/MerchantWait';
import { GENERAL_CELL_COLUMNS, SHEET_COLUMN_LABELS, type GeneralCellColumn } from '../domain/sheet-permissions';

interface WorkStart { startedAt: string; source: string; name: string; mine: boolean }

interface ReviewDetailResponse {
  review: Review;
  closureReason?: { reason: string; note: string | null; closedAt: string } | null;
  storePhone?: string | null;
  expectedValues: Record<keyof FollowupForm, string | null>;
  cellValues: Record<string, string>;
  cellEditValues: Record<string, string | number | boolean | null>;
  editableColumns: string[];
  formulaColumns: string[];
  permissionsAvailable: boolean;
  calls: CallAttempt[];
  callsAvailable?: boolean;
  attemptsUsed?: number;
  answered?: boolean;
  assignment?: { userId: string; name: string; isMe: boolean } | null;
  priority?: string | null;
  suggestedPriority?: string | null;
  duplicateTicket: boolean;
  merchantWait?: MerchantWait | null;
  workStart?: WorkStart | null;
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

interface PendingWrite {
  requestId: string;
  closureReason?: string;
  closureNote?: string | null;
  changes: Partial<Record<keyof FollowupForm, string | null>>;
  expectedValues: Partial<Record<keyof FollowupForm, string | null>>;
}

interface PendingCellWrite {
  requestId: string;
  changes: Partial<Record<GeneralCellColumn, string | number | null>>;
  expectedValues: Partial<Record<GeneralCellColumn, string | null>>;
}

const MERCHANT_WAIT_STATUS = 'بانتظار رد التاجر';
const FOLLOWUP_STATUS_OPTIONS = [...SHEET_LISTS.followupStatus, MERCHANT_WAIT_STATUS];

/** Form state from a loaded review: a ticket parked in merchant wait shows that operational status. */
function formFromDetail(detail: ReviewDetailResponse): FollowupForm {
  const form = reviewToForm(detail.review);
  if (detail.merchantWait) form.followupStatus = MERCHANT_WAIT_STATUS;
  return form;
}

const baseForm: FollowupForm = {
  contactedAt: '', connectionStatus: '', dissatisfactionReason: '', responsibleParty: '',
  issueOngoing: '', actionTaken: '', satisfaction: '', traderStatus: '', traderNotes: '',
  followupStatus: '', contactedBy: '',
};

const FOLLOWUP_COLUMN_BY_FIELD: Record<keyof FollowupForm, string> = {
  contactedAt: 'K', connectionStatus: 'L', dissatisfactionReason: 'M', responsibleParty: 'N',
  issueOngoing: 'O', actionTaken: 'P', satisfaction: 'Q', traderStatus: 'R', traderNotes: 'S',
  followupStatus: 'T', contactedBy: 'U',
};

function reviewToForm(review: Review): FollowupForm {
  return {
    contactedAt: review.contactedAt || '',
    connectionStatus: review.connectionStatus || '',
    dissatisfactionReason: review.dissatisfactionReason || '',
    responsibleParty: review.responsibleParty || '',
    issueOngoing: review.issueOngoing || '',
    actionTaken: review.actionTaken || '',
    satisfaction: review.satisfaction || '',
    traderStatus: review.traderStatus || '',
    traderNotes: review.traderNotes || '',
    followupStatus: review.followupStatus || '',
    contactedBy: review.contactedBy || '',
  };
}

function normalizeDetail(response: ReviewDetailResponse): ReviewDetailResponse {
  return {
    ...response,
    cellValues: response.cellValues || {},
    cellEditValues: response.cellEditValues || {},
    editableColumns: Array.isArray(response.editableColumns) ? response.editableColumns : [],
    formulaColumns: Array.isArray(response.formulaColumns) ? response.formulaColumns : [],
    permissionsAvailable: response.permissionsAvailable === true,
  };
}

function initialCellInput(
  column: GeneralCellColumn,
  rawValue: string | number | boolean | null | undefined,
  displayValue: string | undefined,
): string {
  const value = column === 'H' || column === 'I'
    ? rawValue ?? displayValue ?? ''
    : column === 'A' || column === 'J'
      ? rawValue ?? displayValue ?? ''
      : displayValue ?? rawValue ?? '';
  if ((column === 'A' || column === 'J') && (typeof value === 'string' || typeof value === 'number') && value !== '') {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date.toISOString().slice(0, 10);
  }
  return value === null ? '' : String(value);
}

function normalizeGeneralCellInput(
  column: GeneralCellColumn,
  input: string,
): string | number | null {
  if (input === '') return null;
  if (column === 'A' || column === 'J') return `${input}T00:00:00.000Z`;
  if (column === 'H' || column === 'I') return Number(input);
  return input;
}

export function ReviewDetailPage() {
  const { ticketNumber = '' } = useParams();
  const { session, profile, config } = useAuth();
  const canActivity = useCan('widget_activity_log');
  const canNotes = useCan('widget_notes');
  const canScript = useCan('widget_call_script');
  const [detail, setDetail] = useState<ReviewDetailResponse | null>(null);
  const [script, setScript] = useState<ScriptResponse | null>(null);
  const [form, setForm] = useState<FollowupForm>(baseForm);
  const [cellForm, setCellForm] = useState<Partial<Record<GeneralCellColumn, string>>>({});
  const [cellBaselineForm, setCellBaselineForm] = useState<Partial<Record<GeneralCellColumn, string>>>({});
  const [pendingWrite, setPendingWrite] = useState<PendingWrite | null>(null);
  const [closureReason, setClosureReason] = useState('');
  const [closureNote, setClosureNote] = useState('');
  const [pendingCellWrite, setPendingCellWrite] = useState<PendingCellWrite | null>(null);
  const [callOutcome, setCallOutcome] = useState<CallOutcome>('no_answer');
  const [suggestClose, setSuggestClose] = useState(false);
  const [callNotes, setCallNotes] = useState('');
  const [callbackAt, setCallbackAt] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [success, setSuccess] = useState('');
  const canCalls = useCan("page_calls");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const writeEnabled = Boolean(config?.sheetsWriteEnabled);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void Promise.all([
      apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token),
      apiFetch<ScriptResponse>('/api/call-script', session?.access_token).catch(() => null),
    ]).then(([response, callScript]) => {
      if (!alive) return;
      const normalized = normalizeDetail(response);
      setDetail(normalized);
      setScript(callScript);
      setForm(formFromDetail(normalized));
      const initialCells = Object.fromEntries(GENERAL_CELL_COLUMNS.map((column) => [column, initialCellInput(column, normalized.cellEditValues[column], normalized.cellValues[column])]));
      setCellForm(initialCells);
      setCellBaselineForm(initialCells);
      setPendingWrite(null);
      setPendingCellWrite(null);
      setClosureReason(normalized.closureReason?.reason || '');
      setClosureNote(normalized.closureReason?.note || '');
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
    if (!detail || !writeEnabled) return;
    setBusy(true);
    setSuccess('');
    setError(null);
    const mapping: Array<[keyof FollowupForm, keyof Review]> = [
      ['contactedAt', 'contactedAt'], ['connectionStatus', 'connectionStatus'],
      ['dissatisfactionReason', 'dissatisfactionReason'], ['responsibleParty', 'responsibleParty'],
      ['issueOngoing', 'issueOngoing'], ['actionTaken', 'actionTaken'], ['satisfaction', 'satisfaction'],
      ['traderStatus', 'traderStatus'], ['traderNotes', 'traderNotes'],
      ['followupStatus', 'followupStatus'], ['contactedBy', 'contactedBy'],
    ];
    const closingNow = form.followupStatus === 'مغلق';
    if (closingNow && !closureReason) {
      setError(new ApiError('اختر «سبب الإغلاق» قبل إغلاق التذكرة.', 422, 'closure_reason_required'));
      setBusy(false);
      return;
    }
    const reasonChanged = Boolean(detail.closureReason) ? closureReason !== detail.closureReason?.reason || closureNote !== (detail.closureReason?.note || '') : closingNow;
    let payload = pendingWrite;
    if (!payload) {
      const changes: PendingWrite['changes'] = {};
      const expectedValues: PendingWrite['expectedValues'] = {};
      for (const [field, reviewField] of mapping) {
        if (!detail.permissionsAvailable || !detail.editableColumns.includes(FOLLOWUP_COLUMN_BY_FIELD[field])) continue;
        // Merchant wait is an operational state (not a sheet value); handled separately below.
        if (field === 'followupStatus' && form.followupStatus === MERCHANT_WAIT_STATUS) continue;
        const next = form[field];
        const previous = detail.review[reviewField] as string | null;
        if (next !== (previous || '')) {
          changes[field] = next;
          expectedValues[field] = detail.expectedValues[field] ?? null;
        }
      }
      if (Object.keys(changes).length === 0 && !reasonChanged) {
        const wanted = form.followupStatus === MERCHANT_WAIT_STATUS;
        if (wanted === Boolean(detail.merchantWait)) {
          setSuccess('ما فيش تغييرات جديدة للحفظ.');
          setBusy(false);
          return;
        }
        payload = null;
      } else {
        payload = { requestId: crypto.randomUUID(), changes, expectedValues };
        if (reasonChanged && (closingNow || Object.keys(changes).length > 0)) {
          payload.closureReason = closureReason || undefined;
          payload.closureNote = closureNote || null;
        }
        setPendingWrite(payload);
      }
    }
    const merchantTarget = form.followupStatus === MERCHANT_WAIT_STATUS;
    const merchantToggle = merchantTarget !== Boolean(detail.merchantWait);
    try {
      let message = '';
      if (payload) {
        const result = await apiFetch<{ status: string; message: string }>(
          `/api/reviews/${encodeURIComponent(ticketNumber)}/updates`, session?.access_token,
          { method: 'POST', body: JSON.stringify(payload) },
        );
        setPendingWrite(null);
        message = result.message || 'تم حفظ التحديث.';
      }
      if (merchantToggle) {
        await apiFetch(`/api/reviews/${encodeURIComponent(ticketNumber)}/merchant-wait`, session?.access_token,
          { method: 'POST', body: JSON.stringify({ waiting: merchantTarget }) });
        message = merchantTarget ? 'تم نقل التذكرة إلى «بانتظار رد التاجر».' : 'تم إرجاع التذكرة إلى القائمة.';
      }
      setSuccess(message);
      try {
        const fresh = normalizeDetail(await apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token));
        setDetail(fresh);
        setForm(formFromDetail(fresh));
        const freshCells = Object.fromEntries(GENERAL_CELL_COLUMNS.map((column) => [column, initialCellInput(column, fresh.cellEditValues[column], fresh.cellValues[column])]));
        setCellForm(freshCells);
        setCellBaselineForm(freshCells);
      } catch {
        setError(new ApiError('تم تأكيد الحفظ، لكن تعذر تحديث العرض. أعد تحميل الصفحة لمراجعة القيم.', 0, 'refresh_after_write_failed'));
      }
    } catch (reason) {
      const failure = reason instanceof ApiError ? reason : new ApiError('تعذر حفظ التحديث.', 0);
      setError(failure);
      if (failure.status > 0 && failure.status < 500 && failure.code !== 'write_in_progress') setPendingWrite(null);
    } finally {
      setBusy(false);
    }
  }

  async function saveSourceCells(event: FormEvent) {
    event.preventDefault();
    if (!detail || !writeEnabled || !detail.permissionsAvailable || !editorAllowed) return;
    setBusy(true);
    setSuccess('');
    setError(null);
    let payload = pendingCellWrite;
    if (!payload) {
      const changes: PendingCellWrite['changes'] = {};
      const expectedValues: PendingCellWrite['expectedValues'] = {};
      for (const column of GENERAL_CELL_COLUMNS) {
        if (!detail.editableColumns.includes(column)) continue;
        const nextInput = cellForm[column] ?? '';
        if (nextInput === (cellBaselineForm[column] ?? '')) continue;
        const next = normalizeGeneralCellInput(column, nextInput);
        const previous = detail.cellValues[column] || '';
        changes[column] = next;
        expectedValues[column] = previous === '' ? null : previous;
      }
      if (Object.keys(changes).length === 0) {
        setSuccess('ما فيش تغييرات جديدة للحفظ.');
        setBusy(false);
        return;
      }
      payload = { requestId: crypto.randomUUID(), changes, expectedValues };
      setPendingCellWrite(payload);
    }
    try {
      const result = await apiFetch<{ status: string; message: string }>(
        `/api/reviews/${encodeURIComponent(ticketNumber)}/cells`, session?.access_token,
        { method: 'POST', body: JSON.stringify(payload) },
      );
      setPendingCellWrite(null);
      setSuccess(result.message || 'تم حفظ الخلايا.');
      try {
        const fresh = normalizeDetail(await apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token));
        setDetail(fresh);
        setForm(formFromDetail(fresh));
        const freshCells = Object.fromEntries(GENERAL_CELL_COLUMNS.map((column) => [column, initialCellInput(column, fresh.cellEditValues[column], fresh.cellValues[column])]));
        setCellForm(freshCells);
        setCellBaselineForm(freshCells);
      } catch {
        setError(new ApiError('تم تأكيد الحفظ، لكن تعذر تحديث العرض. أعد تحميل الصفحة لمراجعة القيم.', 0, 'refresh_after_write_failed'));
      }
    } catch (reason) {
      const failure = reason instanceof ApiError ? reason : new ApiError('تعذر حفظ الخلايا.', 0);
      setError(failure);
      if (failure.status > 0 && failure.status < 500 && failure.code !== 'write_in_progress') setPendingCellWrite(null);
    } finally {
      setBusy(false);
    }
  }

  async function startWork() {
    if (!detail || busy) return;
    setBusy(true); setSuccess(''); setError(null);
    try {
      const result = await apiFetch<{ workStart: WorkStart }>(`/api/reviews/${encodeURIComponent(ticketNumber)}/start-work`, session?.access_token, { method: 'POST', body: '{}' });
      setDetail((current) => current ? { ...current, workStart: result.workStart } : current);
      setSuccess(result.workStart.mine
        ? 'تم تسجيل بدء العمل على التذكرة. وقت الاستلام يُحسب من هذه اللحظة.'
        : `التذكرة بدأ العمل عليها من ${result.workStart.name}.`);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر تسجيل بدء العمل.', 0));
    } finally { setBusy(false); }
  }

  async function reloadDetail() {
    const fresh = normalizeDetail(await apiFetch<ReviewDetailResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}`, session?.access_token));
    setDetail(fresh);
    setForm(formFromDetail(fresh));
  }

  async function recordAttempt(event: FormEvent) {
    event.preventDefault();
    if (!detail || !detail.callsAvailable) return;
    setBusy(true);
    setSuccess('');
    setError(null);
    setSuggestClose(false);
    try {
      const result = await logCallAttempt(ticketNumber, session?.access_token, {
        outcome: callOutcome,
        notes: callNotes,
        callbackAt: callbackAt ? new Date(callbackAt).toISOString() : null,
      });
      setSuccess(`${result.message} ${result.sheetMessage}`);
      setSuggestClose(result.suggestClose);
      setCallNotes('');
      setCallbackAt('');
      await reloadDetail();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر تسجيل الاتصال.', 0));
    } finally {
      setBusy(false);
    }
  }

  async function savePriority(value: string | null) {
    if (!detail) return;
    const previous = detail.priority ?? null;
    setDetail((current) => current ? { ...current, priority: value } : current);
    try {
      await apiFetch(`/api/reviews/${encodeURIComponent(ticketNumber)}/priority`, session?.access_token, { method: 'POST', body: JSON.stringify({ priority: value }) });
      setSuccess(value ? `تم ضبط الأولوية على «${value}».` : 'عادت الأولوية إلى التلقائية.');
    } catch (reason) {
      setDetail((current) => current ? { ...current, priority: previous } : current);
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر حفظ الأولوية.', 0));
    }
  }

  async function assign(userId: string | null) {
    setBusy(true); setError(null); setSuccess('');
    try {
      const result = await apiFetch<{ message: string }>(`/api/reviews/${encodeURIComponent(ticketNumber)}/assign`, session?.access_token, {
        method: 'POST', body: JSON.stringify({ userId }),
      });
      setSuccess(result.message);
      await reloadDetail();
    } catch (reason) {
      setError(reason instanceof ApiError ? reason : new ApiError('تعذر حفظ الإسناد.', 0));
    } finally { setBusy(false); }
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
  const callsEnabled = Boolean(detail.callsAvailable);
  const attemptsUsed = detail.attemptsUsed ?? detail.calls.length;
  const canEditGeneralCells = detail.permissionsAvailable && GENERAL_CELL_COLUMNS.some((column) => detail.editableColumns.includes(column));
  const canEditFollowup = detail.permissionsAvailable && Object.values(FOLLOWUP_COLUMN_BY_FIELD).some((column) => detail.editableColumns.includes(column));

  return (
    <div className="page-stack">
      <Link to="/reviews" className="back-link"><ArrowRight size={16} /> العودة إلى قائمة التقييمات</Link>
      <PageHeading
        eyebrow={`التذكرة ${review.ticketNumber}`}
        title={review.store || 'تفاصيل التقييم'}
        description={review.ticketSubject || review.category || 'متابعة تقييم سلبي'}
        action={<div className="filter-chips">
          <PrioritySelect value={detail.priority} suggested={detail.suggestedPriority} disabled={busy || profile?.role === 'viewer'} onChange={(value) => void savePriority(value)} />
          {['system_admin', 'company_manager', 'quality_manager', 'review_agent'].includes(profile?.role || '') && <QuickCall ticketNumber={review.ticketNumber} phone={detail.storePhone} />}
          {canCalls && <MerchantWaitControl ticketNumber={review.ticketNumber} token={session?.access_token} value={detail.merchantWait || null} onChange={(next, message) => { setDetail((current) => current ? { ...current, merchantWait: next } : current); setSuccess(message); }} />}
          {detail.workStart ? (
            <span className="work-start-chip" title={formatArabicDate(detail.workStart.startedAt, true)}>
              <Clock3 size={13} /> {detail.workStart.mine ? 'بديت العمل' : `استلمتها ${detail.workStart.name}`} · {formatArabicDate(detail.workStart.startedAt, true)}
            </span>
          ) : (!detail.duplicateTicket && review.followupStatus !== 'مغلق' && !['viewer', 'company_manager'].includes(profile?.role || '') && (
            <button type="button" className="button button-small button-primary work-start-button" disabled={busy} onClick={() => void startWork()} title="سجّل وقت استلامك للتذكرة — يدخل في حساب مؤشرات الجودة">
              {busy ? <LoaderCircle className="spin" size={13} /> : <PlayCircle size={13} />} بدأت العمل على التذكرة
            </button>
          ))}
          <CopyTicketButton ticketNumber={review.ticketNumber} />
          <StatusBadge value={review.operationalStatus || review.followupStatus || 'جديد'} />
        </div>}
      />
      <MessageTemplates store={review.store || 'المتجر'} ticketNumber={review.ticketNumber} phone={detail.storePhone} reason={form.dissatisfactionReason || review.dissatisfactionReason} />
      {detail.duplicateTicket && <Notice title="التذكرة مكررة في المصدر" tone="danger">القراءة متاحة للمراجعة فقط؛ لن يُسمح بالتحديث أو الكتابة لهذه التذكرة.</Notice>}
      {error && <Notice title="تعذر إكمال الإجراء" tone="danger">{error.message}</Notice>}
      {success && <Notice title="تم تسجيل الإجراء" tone="success">{success}</Notice>}
      {review.slaState === 'unknown' && <Notice title="وقت الوصول التاريخي غير معروف" tone="info">يظهر موعد العمود J كما هو، ولا نفترض وقت وصول قديم غير موجود في الشيت.</Notice>}
      {review.slaState === 'overdue' && review.followupStatus !== 'مغلق' && <Notice title="المهلة متجاوزة" tone="danger">راجع الحالة وحدد خطوة متابعة، مع الالتزام بصلاحيات العمود وحماية الخلايا ذات الصيغ.</Notice>}

      <div className="detail-grid">
        <div className="detail-main-column">
          <Panel title="بيانات التقييم الأصلية" subtitle="من Google Sheets · بعض الخلايا قابلة للتحرير حسب الصلاحية">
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

          <Panel title="خلايا المصدر الآمنة" subtitle="تعديل جزئي لخلايا البيانات في A وC:J فقط؛ B والعناوين والصيغ مستثناة دائماً.">
            {!detail.permissionsAvailable && <Notice title="صلاحيات الأعمدة غير متاحة" tone="warning">أوقفنا المحرر حتى يمكن التحقق من المنح الحالية.</Notice>}
            {!writeEnabled && <Notice title="الكتابة متوقفة حالياً" tone="warning">لن تُرسل أي تغييرات إلى الشيت ما دام مفتاح الكتابة العام مغلقاً.</Notice>}
            {pendingCellWrite && <Notice title="طلب خلايا معلّق" tone="warning">سيُعاد إرسال الطلب نفسه بمعرّفه والقيم الأصلية. لا تعدّل الحقول قبل حسمه.</Notice>}
            {detail.formulaColumns.some((column) => GENERAL_CELL_COLUMNS.includes(column as GeneralCellColumn)) && <Notice title="خلايا الصيغ محمية" tone="info">أزلنا أعمدة الصيغ من التحرير من دون عرض نصوص الصيغ.</Notice>}
            <form onSubmit={saveSourceCells} className="form-grid followup-form">
              <fieldset className="action-fields" disabled={busy || !editorAllowed || !writeEnabled || !detail.permissionsAvailable || detail.duplicateTicket || Boolean(pendingWrite) || Boolean(pendingCellWrite)}>
                {GENERAL_CELL_COLUMNS.map((column) => {
                  const hasGrant = detail.editableColumns.includes(column);
                  const isFormula = detail.formulaColumns.includes(column);
                  const editable = hasGrant && !isFormula;
                  const hint = isFormula ? 'محمي: هذه الخلية تحتوي صيغة.' : !hasGrant ? 'لا توجد منحة كتابة لهذا العمود في حسابك.' : undefined;
                  const inputType = column === 'A' || column === 'J' ? 'date' : column === 'H' || column === 'I' ? 'number' : 'text';
                  const numericLimits = column === 'H' ? { min: 1, max: 5 } : column === 'I' ? { min: 0 } : {};
                  return <FormField key={column} label={`${column} · ${SHEET_COLUMN_LABELS[column]}`} hint={hint}>
                    <input
                      type={inputType}
                      value={cellForm[column] ?? ''}
                      onChange={(event) => setCellForm((current) => ({ ...current, [column]: event.target.value }))}
                      step={inputType === 'number' ? 1 : undefined}
                      {...numericLimits}
                      maxLength={inputType === 'text' ? 3000 : undefined}
                      disabled={!editable}
                    />
                  </FormField>;
                })}
              </fieldset>
              <div className="form-actions field-wide"><button type="submit" className="button button-primary" disabled={busy || !editorAllowed || !writeEnabled || !detail.permissionsAvailable || !canEditGeneralCells || detail.duplicateTicket || Boolean(pendingWrite)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />} {pendingCellWrite ? 'إعادة محاولة الطلب نفسه' : 'حفظ الخلايا المسموحة'}</button><span className="form-microcopy">لا نرسل صفاً كاملاً ولا نكتب في B أو في خلية صيغة.</span></div>
            </form>
          </Panel>

          <Panel title="تسجيل محاولة اتصال" subtitle="ثلاث محاولات كحد أقصى لكل تذكرة؛ تُسجّل باسم حسابك ويُحدّث الشيت تلقائياً.">
            {!callsEnabled && <Notice title="سجل المكالمات غير متاح" tone="warning">تعذر الاتصال بقاعدة سجل المحاولات؛ لم يُحفظ أي اتصال.</Notice>}
            {callsEnabled && detail.answered && <Notice title="تم الرد على هذه التذكرة" tone="success">سُجل «تم الرد» في محاولة سابقة، فلا حاجة لمحاولات إضافية. أكمل حقول المتابعة في القسم التالي.</Notice>}
            {callsEnabled && !detail.answered && attemptsUsed >= 3 && <Notice title="استُخدمت المحاولات الثلاث" tone="danger">لا تُقبل محاولة رابعة. حدّث حالة الاتصال إلى «لم يرد - 3 محاولات» وأغلِق المتابعة من حقول المتابعة.</Notice>}
            {suggestClose && <Notice title="الخطوة التالية" tone="warning">سُجلت المحاولة الثالثة دون رد. اذهب إلى «حقول المتابعة»: تأكد أن حالة الاتصال «لم يرد - 3 محاولات»، اختر «مغلق» في حالة المتابعة، واملأ هل المشكلة قائمة والإجراء وملاحظة التاجر ثم احفظ.</Notice>}
            <div className="call-progress-row">
              <span className="call-progress-label">المحاولات المسجلة</span>
              <span className="attempts-progress" aria-label={`${attemptsUsed} من 3 محاولات`}>
                {[1, 2, 3].map((step) => <i key={step} className={step <= attemptsUsed ? (attemptsUsed >= 3 ? 'is-full' : 'is-used') : ''} />)}
                <small>{attemptsUsed}/3</small>
              </span>
            </div>
            <form onSubmit={recordAttempt} className="form-grid">
              <fieldset className="action-fields" disabled={busy || !editorAllowed || !callsEnabled || detail.duplicateTicket || attemptsUsed >= 3 || Boolean(detail.answered) || review.followupStatus === 'مغلق'}>
              <FormField label={`نتيجة المحاولة ${attemptsUsed + 1}`} required>
                <select value={callOutcome} onChange={(event) => setCallOutcome(event.target.value as CallOutcome)}>
                  <option value="no_answer">لم يرد</option>
                  <option value="answered">تم الرد</option>
                  <option value="callback_requested">طلب الاتصال لاحقاً</option>
                  <option value="invalid_number">رقم غير صحيح</option>
                </select>
              </FormField>
              <FormField label="موعد إعادة الاتصال" required={callOutcome === 'no_answer' || callOutcome === 'callback_requested'} hint="مطلوب عند عدم الرد أو طلب الاتصال لاحقاً.">
                <input type="datetime-local" value={callbackAt} onChange={(event) => setCallbackAt(event.target.value)} required={callOutcome === 'no_answer' || callOutcome === 'callback_requested'} />
              </FormField>
              <FormField label="ملاحظات المحاولة" hint="لا تسجل وعداً بتعويض أو مبلغ." >
                <textarea rows={3} maxLength={1000} value={callNotes} onChange={(event) => setCallNotes(event.target.value)} placeholder="ملخص مختصر لما حدث…" />
              </FormField>
              <div className="form-actions"><button className="button button-primary" disabled={busy || !callsEnabled || attemptsUsed >= 3 || Boolean(detail.answered)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Phone size={16} />} تسجيل المحاولة {Math.min(attemptsUsed + 1, 3)} من 3</button><span className="form-microcopy">تُحدَّث خلايا K وL وU في الشيت حسب منح الأعمدة لحسابك.</span></div>
              </fieldset>
            </form>
          </Panel>

          {canActivity && <ActivityPanel ticketNumber={review.ticketNumber} token={session?.access_token} /> }

          {canNotes && <NotesPanel ticketNumber={review.ticketNumber} token={session?.access_token} canDeleteAll={['system_admin', 'quality_manager'].includes(profile?.role || '')} onAdded={() => setSuccess('تمت إضافة الملاحظة الداخلية.')} />}

          <Panel title="إسناد التذكرة" subtitle="من المسؤول عن هذه المتابعة؟">
            <div className="assign-row">
              <span>{detail.assignment ? <>مسندة إلى <strong>{detail.assignment.name}</strong></> : 'غير مسندة لأي حساب'}</span>
              <div className="form-actions">
                {!detail.assignment?.isMe && <button className="button button-small button-primary" disabled={busy || !editorAllowed} onClick={() => void assign(profile?.userId || null)}><UserRound size={14} /> إسناد لي</button>}
                {detail.assignment && <button className="button button-small button-outline" disabled={busy || (!detail.assignment.isMe && !['system_admin', 'company_manager', 'quality_manager'].includes(profile?.role || ''))} onClick={() => void assign(null)}>إلغاء الإسناد</button>}
              </div>
            </div>
            {editorAllowed && <p className="form-microcopy">يمكن لمدير النظام ومدير الشركة ومدير الجودة إسناد التذكرة لأي حساب من شاشة «الاتصالات»؛ موظف التقييمات يسندها لنفسه فقط.</p>}
          </Panel>

          <Panel title="حقول المتابعة" subtitle="حقول K:U حسب منح الحساب؛ الحقول ذات القوائم تسمح بالاختيار من القائمة أو الكتابة اليدوية. حالة المتابعة وهل المشكلة قائمة تُختار من القائمة فقط.">
            {!editorAllowed && <Notice title="صلاحية قراءة فقط" tone="info">حسابك لا يملك صلاحية تعديل حقول المتابعة.</Notice>}
            {!detail.permissionsAvailable && <Notice title="صلاحيات الأعمدة غير متاحة" tone="warning">أوقفنا الحفظ حتى يمكن التحقق من المنح الحالية.</Notice>}
            {!writeEnabled && <Notice title="الحفظ متوقف حالياً" tone="warning">قراءة الشيت متاحة، لكن الكتابة العامة تبقى مغلقة حتى تفعيلها صراحةً.</Notice>}
            {pendingWrite && <Notice title="طلب معلّق لإعادة المحاولة" tone="warning">الحقول مقفلة حتى نعيد إرسال نفس الطلب ومعرّف العملية والقيم الأصلية؛ لا تغيّرها قبل حسم نتيجة الطلب.</Notice>}
            {!detail.duplicateTicket && (
              <form onSubmit={saveFollowup} className="form-grid followup-form">
                <fieldset className="action-fields" disabled={busy || !editorAllowed || !writeEnabled || !detail.permissionsAvailable || !canEditFollowup || detail.duplicateTicket || Boolean(pendingWrite) || Boolean(pendingCellWrite)}>
                <FormField label="تاريخ ووقت الاتصال"><input type="datetime-local" value={toLocalInput(form.contactedAt)} onChange={(event) => update('contactedAt', event.target.value ? new Date(event.target.value).toISOString() : '')} disabled={!detail.editableColumns.includes('K')} /></FormField>
                <ComboSelect label="حالة الاتصال" value={form.connectionStatus} values={SHEET_LISTS.connectionStatus} onChange={(v) => update('connectionStatus', v)} disabled={!detail.editableColumns.includes('L')} />
                <ComboSelect label="سبب عدم الرضا" value={form.dissatisfactionReason} values={SHEET_LISTS.dissatisfactionReason} onChange={(v) => update('dissatisfactionReason', v)} disabled={!detail.editableColumns.includes('M')} />
                <ComboSelect label="الجهة المسؤولة" value={form.responsibleParty} values={SHEET_LISTS.responsibleParty} onChange={(v) => update('responsibleParty', v)} disabled={!detail.editableColumns.includes('N')} />
                <ListSelect label="هل المشكلة قائمة؟" value={form.issueOngoing} values={SHEET_LISTS.issueOngoing} onChange={(v) => update('issueOngoing', v)} disabled={!detail.editableColumns.includes('O')} />
                <ComboSelect label="الإجراء المتخذ" value={form.actionTaken} values={SHEET_LISTS.actionTaken} onChange={(v) => update('actionTaken', v)} disabled={!detail.editableColumns.includes('P')} />
                <ComboSelect label="الرضا بعد الاتصال" value={form.satisfaction} values={SHEET_LISTS.satisfaction} onChange={(v) => update('satisfaction', v)} disabled={!detail.editableColumns.includes('Q')} />
                <ComboSelect label="وضع التاجر" value={form.traderStatus} values={SHEET_LISTS.traderStatus} onChange={(v) => update('traderStatus', v)} disabled={!detail.editableColumns.includes('R')} />
                <ListSelect label="حالة المتابعة" value={form.followupStatus} values={FOLLOWUP_STATUS_OPTIONS} onChange={(v) => update('followupStatus', v)} disabled={!detail.editableColumns.includes('T')} />
                {(form.followupStatus === 'مغلق' || detail.closureReason) && <>
                  <ListSelect label="سبب الإغلاق" value={closureReason} values={CLOSURE_REASONS} onChange={setClosureReason} disabled={form.followupStatus !== 'مغلق' && Boolean(detail.closureReason)} />
                  <FormField label="ملاحظة الإغلاق (اختياري)" hint="تُحفظ في قاعدة التشغيل فقط، ولا تُكتب في الشيت."><input value={closureNote} onChange={(event) => setClosureNote(event.target.value)} maxLength={300} placeholder="مثال: ردّ بعد 3 أيام ووافق على الحل…" /></FormField>
                </>}
                <FormField label="الموظف الذي اتصل"><input value={form.contactedBy} onChange={(event) => update('contactedBy', event.target.value)} maxLength={160} disabled={!detail.editableColumns.includes('U')} /></FormField>
                <div className="form-field field-wide"><FormField label="ملاحظات التاجر وخطة المتابعة" hint="إذا ظلت المشكلة قائمة، دوّن هنا الخطوة التالية. لا تُدخل بيانات مالية أو وعوداً غير مصرح بها."><textarea rows={4} value={form.traderNotes} onChange={(event) => update('traderNotes', event.target.value)} maxLength={3000} placeholder="اكتب ملاحظة التاجر وخطوة المتابعة عند الحاجة…" disabled={!detail.editableColumns.includes('S')} /></FormField></div>
                </fieldset>
                <div className="form-actions field-wide"><button type="submit" className="button button-primary" disabled={busy || !editorAllowed || !writeEnabled || !detail.permissionsAvailable || !canEditFollowup || detail.duplicateTicket || (Boolean(pendingCellWrite) && !pendingWrite)}>{busy ? <LoaderCircle className="spin" size={16} /> : <Check size={16} />} {pendingWrite ? 'إعادة محاولة الطلب نفسه' : 'حفظ تغييرات المتابعة'}</button><span className="form-microcopy">تُرسل الحقول التي تغيّرت ومنحها الحساب فقط.</span></div>
              </form>
            )}
          </Panel>
        </div>

        <aside className="detail-side-column">
          {canScript && <Panel title={script?.title || 'سكربت الاتصال الأصلي'} subtitle="من صفحة «سكربت المكالمة» في الشيت">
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
          </Panel>}
          <Panel title="سجل المحاولات" subtitle="توثيق داخلي مستقل عن آخر نتيجة في الشيت">
            {detail.callsAvailable === false && <Notice title="سجل الاتصالات غير مهيأ" tone="warning">لم تُحمّل أي محاولات؛ قاعدة التشغيل لم تُجهز بعد، لذلك لا نفسر غياب السجل على أنه عدم وجود اتصالات.</Notice>}
            {detail.calls.length ? (
              <div className="call-timeline">
                {detail.calls.map((attempt) => (
                  <div className="timeline-item" key={attempt.call_attempt_id}>
                    <span className="timeline-dot"><Phone size={13} /></span>
                    <div><strong>محاولة {attempt.attempt_number} من 3: {CALL_OUTCOME_LABELS[attempt.outcome] || attempt.outcome}</strong><small>{formatArabicDate(attempt.attempted_at, true)} · {attempt.performed_by_name || 'موظف'}{attempt.callback_at ? ` · إعادة الاتصال ${formatArabicDate(attempt.callback_at, true)}` : ''}</small>{attempt.notes && <p>{attempt.notes}</p>}</div>
                  </div>
                ))}
              </div>
            ) : detail.callsAvailable === false ? null : <EmptyState icon={<History size={22} />} title="ما فيش محاولات مسجلة" description="ستظهر كل محاولة هنا بعد اتصال الخادم بقاعدة التشغيل." />}
          </Panel>
          <div className="privacy-card"><ShieldAlert size={18} /><p><strong>حماية المصدر</strong><span>لا نستخدم رقم الصف كهوية. الكتابة خلوية ومقيدة بالمنح، مع استثناء B والعناوين والصيغ.</span></p></div>
        </aside>
      </div>
    </div>
  );
}

interface ActivityItem { id: string; type: string; actorName: string; columns: string[]; outcome: string; at: string; }
const ACTIVITY_LABELS: Record<string, string> = { call_logged: 'تسجيل محاولة اتصال', assignment_changed: 'إسناد أو إلغاء إسناد', followup_updated: 'تحديث حقول المتابعة', note_added: 'إضافة ملاحظة داخلية', note_deleted: 'حذف ملاحظة داخلية', priority_changed: 'تغيير الأولوية', write_queued: 'تحديث بانتظار الإرسال', write_succeeded: 'نجاح الكتابة إلى الشيت', write_failed: 'فشل الكتابة إلى الشيت', write_conflict: 'تعارض في الكتابة', other: 'عملية أخرى' };

function ActivityPanel({ ticketNumber, token }: { ticketNumber: string; token?: string }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void apiFetch<{ items: ActivityItem[] }>(`/api/reviews/${encodeURIComponent(ticketNumber)}/activity`, token)
      .then((result) => { if (alive) setItems(result.items); })
      .catch(() => { if (alive) setError('تعذر تحميل سجل النشاط.'); });
    return () => { alive = false; };
  }, [ticketNumber, token]);
  return (
    <Panel title="سجل نشاط التذكرة" subtitle="كل تغيير سجّله الفريق على هذه التذكرة.">
      {error && <Notice title="سجل النشاط" tone="warning">{error}</Notice>}
      {items === null ? <LoadingState label="جاري تحميل السجل" /> : items.length ? (
        <div className="notes-list">{items.map((item) => <div className="note-item" key={item.id}><p>{ACTIVITY_LABELS[item.type] || 'عملية'}{item.columns.length ? ` (${item.columns.join('، ')})` : ''}</p><small><span>{item.actorName} · {formatArabicDate(item.at, true)}</span>{item.outcome === 'failure' || item.outcome === 'conflict' ? <span>{item.outcome === 'conflict' ? 'تعارض' : 'فشل'}</span> : null}</small></div>)}</div>
      ) : <p className="form-microcopy">ما فيش نشاط مسجّل على هذه التذكرة بعد.</p>}
    </Panel>
  );
}

interface TeamNote { note_id: string; body: string; created_by: string; created_at: string; author_name: string; }

function NotesPanel({ ticketNumber, token, canDeleteAll, onAdded }: { ticketNumber: string; token?: string; canDeleteAll: boolean; onAdded: () => void }) {
  const { profile } = useAuth();
  const [notes, setNotes] = useState<TeamNote[] | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let alive = true;
    void apiFetch<{ items: TeamNote[] }>(`/api/reviews/${encodeURIComponent(ticketNumber)}/notes`, token)
      .then((result) => { if (alive) { setNotes(result.items); setError(''); } })
      .catch(() => { if (alive) { setNotes([]); setError('تعذر تحميل الملاحظات الداخلية.'); } });
    return () => { alive = false; };
  }, [ticketNumber, token, revision]);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true); setError('');
    try {
      await apiFetch(`/api/reviews/${encodeURIComponent(ticketNumber)}/notes`, token, { method: 'POST', body: JSON.stringify({ body: text.trim() }) });
      setText(''); onAdded(); setRevision((value) => value + 1);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حفظ الملاحظة.'); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (!window.confirm('حذف هذه الملاحظة نهائياً؟')) return;
    try {
      await apiFetch(`/api/notes/${encodeURIComponent(id)}`, token, { method: 'DELETE' });
      setRevision((value) => value + 1);
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'تعذر حذف الملاحظة.'); }
  }

  const canWrite = profile?.role !== 'viewer';
  return (
    <Panel title="ملاحظات الفريق الداخلية" subtitle="للتواصل بين الفريق فقط؛ لا تُرسل إلى الشيت ولا تظهر للتاجر.">
      {error && <Notice title="ملاحظات داخلية" tone="warning">{error}</Notice>}
      {notes === null ? <LoadingState label="جاري تحميل الملاحظات" /> : notes.length ? (
        <div className="notes-list">
          {notes.map((note) => (
            <div className="note-item" key={note.note_id}>
              <p>{note.body}</p>
              <small><span>{note.author_name} · {formatArabicDate(note.created_at, true)}</span>
                {(canDeleteAll || note.created_by === profile?.userId) && <button type="button" className="text-button text-danger" onClick={() => void remove(note.note_id)} aria-label="حذف الملاحظة"><Trash2 size={12} /> حذف</button>}
              </small>
            </div>
          ))}
        </div>
      ) : <p className="form-microcopy">ما فيش ملاحظات داخلية على هذه التذكرة بعد.</p>}
      {canWrite && (
        <form className="note-form" onSubmit={add}>
          <textarea rows={2} maxLength={2000} value={text} onChange={(event) => setText(event.target.value)} placeholder="اكتب ملاحظة للفريق… (Shift+Enter لسطر جديد)" aria-label="ملاحظة داخلية" />
          <button className="button button-small button-primary" disabled={busy || !text.trim()}>{busy ? '...' : <><MessageSquarePlus size={14} /> إضافة ملاحظة</>}</button>
        </form>
      )}
    </Panel>
  );
}

function ReadOnlyField({ label, value, mono, wide, icon }: { label: string; value: string | number | null | undefined; mono?: boolean; wide?: boolean; icon?: React.ReactNode }) {
  return <div className={`readonly-field ${wide ? 'field-wide' : ''}`}><span>{label}</span><strong className={mono ? 'mono-value' : ''}>{icon}{value || '—'}</strong></div>;
}


function ComboSelect({ label, value, values, onChange, disabled = false }: { label: string; value: string; values: readonly string[]; onChange: (value: string) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const isLegacy = Boolean(value && !values.includes(value));

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const needle = value.trim().toLocaleLowerCase();
  const filtered = needle && !values.includes(value)
    ? values.filter((item) => item.toLocaleLowerCase().includes(needle))
    : values;

  return (
    <FormField label={label} hint={isLegacy ? 'قيمة مكتوبة يدوياً في الشيت — يمكن تعديلها أو اختيار قيمة من القائمة.' : 'اختر من القائمة أو اكتب قيمة جديدة.'}>
      <div className="combo-select" ref={root}>
        <input
          value={value}
          onChange={(event) => { onChange(event.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          disabled={disabled}
          maxLength={160}
          placeholder="اختر من القائمة أو اكتب…"
          autoComplete="off"
        />
        <button type="button" className="combo-toggle" onClick={() => setOpen((current) => !current)} disabled={disabled} aria-label="فتح القائمة" aria-expanded={open}>▾</button>
        {open && (
          <ul className="combo-list" role="listbox">
            {filtered.length ? filtered.map((item) => (
              <li key={item}>
                <button type="button" className={item === value ? 'combo-option is-selected' : 'combo-option'} onMouseDown={(event) => event.preventDefault()} onClick={() => { onChange(item); setOpen(false); }}>{item}</button>
              </li>
            )) : <li className="combo-empty">ما فيش قيمة مطابقة في القائمة؛ الكتابة اليدوية مسموحة.</li>}
          </ul>
        )}
      </div>
    </FormField>
  );
}

function ListSelect({ label, value, values, onChange, disabled = false }: { label: string; value: string; values: readonly string[]; onChange: (value: string) => void; disabled?: boolean }) {
  const isLegacy = Boolean(value && !values.includes(value));
  return (
    <FormField label={label}>
      <select value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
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
