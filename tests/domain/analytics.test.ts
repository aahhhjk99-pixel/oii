import test from "node:test";
import assert from "node:assert/strict";
import { calculateDashboardMetrics } from "../../src/domain/analytics.ts";
import type { ReviewRecord } from "../../src/domain/types.ts";

const now = "2026-12-16T12:00:00.000Z";

test("metrics include the complete data array, including records well beyond common sheet limits", () => {
  const records: ReviewRecord[] = Array.from({ length: 6007 }, (_, index) => ({
    ticketNumber: `SYN-${index}`,
    store: index >= 6000 ? "متجر تجريبي متكرر" : `متجر-${index % 7}`,
    reviewDate: index >= 6000 ? "2026-12-10T10:00:00.000Z" : "2026-11-01T10:00:00.000Z",
    status: index === 6006 ? "مغلق" : index % 2 === 0 ? "جديد" : "قيد المتابعة",
    firstSeenAt: index === 0 ? "2026-12-14T10:00:00.000Z" : "2026-12-16T10:00:00.000Z",
    callbackAt: index === 6005 ? "2026-12-17T10:00:00.000Z" : null,
    callAttempts: index === 6004 ? [
      { attemptedAt: "2026-12-16T08:00:00.000Z", outcome: "no_answer" },
      { attemptedAt: "2026-12-15T08:00:00.000Z", outcome: "answered" },
    ] : [],
  }));
  const metrics = calculateDashboardMetrics(records, now);
  assert.equal(metrics.totalReviews, 6007);
  assert.equal(metrics.newReviews + metrics.inProgressReviews + metrics.closedReviews, 6007);
  assert.equal(metrics.overdueReviews, 1);
  assert.equal(metrics.waitingForMerchant, 1);
  assert.equal(metrics.callsToday, 1);
  assert.equal(metrics.unansweredCalls, 1);
  assert.equal(metrics.closedReviews, 1);
  assert.equal(metrics.closureRate, 1 / 6007);
  assert.equal(metrics.repeatedStores[0]?.store, "متجر تجريبي متكرر");
  assert.equal(metrics.repeatedStores[0]?.count, 7);
});

test("reported 30-day counts from source column I take precedence over date-based estimates", () => {
  const metrics = calculateDashboardMetrics([
    { ticketNumber: "A", store: "متجر النورس", reviewDate: "2020-01-01T00:00:00.000Z", badReviews30Days: 3 },
    { ticketNumber: "B", store: "متجر النورس", reviewDate: "2020-01-02T00:00:00.000Z", badReviews30Days: 4 },
    { ticketNumber: "D", store: "متجر النورس", reviewDate: "2026-12-15T10:00:00.000Z", badReviews30Days: null },
    { ticketNumber: "C", store: "متجر آخر", reviewDate: "2020-01-03T00:00:00.000Z", badReviews30Days: 2 },
  ], now);

  assert.deepEqual(metrics.repeatedStores, [
    { store: "متجر النورس", count: 4 },
    { store: "متجر آخر", count: 2 },
  ]);
});

test("empty dataset has safe zero metrics", () => {
  assert.deepEqual(calculateDashboardMetrics([], now), {
    totalReviews: 0,
    newReviews: 0,
    inProgressReviews: 0,
    closedReviews: 0,
    overdueReviews: 0,
    urgentReviews: 0,
    waitingForMerchant: 0,
    callsToday: 0,
    unansweredCalls: 0,
    closureRate: 0,
    topStores: [],
    repeatedStores: [],
  });
});
