/**
 * Support-ticket KPIs per employee, computed live from the existing logs:
 * call attempts, successful sheet writes (audit), merchant-wait rows, work starts and the sheet itself.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Review } from '../src/types.ts';

export const KPI_DAY_MS = 86_400_000;
export const KPI_OFFSET_MS = 2 * 3_600_000; // Libya time (UTC+2)
export const kpiDayKey = (ms: number) => new Date(ms + KPI_OFFSET_MS).toISOString().slice(0, 10);
export const kpiDayStart = (key: string) => Date.parse(`${key}T00:00:00Z`) - KPI_OFFSET_MS;

export interface KpiTargets {
  reachRate: number;          // answered ÷ attempts
  slaOnTime: number;          // closed before the "contact before" deadline
  firstTouch: number;         // first touch within 24h of the review
  firstTouchResolution: number; // closed with ≤2 attempts and no merchant wait
  qualityClosure: number;     // closed with issue resolved and satisfaction recorded
}

export const DEFAULT_KPI_TARGETS: KpiTargets = { reachRate: 80, slaOnTime: 90, firstTouch: 70, firstTouchResolution: 50, qualityClosure: 80 };
const TARGET_KEYS = Object.keys(DEFAULT_KPI_TARGETS) as Array<keyof KpiTargets>;
const STUCK_AFTER_MS = 2 * KPI_DAY_MS;
const CALLBACK_GRACE_MS = 2 * 3_600_000;
const FIRST_TOUCH_WITHIN_MS = KPI_DAY_MS;

export function normalizeTargets(raw: unknown): KpiTargets {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return Object.fromEntries(TARGET_KEYS.map((key) => {
    const value = Number(source[key]);
    return [key, Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : DEFAULT_KPI_TARGETS[key]];
  })) as unknown as KpiTargets;
}

export async function loadKpiTargets(admin: SupabaseClient): Promise<KpiTargets> {
  try {
    const { data } = await admin.from('kpi_settings').select('targets').eq('id', 1).maybeSingle();
    return normalizeTargets(data?.targets);
  } catch {
    return { ...DEFAULT_KPI_TARGETS };
  }
}

export interface KpiDay {
  date: string;
  calls: number;
  answered: number;
  reachRate: number | null;
  closed: number;
  onTimeClosed: number;
  slaOnTime: number | null;
  firstTouchTickets: number;
  firstTouchWithin: number;
  firstTouch: number | null;
  firstTouchResolved: number;
  firstTouchResolution: number | null;
  qualityClosed: number;
  qualityClosure: number | null;
  callbacksDue: number;
  callbacksOnTime: number;
  score: number | null;
}

export interface KpiResult {
  targets: KpiTargets;
  days: KpiDay[];
  today: KpiDay;
  stuck: Array<{ ticket: string; since: string; hours: number }>;
  callbacks: { due: number; onTime: number; rate: number | null };
  speed: { medianMinutes: number | null; within24h: number; measured: number };
  score: { today: number | null; week: number | null; previousWeek: number | null; delta: number | null };
}

const WEIGHTS: Array<[keyof KpiTargets, keyof KpiDay]> = [
  ['reachRate', 'reachRate'], ['slaOnTime', 'slaOnTime'], ['firstTouch', 'firstTouch'],
  ['firstTouchResolution', 'firstTouchResolution'], ['qualityClosure', 'qualityClosure'],
];

function scoreOf(day: KpiDay): number | null {
  let weight = 0;
  let total = 0;
  for (const [target, metric] of WEIGHTS) {
    const value = day[metric] as number | null;
    if (value === null) continue;
    weight += DEFAULT_KPI_WEIGHTS[target];
    total += value * DEFAULT_KPI_WEIGHTS[target];
  }
  return weight ? Math.round((total / weight) * 10) / 10 : null;
}
export const DEFAULT_KPI_WEIGHTS: Record<keyof KpiTargets, number> = {
  reachRate: 20, slaOnTime: 25, firstTouch: 25, firstTouchResolution: 15, qualityClosure: 15,
};

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

function emptyDay(date: string): KpiDay {
  return {
    date, calls: 0, answered: 0, reachRate: null, closed: 0, onTimeClosed: 0, slaOnTime: null,
    firstTouchTickets: 0, firstTouchWithin: 0, firstTouch: null, firstTouchResolved: 0, firstTouchResolution: null,
    qualityClosed: 0, qualityClosure: null, callbacksDue: 0, callbacksOnTime: 0, score: null,
  };
}

/** Closure quality from the sheet (current values, overlaid with the values written at closure). */
export function closureQuality(review: Review | undefined, written: Record<string, string | null> | null): boolean {
  const issue = written?.issueOngoing ?? review?.issueOngoing ?? null;
  const satisfaction = (written?.satisfaction ?? review?.satisfaction ?? '').toString().trim();
  return issue === 'لا' && satisfaction.length > 0;
}

