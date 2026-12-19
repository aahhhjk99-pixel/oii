import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, BellRing, Clock3, PhoneCall, Send, TimerReset } from 'lucide-react';
import { requestBrowserNotifications } from './CallbackAlerts';
import { EmptyState, LoadingState, Notice, Panel } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { apiFetch, formatNumber } from '../lib/api';
import { useCan } from '../lib/access';

export interface DayItem {
  ticketNumber: string; store: string; priority: string | null; slaState: string;
  attemptsUsed: number; callbackAt: string | null; idleHours: number | null;
  nextStep: { step: string; detail: string; tone: 'urgent' | 'due' | 'normal' | 'done' };
  answered: boolean; assignedToMe: boolean; assignedName: string | null; merchantWait?: boolean;
}
interface DayResponse {
  mine: DayItem[]; callbacksDue: DayItem[]; stale: DayItem[]; merchantWait?: DayItem[];
  counts: { mine: number; callbacksDue: number; stale: number; overdue: number; unassigned: number; merchantWait?: number };
}
interface StatsResponse {
  today: { total: number; answered: number; noAnswer: number; callbacks: number; tickets: number };
  week: { total: number; answered: number; noAnswer: number; callbacks: number; tickets: number };
  daily: Array<{ day: string; count: number }>;
  closedWeek: number;
}

const toneLabel: Record<string, string> = { urgent: 'الآن', due: 'اليوم', normal: 'عندك وقت', done: 'مكتملة' };

export function NextStepBadge({ step }: { step: { step: string; tone: string } }) {
  return <span className={`next-step next-step-${step.tone}`}><strong>{step.step}</strong></span>;
}

function DayList({ items, empty }: { items: DayItem[]; empty: string }) {
  if (!items.length) return <EmptyState icon={<PhoneCall size={20} />} title={empty} description="لا شيء يحتاج إجراء الآن." />;
  return (
    <div className="day-list">
      {items.map((item) => (
        <Link key={item.ticketNumber} to={`/reviews/${encodeURIComponent(item.ticketNumber)}`} className={`day-item day-item-${item.nextStep.tone}`}>
          <div className="day-item-main">
            <strong>{item.store}</strong>
            <small>#{item.ticketNumber} · محاولة {item.attemptsUsed}/3{item.assignedName ? ` · ${item.assignedName}` : ''}</small>
            <span className="day-item-detail">{item.nextStep.detail}</span>
          </div>
          <div className="day-item-side">
            <NextStepBadge step={item.nextStep} />
            <span className="day-item-meta">{toneLabel[item.nextStep.tone]}{item.idleHours !== null && item.idleHours >= 24 ? ` · بلا حركة ${item.idleHours} س` : ''}</span>
          </div>
        </Link>
      ))}
    </div>
  );
}

