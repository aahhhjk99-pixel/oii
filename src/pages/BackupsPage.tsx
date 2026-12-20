import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { History, RotateCcw, Search, ShieldCheck } from 'lucide-react';
import { EmptyState, LoadingState, Notice, PageHeading, Panel } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatArabicDate, formatNumber } from '../lib/api';

interface BackupTicket { ticketNumber: string; store: string; changes: number; lastAt: string }
interface Snapshot { snapshotId: number; values: Record<string, string>; capturedAt: string }

const FIELD_LABELS: Array<[string, string]> = [
  ['K', 'تاريخ الاتصال'], ['L', 'حالة الاتصال'], ['M', 'سبب عدم الرضا'], ['N', 'الجهة المسؤولة'],
  ['O', 'هل المشكلة قائمة'], ['P', 'الإجراء المتخذ'], ['Q', 'الرضا بعد الاتصال'], ['R', 'وضع التاجر'],
  ['S', 'ملاحظات التاجر'], ['T', 'حالة المتابعة'], ['U', 'الموظف الذي اتصل'],
];
const formatContactedAt = (value: string) => {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value || '—';
  return new Intl.DateTimeFormat('ar-LY', { timeZone: 'Africa/Tripoli', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
};
const show = (column: string, value: string) => (column === 'K' && value ? formatContactedAt(value) : value || '—');

/** History of the follow-up columns K:U for every ticket, with verified one-click restore. */
export function BackupsPage() {
  const { session, can } = useAuth();
  const [tickets, setTickets] = useState<BackupTicket[] | null>(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setError('');
    void apiFetch<{ items: BackupTicket[] }>('/api/backups', session?.access_token)
      .then((result) => { if (alive) setTickets(result.items); })
      .catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : 'تعذر تحميل السجل.'); });
    return () => { alive = false; };
  }, [session?.access_token]);

  useEffect(() => {
    if (!selected) return;
    let alive = true;
    setSnapshots(null);
    void apiFetch<{ items: Snapshot[] }>(`/api/backups/${encodeURIComponent(selected)}`, session?.access_token)
      .then((result) => { if (alive) setSnapshots(result.items); })
      .catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : 'تعذر تحميل النسخ.'); });
    return () => { alive = false; };
  }, [selected, session?.access_token]);

  const filtered = useMemo(() => (tickets || []).filter((item) => !query.trim()
    || item.ticketNumber.includes(query.trim()) || (item.store || '').includes(query.trim())), [tickets, query]);

  async function restore(snapshot: Snapshot) {
    if (!window.confirm(`استرجاع حقول المتابعة (K:U) للتذكرة ${selected} كما كانت في ${formatArabicDate(snapshot.capturedAt, true)}؟\n\nنكتب في الشيت الحقول اللي اختلفت بس، ونأكدها بقراءة جديدة، والحركة تتسجل في سجل التدقيق.`)) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const result = await apiFetch<{ status: string; message: string }>(`/api/backups/${encodeURIComponent(selected)}/restore`, session?.access_token,
        { method: 'POST', body: JSON.stringify({ snapshotId: snapshot.snapshotId }) });
      setNotice(result.message);
      const fresh = await apiFetch<{ items: Snapshot[] }>(`/api/backups/${encodeURIComponent(selected)}`, session?.access_token);
      setSnapshots(fresh.items);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : 'تعذر الاسترجاع.');
    } finally { setBusy(false); }
  }

  return (
    <div className="page-stack">
      <PageHeading eyebrow="الحماية والاسترجاع" title="النسخ الاحتياطي"
        description="النظام ياخذ نسخة تلقائية من حقول المتابعة K:U كل ما تتغير، ويحتفظ بيها 60 يوم. أي تعديل يدوي في الشيت يطلع تنبيه للمدراء، وتقدر ترجع أي نسخة بضغطة." />
      {error && <Notice title="تعذر" tone="danger">{error}</Notice>}
      {notice && <Notice title="تم" tone="success">{notice}</Notice>}
      <div className="backup-grid">
        <Panel title="التذاكر اللي تغيرت (آخر 30 يوم)" subtitle="الأحدث أولاً">
          <label className="backup-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="رقم تذكرة أو متجر…" /></label>
          {!tickets ? (error ? null : <LoadingState label="جاري تحميل السجل" />) : filtered.length ? (
            <div className="backup-list">
              {filtered.slice(0, 80).map((item) => (
                <button type="button" key={item.ticketNumber} className={`backup-row ${item.ticketNumber === selected ? 'backup-row-on' : ''}`} onClick={() => setSelected(item.ticketNumber)}>
                  <span><strong>{item.store || 'متجر'}</strong><small>تذكرة {item.ticketNumber} · {formatArabicDate(item.lastAt, true)}</small></span>
                  <span className="backup-count">{formatNumber(item.changes)} نسخة</span>
                </button>
              ))}
            </div>
          ) : <EmptyState icon={<History size={22} />} title="ما فيش تغييرات بعد" description="تبدأ النسخ تتسجل أول ما تتعدل حقول المتابعة." />}
        </Panel>
        <Panel title={selected ? `نسخ التذكرة ${selected}` : 'اختر تذكرة'} subtitle={selected ? 'الأحدث أولاً — الاسترجاع يحتاج صلاحية تعديل المتابعة' : 'اختر تذكرة من القائمة عشان تشوف تاريخها.'}>
          {selected && !snapshots ? <LoadingState label="جاري تحميل النسخ" /> : snapshots && snapshots.length ? (
            <div className="backup-snapshots">
              {snapshots.map((snapshot, index) => (
                <details key={snapshot.snapshotId} open={index === 0}>
                  <summary><span>{formatArabicDate(snapshot.capturedAt, true)}</span>{index === 0 && <em>الحالية</em>}</summary>
                  <dl className="backup-values">{FIELD_LABELS.map(([column, label]) => <div key={column}><dt>{label}</dt><dd>{show(column, snapshot.values[column] || '')}</dd></div>)}</dl>
                  <div className="form-actions">
                    <Link className="button button-small button-outline" to={`/reviews/${encodeURIComponent(selected)}`}>فتح التذكرة</Link>
                    {index > 0 && can('act_update_review') && <button type="button" className="button button-small button-primary" disabled={busy} onClick={() => void restore(snapshot)}><RotateCcw size={14} /> استرجاع هذه النسخة</button>}
                  </div>
                </details>
              ))}
            </div>
          ) : selected ? <EmptyState icon={<ShieldCheck size={22} />} title="ما فيش نسخ محفوظة" description="تظهر النسخ بعد أول تغيير على التذكرة." /> : null}
        </Panel>
      </div>
    </div>
  );
}
