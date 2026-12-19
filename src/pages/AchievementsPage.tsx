import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Flame, Hourglass, MessageSquarePlus, PhoneCall, PhoneOff, RefreshCw, Sparkles, Star, Trophy } from 'lucide-react';
import { EmptyState, LoadingState, Notice, PageHeading, Panel } from '../components/ui';
import { useAuth } from '../contexts/AuthContext';
import { ApiError, apiFetch, formatNumber } from '../lib/api';

interface AchDay { date: string; calls: number; answered: number; closed: number; updates: number; notes: number; waiting: number; tickets: number; points: number }
interface AchTotals { calls: number; answered: number; closed: number; notes: number; tickets: number; points: number }
interface AchResponse {
  today: AchDay;
  level: { name: string; points: number; tone: string; progress: number; next: { name: string; points: number } | null };
  levels: Array<{ name: string; points: number; tone: string }>;
  streak: number;
  days: AchDay[];
  week: AchTotals;
  month: AchTotals;
  period: { days: number; points: number };
  recent: Array<{ kind: string; label: string; ticket: string | null; at: string }>;
}

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function dayLabel(key: string): { weekday: string; day: string; month: string } {
  const date = new Date(`${key}T12:00:00Z`);
  return {
    weekday: WEEKDAYS[date.getUTCDay()],
    day: String(date.getUTCDate()),
    month: new Intl.DateTimeFormat('ar-LY', { month: 'short', timeZone: 'UTC' }).format(date),
  };
}

function heatLevel(points: number): number {
  if (points <= 0) return 0;
  if (points < 20) return 1;
  if (points < 45) return 2;
  if (points < 80) return 3;
  return 4;
}

const recentIcon: Record<string, typeof PhoneCall> = {
  call: PhoneCall, closed: CheckCircle2, update: Star, note: MessageSquarePlus, wait: Hourglass,
};