export function closureOnTime(review: Review | undefined, closedAtMs: number): boolean | null {
  const deadline = review?.contactBefore ? Date.parse(review.contactBefore) : Number.NaN;
  if (!Number.isFinite(deadline)) return null;
  return closedAtMs <= deadline;
}

export async function computeAgentKpis(admin: SupabaseClient, userId: string, options: {
  records: Review[];
  days: number;
  now?: number;
}): Promise<KpiResult> {
  const nowMs = options.now ?? Date.now();
  const todayKey = kpiDayKey(nowMs);
  const firstKey = kpiDayKey(kpiDayStart(todayKey) - (options.days - 1) * KPI_DAY_MS);
  const since = new Date(kpiDayStart(firstKey)).toISOString();
  const byTicket = new Map(options.records.map((review) => [review.ticketNumber, review]));

  const [targets, callsResult, startsResult, writesResult, waitResult] = await Promise.all([
    loadKpiTargets(admin),
    admin.from('call_attempts').select('ticket_number,outcome,attempt_number,attempted_at,callback_at').eq('performed_by', userId).gte('attempted_at', since).order('attempt_number').limit(5000),
    admin.from('ticket_work_starts').select('ticket_number,started_at').eq('started_by', userId).limit(5000),
    admin.from('audit_events').select('ticket_number,new_values,created_at').eq('actor_user_id', userId).eq('event_type', 'write_succeeded').eq('outcome', 'success').gte('created_at', since).limit(5000),
    admin.from('ticket_merchant_wait').select('ticket_number,created_at').eq('set_by', userId).limit(5000),
  ]);

  const days = new Map<string, KpiDay>();
  for (let i = 0; i < options.days; i += 1) {
    const key = kpiDayKey(kpiDayStart(todayKey) - (options.days - 1 - i) * KPI_DAY_MS);
    days.set(key, emptyDay(key));
  }
  const dayFor = (ms: number) => days.get(kpiDayKey(ms));

  const calls = callsResult.data || [];
  const writes = writesResult.data || [];
  const starts = startsResult.data || [];
  const waits = waitResult.data || [];

  for (const call of calls) {
    const day = dayFor(Date.parse(call.attempted_at));
    if (!day) continue;
    day.calls += 1;
    if (call.outcome === 'answered') day.answered += 1;
  }

  // Callbacks honoured: a later attempt within the 2h grace window of the promised time.
  let due = 0; let onTime = 0;
  for (const call of calls) {
    if (!call.callback_at) continue;
    due += 1;
    const promised = Date.parse(call.callback_at);
    const honored = calls.some((next) => next.ticket_number === call.ticket_number && next.attempt_number > call.attempt_number
      && Date.parse(next.attempted_at) >= promised && Date.parse(next.attempted_at) <= promised + CALLBACK_GRACE_MS);
    if (honored) {
      onTime += 1;
      const day = dayFor(Date.parse(call.attempted_at));
      if (day) day.callbacksOnTime += 1;
    }
    const dueDay = dayFor(Date.parse(call.attempted_at));
    if (dueDay) dueDay.callbacksDue += 1;
  }

  // Closures by this employee (sheet write that set follow-up status to "مغلق").
  const closuresByTicket = new Map<string, number>();
  for (const write of writes) {
    const closed = (write.new_values as Record<string, string | null> | null)?.followupStatus === 'مغلق';
    if (!closed || !write.ticket_number) continue;
    const at = Date.parse(write.created_at);
    closuresByTicket.set(write.ticket_number, at);
    const day = dayFor(at);
    if (!day) continue;
    day.closed += 1;
    const review = byTicket.get(write.ticket_number);
    if (closureOnTime(review, at)) day.onTimeClosed += 1;
    if (closureQuality(review, write.new_values as Record<string, string | null> | null)) day.qualityClosed += 1;
  }

  // First touch by this employee: earliest of work start, first call, first successful write.
  const firstTouch = new Map<string, number>();
  const mark = (ticket: string | null, ms: number) => {
    if (!ticket || !Number.isFinite(ms)) return;
    const current = firstTouch.get(ticket);
    if (current === undefined || ms < current) firstTouch.set(ticket, ms);
  };
  for (const start of starts) mark(start.ticket_number, Date.parse(start.started_at));
  for (const call of calls) mark(call.ticket_number, Date.parse(call.attempted_at));
  for (const write of writes) mark(write.ticket_number, Date.parse(write.created_at));

  const attemptsByTicket = new Map<string, number>();
  for (const call of calls) attemptsByTicket.set(call.ticket_number, Math.max(attemptsByTicket.get(call.ticket_number) || 0, call.attempt_number));
  const waitTickets = new Set(waits.map((row) => row.ticket_number));
  const speeds: number[] = [];

  for (const [ticket, touchedAt] of firstTouch) {
    const day = dayFor(touchedAt);
    if (!day) continue;
    day.firstTouchTickets += 1;
    const review = byTicket.get(ticket);
    const reviewAt = review?.closedAt ? Date.parse(review.closedAt) : Number.NaN;
    if (Number.isFinite(reviewAt) && touchedAt >= reviewAt - KPI_DAY_MS) {
      speeds.push(touchedAt - reviewAt);
      if (touchedAt - reviewAt <= FIRST_TOUCH_WITHIN_MS) day.firstTouchWithin += 1;
    }
    const resolvedFromFirstTouch = (closuresByTicket.has(ticket) || review?.followupStatus === 'مغلق')
      && (attemptsByTicket.get(ticket) || 0) <= 2 && !waitTickets.has(ticket);
    if (resolvedFromFirstTouch) day.firstTouchResolved += 1;
  }

  const list = [...days.values()];
  for (const day of list) {
    day.reachRate = pct(day.answered, day.calls);
    day.slaOnTime = pct(day.onTimeClosed, day.closed);
    day.firstTouch = pct(day.firstTouchWithin, day.firstTouchTickets);
    day.firstTouchResolution = pct(day.firstTouchResolved, day.firstTouchTickets);
    day.qualityClosure = pct(day.qualityClosed, day.closed);
    day.score = scoreOf(day);
  }

  const stuck = waits
    .filter((row) => nowMs - Date.parse(row.created_at) > STUCK_AFTER_MS
      && !calls.some((call) => call.ticket_number === row.ticket_number && Date.parse(call.attempted_at) > Date.parse(row.created_at)))
    .map((row) => ({ ticket: row.ticket_number, since: row.created_at, hours: Math.floor((nowMs - Date.parse(row.created_at)) / 3_600_000) }))
    .sort((a, b) => b.hours - a.hours);

  const today = days.get(todayKey) || emptyDay(todayKey);
  const weekScores = list.slice(-7).map((day) => day.score).filter((value): value is number => value !== null);
  const previousScores = list.slice(-14, -7).map((day) => day.score).filter((value): value is number => value !== null);
  const avg = (values: number[]) => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : null);
  const week = avg(weekScores);
  const previousWeek = avg(previousScores);
  speeds.sort((a, b) => a - b);

  return {
    targets,
    days: list,
    today,
    stuck,
    callbacks: { due, onTime, rate: pct(onTime, due) },
    speed: {
      medianMinutes: speeds.length ? Math.round(speeds[Math.floor(speeds.length / 2)] / 60_000) : null,
      within24h: speeds.filter((value) => value <= FIRST_TOUCH_WITHIN_MS).length,
      measured: speeds.length,
    },
    score: {
      today: today.score,
      week,
      previousWeek,
      delta: week !== null && previousWeek !== null ? Math.round((week - previousWeek) * 10) / 10 : null,
    },
  };
}
