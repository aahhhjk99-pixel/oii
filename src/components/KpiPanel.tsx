import { Gauge, Hourglass, TrendingDown, TrendingUp } from 'lucide-react';
import { Panel } from './ui';
import { formatNumber } from '../lib/api';

export interface KpiTargets { reachRate: number; slaOnTime: number; firstTouch: number; firstTouchResolution: number; qualityClosure: number }
export interface KpiDay {
  date: string; calls: number; answered: number; reachRate: number | null; closed: number; onTimeClosed: number; slaOnTime: number | null;
  firstTouchTickets: number; firstTouchWithin: number; firstTouch: number | null; firstTouchResolved: number; firstTouchResolution: number | null;
  qualityClosed: number; qualityClosure: number | null; callbacksDue: number; callbacksOnTime: number; score: number | null;
}
export interface KpiData {
  targets: KpiTargets;
  days: KpiDay[];
  today: KpiDay;
  stuck: Array<{ ticket: string; since: string; hours: number }>;
  callbacks: { due: number; onTime: number; rate: number | null };
  speed: { medianMinutes: number | null; within24h: number; measured: number };
  score: { today: number | null; week: number | null; previousWeek: number | null; delta: number | null };
  penalties: { overdueOwned: number; stuck: number };
}

const METRICS: Array<{ key: keyof KpiTargets; metric: keyof KpiDay; count: [keyof KpiDay, keyof KpiDay]; label: string }> = [
  { key: 'reachRate', metric: 'reachRate', count: ['answered', 'calls'], label: 'نسبة الوصول للتاجر' },
  { key: 'slaOnTime', metric: 'slaOnTime', count: ['onTimeClosed', 'closed'], label: 'الإغلاق قبل المهلة' },
  { key: 'firstTouch', metric: 'firstTouch', count: ['firstTouchWithin', 'firstTouchTickets'], label: 'استلام خلال 24 ساعة' },
  { key: 'firstTouchResolution', metric: 'firstTouchResolution', count: ['firstTouchResolved', 'firstTouchTickets'], label: 'حل من أول لمسة' },
  { key: 'qualityClosure', metric: 'qualityClosure', count: ['qualityClosed', 'closed'], label: 'إغلاق سليم' },
];

function tone(value: number | null, target: number): 'good' | 'ok' | 'low' | 'none' {
  if (value === null) return 'none';
  if (value >= target) return 'good';
  if (value >= target * 0.75) return 'ok';
  return 'low';
}

function formatMinutes(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${formatNumber(minutes)} د`;
  const hours = minutes / 60;
  return hours < 48 ? `${formatNumber(Math.round(hours * 10) / 10)} س` : `${formatNumber(Math.round(hours / 24))} يوم`;
}

export function KpiPanel({ kpis }: { kpis: KpiData }) {
  const today = kpis.today;
  const score = kpis.score.today;
  const scoreTone = score === null ? 'none' : score >= 85 ? 'good' : score >= 65 ? 'ok' : 'low';
  return (
    <Panel title="مؤشرات جودة الدعم" subtitle="محسوبة تلقائياً من الاتصالات والتحديثات وبداية العمل والأشغال على الشيت. تحدث لحظياً.">
      <div className="kpi-grid">
        <div className="kpi-score" data-tone={scoreTone}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="50" className="kpi-ring-track" />
            <circle cx="60" cy="60" r="50" className="kpi-ring-value" style={{ strokeDashoffset: 314 - (314 * (score ?? 0)) / 100 }} />
          </svg>
          <div className="kpi-score-copy">
            <small>جودة اليوم</small>
            <strong>{score === null ? '—' : formatNumber(score)}</strong>
            <span>من 100</span>
          </div>
        </div>
        <div className="kpi-metrics">
          {METRICS.map(({ key, metric, count, label }) => {
            const value = today[metric] as number | null;
            const target = kpis.targets[key];
            const [part, whole] = count;
            return (
              <div className="kpi-metric" key={key} data-tone={tone(value, target)}>
                <div className="kpi-metric-head">
                  <span>{label}</span>
                  <b>{value === null ? '—' : `${formatNumber(value)}%`}</b>
                </div>
                <div className="kpi-bar">
                  <i style={{ width: `${Math.min(100, value ?? 0)}%` }} />
                  <em style={{ insetInlineStart: `${Math.min(100, target)}%` }} title={`الهدف ${target}%`} />
                </div>
                <small>الهدف {target}% · {formatNumber(today[part] as number)} من {formatNumber(today[whole] as number)}</small>
              </div>
            );
          })}
        </div>
      </div>
      <div className="kpi-extra">
        <div className="kpi-chip"><Gauge size={14} /><div><small>سرعة الاستلام (متوسط)</small><strong>{formatMinutes(kpis.speed.medianMinutes)}</strong></div></div>
        <div className="kpi-chip">{kpis.score.delta !== null && kpis.score.delta < 0 ? <TrendingDown size={14} /> : <TrendingUp size={14} />}<div><small>متوسط الجودة هذا الأسبوع</small><strong>{kpis.score.week === null ? '—' : formatNumber(kpis.score.week)}{kpis.score.delta !== null && <span className={kpis.score.delta >= 0 ? 'up' : 'down'}> ({kpis.score.delta >= 0 ? '+' : ''}{formatNumber(kpis.score.delta)} عن الأسبوع الماضي)</span>}</strong></div></div>
        <div className="kpi-chip"><Hourglass size={14} /><div><small>مواعيد الاتصال في وقتها</small><strong>{kpis.callbacks.rate === null ? '—' : `${formatNumber(kpis.callbacks.rate)}%`} <span>{formatNumber(kpis.callbacks.onTime)} من {formatNumber(kpis.callbacks.due)}</span></strong></div></div>
      </div>
      {(kpis.penalties.overdueOwned > 0 || kpis.stuck.length > 0) && (
        <div className="kpi-alerts">
          {kpis.penalties.overdueOwned > 0 && <span className="kpi-alert">تذاكر مسندة متأخرة: {formatNumber(kpis.penalties.overdueOwned)} <small>· −{formatNumber(kpis.penalties.overdueOwned * 3)} نقطة</small></span>}
          {kpis.stuck.length > 0 && <span className="kpi-alert">علقت عند التاجر أكثر من يومين: {formatNumber(kpis.stuck.length)} <small>· −{formatNumber(kpis.stuck.length * 2)} نقطة</small></span>}
        </div>
      )}
    </Panel>
  );
}
