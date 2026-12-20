import type { Review } from '../types.ts';

/** Administrative closure reasons (stored in Supabase, never written to the sheet). */
export const CLOSURE_REASONS = [
  'تم حل المشكلة وإرضاء التاجر',
  'التاجر لم يرد بعد 3 محاولات',
  'رقم الهاتف غير صحيح',
  'التاجر راضٍ فعلاً (خطأ في التقييم)',
  'المشكلة خارج نطاق الشركة',
  'تذكرة مكررة',
  'أخرى',
] as const;
export type ClosureReason = (typeof CLOSURE_REASONS)[number];
export const UNKNOWN_CLOSURE_REASON = 'غير محدد';

export function isClosureReason(value: string): value is ClosureReason {
  return (CLOSURE_REASONS as readonly string[]).includes(value);
}

export interface WeeklyReport {
  weekStart: string;
  weekEnd: string;
  total: number;
  newThisWeek: number;
  closedThisWeek: number;
  open: number;
  overdueOpen: number;
  merchantWait: number;
  answered: number;
  noAnswerClosed: number;
  dissatisfied: number;
  merchantAtRisk: number;
  contactedByWeek: Array<{ name: string; count: number }>;
  topReasons: Array<{ label: string; count: number }>;
  topStores: Array<{ store: string; count: number }>;
}

function tally(values: Array<string | null | undefined>, limit = 5): Array<{ label: string; count: number }> {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const key = (raw || '').trim();
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, limit);
}

/** Weekly summary of the review window; pure so it can be unit tested. */
export function buildWeeklyReport(records: readonly Review[], options: { startMs: number; endMs: number }): WeeklyReport {
  const inWeek = (value: string | null) => {
    const ms = value ? Date.parse(value) : Number.NaN;
    return Number.isFinite(ms) && ms >= options.startMs && ms < options.endMs;
  };
  const open = records.filter((review) => review.followupStatus !== 'مغلق');
  const closed = records.filter((review) => review.followupStatus === 'مغلق');
  const newThisWeek = records.filter((review) => inWeek(review.closedAt));
  const closedThisWeek = closed.filter((review) => inWeek(review.closedAt) || inWeek(review.contactedAt));
  return {
    weekStart: new Date(options.startMs).toISOString(),
    weekEnd: new Date(options.endMs).toISOString(),
    total: records.length,
    newThisWeek: newThisWeek.length,
    closedThisWeek: closedThisWeek.length,
    open: open.length,
    overdueOpen: open.filter((review) => review.slaState === 'overdue').length,
    merchantWait: records.filter((review) => review.operationalStatus === 'بانتظار رد التاجر').length,
    answered: records.filter((review) => (review.connectionStatus || '').startsWith('تم الرد')).length,
    noAnswerClosed: closedThisWeek.filter((review) => (review.connectionStatus || '').includes('3 محاولات')).length,
    dissatisfied: records.filter((review) => review.satisfaction === 'غير راضٍ').length,
    merchantAtRisk: records.filter((review) => (review.traderStatus || '').includes('يفكّر يوقف')).length,
    contactedByWeek: tally(closedThisWeek.map((review) => review.contactedBy)).map(({ label, count }) => ({ name: label, count })),
    topReasons: tally(records.map((review) => review.dissatisfactionReason)),
    topStores: tally(records.filter((review) => (review.badReviews30Days ?? 0) >= 2).map((review) => review.store))
      .map(({ label, count }) => ({ store: label, count })),
  };
}

/** ISO-8601 week key (e.g. 2026-W51) for the Tripoli calendar date of `date`. */
export function weekKeyTripoli(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const [year, month, day] = parts.split('-').map(Number);
  const local = new Date(Date.UTC(year, month - 1, day));
  const weekday = (local.getUTCDay() + 6) % 7; // Monday = 0
  const thursday = new Date(Date.UTC(year, month - 1, day + (3 - weekday)));
  const isoYear = thursday.getUTCFullYear();
  const jan1 = Date.UTC(isoYear, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / 86_400_000 / 7) + 1;
  return `${isoYear}-W${String(week).padStart(2, '0')}`;
}