export function AchievementsPage() {
  const { session, profile } = useAuth();
  const [data, setData] = useState<AchResponse | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void apiFetch<AchResponse>('/api/my-achievements', session?.access_token)
      .then((result) => { if (alive) { setData(result); setError(null); } })
      .catch((reason) => { if (alive) { setData(null); setError(reason instanceof ApiError ? reason : new ApiError('تعذر تحميل الإنجازات.', 0)); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [session?.access_token, revision]);

  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden) setRevision((value) => value + 1); }, 120_000);
    return () => window.clearInterval(timer);
  }, []);

  const today = data?.today;
  const selectedDay = data?.days.find((day) => day.date === selected) || null;
  const firstName = profile?.fullName?.trim().split(/\s+/)[0] || '';

  return (
    <div className="page-stack">
      <PageHeading
        eyebrow="إنجازاتي"
        title={firstName ? `إنجازات ${firstName} اليوم` : 'إنجازاتي اليوم'}
        description="ملخص شغلك اليوم، مبنياً على الاتصالات والتحديثات اللي سجلتها. صفحة شخصية: كل حساب يشوف إنجازاته هو بس."
        action={<button className="button button-outline" onClick={() => setRevision((value) => value + 1)}><RefreshCw size={16} /> تحديث</button>}
      />
      {loading && !data ? <Panel><LoadingState label="جاري حساب إنجازاتك" /></Panel> : error ? (
        <Notice title="تعذر تحميل الإنجازات" tone="warning">{error.message}</Notice>
      ) : !data || !today ? null : (
        <>
          <div className="ach-hero">
            <div className="ach-level-card">
              <span className="ach-level-ring" data-level={heatLevel(today.points)} aria-hidden="true"><Trophy size={26} /></span>
              <div className="ach-level-copy">
                <small>مستوى اليوم</small>
                <strong>{data.level.name}</strong>
                <div className="ach-progress"><i style={{ width: `${data.level.progress}%` }} /></div>
                <span>{data.level.next ? `${formatNumber(today.points)} نقطة · باقي ${formatNumber(Math.max(0, data.level.next.points - today.points))} لمستوى «${data.level.next.name}»` : `${formatNumber(today.points)} نقطة · وصلت لأعلى مستوى اليوم`}</span>
              </div>
            </div>
            <div className="ach-streak">
              <Flame size={26} />
              <div><strong>{formatNumber(data.streak)}</strong><small>{data.streak === 1 ? 'يوم متتالي' : 'أيام متتالية'} من الإنجاز</small></div>
            </div>
            <div className="ach-streak ach-streak-week">
              <Sparkles size={24} />
              <div><strong>{formatNumber(data.week.points)}</strong><small>نقطة هذا الأسبوع · {formatNumber(data.month.points)} هذا الشهر</small></div>
            </div>
          </div>

          <div className="ach-stats">
            <div className="perf-card"><strong><PhoneCall size={13} /> اتصالات اليوم</strong><span>{formatNumber(today.calls)}</span></div>
            <div className="perf-card"><strong><CheckCircle2 size={13} /> تم الرد</strong><span>{formatNumber(today.answered)}</span></div>
            <div className="perf-card"><strong><PhoneOff size={13} /> لم يرد</strong><span>{formatNumber(Math.max(0, today.calls - today.answered))}</span></div>
            <div className="perf-card"><strong><CheckCircle2 size={13} /> تذاكر أغلقتها</strong><span>{formatNumber(today.closed)}</span></div>
            <div className="perf-card"><strong><Star size={13} /> تحديثات المتابعة</strong><span>{formatNumber(today.updates)}</span></div>
            <div className="perf-card"><strong><Hourglass size={13} /> نقلتها لانتظار التاجر</strong><span>{formatNumber(today.waiting)}</span></div>
            <div className="perf-card"><strong><MessageSquarePlus size={13} /> ملاحظات</strong><span>{formatNumber(today.notes)}</span></div>
            <div className="perf-card perf-card-highlight"><strong><Trophy size={13} /> تذاكر اشتغلت عليها</strong><span>{formatNumber(today.tickets)}</span></div>
          </div>

          <Panel title="سجل آخر 35 يوم" subtitle="كل خانة يوم؛ لونها يعكس نشاطك، واضغط عليها تشوف تفاصيله. السجل شخصي فقط.">
            <div className="ach-heatmap" dir="rtl">
              {data.days.map((day) => {
                const label = dayLabel(day.date);
                const isToday = day.date === today.date;
                return (
                  <button
                    type="button"
                    key={day.date}
                    className={`ach-day ${isToday ? 'ach-day-today' : ''} ${selected === day.date ? 'ach-day-selected' : ''}`}
                    data-heat={heatLevel(day.points)}
                    onClick={() => setSelected(selected === day.date ? null : day.date)}
                    title={`${label.weekday} ${label.day} ${label.month}: ${day.points} نقطة`}
                  >
                    <small>{label.weekday.slice(0, 3)}</small>
                    <b>{label.day}</b>
                  </button>
                );
              })}
            </div>
            <div className="ach-legend"><span>أقل</span>{[0, 1, 2, 3, 4].map((level) => <i key={level} data-heat={level} />)}<span>أكثر</span></div>
            {selectedDay && (
              <div className="ach-day-detail">
                <strong>{(() => { const label = dayLabel(selectedDay.date); return `${label.weekday} ${label.day} ${label.month}`; })()}</strong>
                <span>{formatNumber(selectedDay.points)} نقطة</span>
                <small>{formatNumber(selectedDay.calls)} اتصال · {formatNumber(selectedDay.answered)} تم الرد · {formatNumber(selectedDay.closed)} إغلاق · {formatNumber(selectedDay.updates)} تحديث · {formatNumber(selectedDay.notes)} ملاحظة · {formatNumber(selectedDay.tickets)} تذكرة</small>
              </div>
            )}
          </Panel>

          <Panel title="آخر شغلك اليوم" subtitle="آخر 20 خطوة سجلتها على التذاكر.">
            {data.recent.length ? (
              <ul className="ach-timeline">
                {data.recent.map((event, index) => {
                  const Icon = recentIcon[event.kind] || Star;
                  return (
                    <li key={`${event.at}-${index}`}>
                      <span className="ach-timeline-icon" data-kind={event.kind}><Icon size={14} /></span>
                      <div className="ach-timeline-copy">
                        <strong>{event.label}</strong>
                        {event.ticket && <small>تذكرة {event.ticket}</small>}
                      </div>
                      <time>{new Intl.DateTimeFormat('ar-LY', { hour: '2-digit', minute: '2-digit' }).format(new Date(event.at))}</time>
                    </li>
                  );
                })}
              </ul>
            ) : <EmptyState icon={<Trophy size={24} />} title="ما فيش إنجاز اليوم لسه" description="سجّل اتصال أو حدّث تذكرة، وتبان هنا على طول." action={<Link className="button button-small button-outline" to="/calls">افتح طابور الاتصالات</Link>} />}
          </Panel>

          <Panel title="كيف تتحسب النقاط" subtitle="كل نشاط مسجّل في المنظومة يزيد نقاطك، وما يحتاجش تعبي شي.">
            <ul className="ach-rules">
              <li><span>2</span> لكل محاولة اتصال</li>
              <li><span>+5</span> إذا تم الرد</li>
              <li><span>5</span> لكل تحديث بيانات تذكرة</li>
              <li><span>15</span> لإغلاق تذكرة</li>
              <li><span>2</span> لكل ملاحظة أو نقل لانتظار التاجر</li>
              <li><span>1</span> لكل تذكرة مختلفة تشتغل عليها</li>
            </ul>
            <div className="ach-levels">
              {data.levels.map((level, index) => <span key={level.name} data-level={index}>{level.name}<small>{level.points ? `${formatNumber(level.points)}+` : 'أي نشاط'}</small></span>)}
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}