export function MyDayPanel() {
  const { session } = useAuth();
  const [notifHint, setNotifHint] = useState('');
  const [data, setData] = useState<DayResponse | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const load = () => void apiFetch<DayResponse>('/api/my-day', session?.access_token)
      .then((result) => { if (alive) { setData(result); setError(''); } })
      .catch((reason) => { if (alive) setError(reason instanceof Error ? reason.message : 'تعذر تحميل تذاكرك.'); });
    load();
    const timer = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [session?.access_token]);

  async function askNotif() {
    const r = await requestBrowserNotifications();
    setNotifHint(r === 'granted' ? 'تنبيهات المتصفح مفعّلة' : r === 'denied' ? 'المتصفح رافض التنبيهات من إعداداته' : '');
  }

  const c = data?.counts;
  const queue = (() => {
    if (!data) return [];
    const map = new Map<string, DayItem>();
    for (const item of data.callbacksDue) map.set(item.ticketNumber, item);
    for (const item of data.mine) if (!map.has(item.ticketNumber)) map.set(item.ticketNumber, item);
    const rank: Record<string, number> = { urgent: 0, due: 1, normal: 2, done: 3 };
    return [...map.values()].sort((a, b) => rank[a.nextStep.tone] - rank[b.nextStep.tone]).slice(0, 12);
  })();

  return (
    <Panel title="تذاكري اليوم" subtitle="ابدأ من هنا: المواعيد المستحقة، ثم المسند إليك بالترتيب." action={<div className="filter-chips"><button className="button button-small button-outline" onClick={() => void askNotif()}><BellRing size={14} /> تنبيهات المتصفح</button><Link to="/calls" className="button button-small button-outline">كل الاتصالات</Link></div>}>
      {error && <Notice title="تعذر التحميل" tone="danger">{error}</Notice>}
      {notifHint && <p className="form-microcopy">{notifHint}</p>}
      {!data && !error ? <LoadingState label="جاري تحضير يومك" /> : c ? (
        <>
          <div className="day-stats">
            <span><PhoneCall size={15} /> مسندة إليّ <b>{formatNumber(c.mine)}</b></span>
            <span><Clock3 size={15} /> مواعيد إعادة اتصال <b>{formatNumber(c.callbacksDue)}</b></span>
            <Link to="/calls" className="day-stat-link" title="تذاكر تنتظر رد التاجر"><TimerReset size={15} /> بانتظار رد التاجر <b>{formatNumber(c.merchantWait || 0)}</b></Link>
            <span><TimerReset size={15} /> بلا حركة 24س <b>{formatNumber(c.stale)}</b></span>
            <span><AlertTriangle size={15} /> متأخرة <b>{formatNumber(c.overdue)}</b></span>
            <span>غير مسندة <b>{formatNumber(c.unassigned)}</b></span>
          </div>
          <DayList items={queue} empty="لا مهام اليوم" />
        </>
      ) : null}
    </Panel>
  );
}

export function MyStatsPanel() {
  const { session } = useAuth();
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const can = useCan('page_calls');
  useEffect(() => {
    if (!can) return;
    let alive = true;
    void apiFetch<StatsResponse>('/api/my-stats', session?.access_token).then((result) => { if (alive) setStats(result); }).catch(() => undefined);
    return () => { alive = false; };
  }, [can, session?.access_token]);
  if (!can) return null;
  const max = Math.max(1, ...(stats?.daily.map((day) => day.count) || [1]));
  async function send() {
    setBusy(true); setMessage('');
    try {
      const result = await apiFetch<{ message: string }>('/api/my-stats/send-weekly', session?.access_token, { method: 'POST', body: '{}' });
      setMessage(result.message);
    } catch (reason) { setMessage(reason instanceof Error ? reason.message : 'تعذر الإرسال.'); }
    finally { setBusy(false); }
  }
  return (
    <Panel title="إنجازي" subtitle="محاولات الاتصال المسجلة باسمك." action={stats && <button className="button button-small button-outline" disabled={busy} onClick={() => void send()}><Send size={14} /> {busy ? 'جاري الإرسال…' : 'إرسال ملخصي للإدارة'}</button>}>
      {message && <Notice title="الملخص" tone="info">{message}</Notice>}
      {!stats ? <LoadingState label="جاري حساب الإنجاز" /> : (
        <>
          <div className="day-stats">
            <span>اليوم <b>{formatNumber(stats.today.total)}</b></span>
            <span>رد <b>{formatNumber(stats.today.answered)}</b></span>
            <span>لم يرد <b>{formatNumber(stats.today.noAnswer)}</b></span>
            <span>أسبوع <b>{formatNumber(stats.week.total)}</b></span>
            <span>مغلقة أسبوعياً <b>{formatNumber(stats.closedWeek)}</b></span>
          </div>
          <div className="spark" aria-label="آخر 14 يوماً">
            {stats.daily.map((day) => <span key={day.day} title={`${day.day}: ${day.count}`} style={{ height: `${Math.max(6, (day.count / max) * 100)}%` }} />)}
          </div>
          <p className="form-microcopy">آخر 14 يوماً · أطول عمود = أكثر يوم نشاطاً ({formatNumber(max)}).</p>
        </>
      )}
    </Panel>
  );
}
