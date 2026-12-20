import type { ReviewRecord } from "./types.ts";
import { assessContactSla } from "./sla.ts";

export interface DashboardMetrics {
  totalReviews: number;
  newReviews: number;
  inProgressReviews: number;
  closedReviews: number;
  overdueReviews: number;
  urgentReviews: number;
  waitingForMerchant: number;
  callsToday: number;
  unansweredCalls: number;
  closureRate: number;
  topStores: Array<{ store: string; count: number }>;
  repeatedStores: Array<{ store: string; count: number }>;
}

/** Pure computation over every input record; callers are responsible for fetching all pages first. */
export function calculateDashboardMetrics(
  records: readonly ReviewRecord[],
  now: string | Date,
  options: { topStoreLimit?: number; urgentWithinMs?: number } = {},
): DashboardMetrics {
  const nowDate = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(nowDate.getTime())) throw new Error("وقت التحليل غير صالح");
  const todayUtc = nowDate.toISOString().slice(0, 10);
  const repeatCutoff = nowDate.getTime() - 30 * 24 * 60 * 60 * 1000;
  const urgentWithinMs = options.urgentWithinMs ?? 6 * 60 * 60 * 1000;
  let newReviews = 0;
  let inProgressReviews = 0;
  let closedReviews = 0;
  let overdueReviews = 0;
  let urgentReviews = 0;
  let waitingForMerchant = 0;
  let callsToday = 0;
  let unansweredCalls = 0;
  const allStoreCounts = new Map<string, number>();
  const reportedStoreCounts = new Map<string, number>();
  const fallbackStoreCounts = new Map<string, number>();

  for (const record of records) {
    const status = record.status;
    if (status === "جديد") newReviews += 1;
    if (status === "قيد المتابعة") inProgressReviews += 1;
    if (status === "مغلق") closedReviews += 1;

    if (status !== "مغلق") {
      const sla = assessContactSla({
        firstSeenAt: record.firstSeenAt,
        legacyContactBefore: record.contactBefore,
        now: nowDate,
        dueSoonWithinMs: urgentWithinMs,
      });
      if (sla.state === "overdue") overdueReviews += 1;
      if (sla.state === "due_soon") urgentReviews += 1;
      if (record.callbackAt) waitingForMerchant += 1;
    }

    const store = record.store?.trim();
    if (store) {
      allStoreCounts.set(store, (allStoreCounts.get(store) ?? 0) + 1);
      const sourceCount = record.badReviews30Days;
      if (typeof sourceCount === "number" && Number.isInteger(sourceCount) && sourceCount >= 0) {
        reportedStoreCounts.set(store, Math.max(reportedStoreCounts.get(store) ?? 0, sourceCount));
      } else {
        const reviewTime = record.reviewDate ? Date.parse(record.reviewDate) : Number.NaN;
        if (Number.isFinite(reviewTime) && reviewTime >= repeatCutoff && reviewTime <= nowDate.getTime()) {
          fallbackStoreCounts.set(store, (fallbackStoreCounts.get(store) ?? 0) + 1);
        }
      }
    }

    for (const attempt of record.callAttempts ?? []) {
      if (Number.isFinite(Date.parse(attempt.attemptedAt)) && attempt.attemptedAt.slice(0, 10) === todayUtc) {
        callsToday += 1;
      }
      if (attempt.outcome === "no_answer") unansweredCalls += 1;
    }
  }

  const topStoreLimit = Math.max(0, Math.floor(options.topStoreLimit ?? 5));
  const repeatedStoreCounts = new Map<string, number>();
  for (const store of new Set([...reportedStoreCounts.keys(), ...fallbackStoreCounts.keys()])) {
    const count = reportedStoreCounts.get(store) ?? fallbackStoreCounts.get(store) ?? 0;
    if (count >= 2) repeatedStoreCounts.set(store, count);
  }
  return {
    totalReviews: records.length,
    newReviews,
    inProgressReviews,
    closedReviews,
    overdueReviews,
    urgentReviews,
    waitingForMerchant,
    callsToday,
    unansweredCalls,
    closureRate: records.length === 0 ? 0 : closedReviews / records.length,
    topStores: rankStores(allStoreCounts, topStoreLimit),
    repeatedStores: rankStores(repeatedStoreCounts, topStoreLimit),
  };
}

function rankStores(counts: Map<string, number>, limit: number): Array<{ store: string; count: number }> {
  return [...counts.entries()]
    .map(([store, count]) => ({ store, count }))
    .sort((a, b) => b.count - a.count || a.store.localeCompare(b.store))
    .slice(0, limit);
}
