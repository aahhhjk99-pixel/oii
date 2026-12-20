import test from "node:test";
import assert from "node:assert/strict";
import { CLOSURE_REASONS, buildWeeklyReport, isClosureReason, weekKeyTripoli } from "../../src/domain/reports.ts";
import type { Review } from "../../src/types.ts";

const base = (overrides: Partial<Review>): Review => ({
  ticketNumber: "T1", orderCode: "", store: "متجر أ", category: "", ticketSubject: "", supportEmployee: "",
  stars: 1, badReviews30Days: 1, closedAt: null, contactBefore: null, contactedAt: null, connectionStatus: null,
  dissatisfactionReason: null, responsibleParty: null, issueOngoing: null, actionTaken: null, satisfaction: null,
  traderStatus: null, traderNotes: null, followupStatus: null, contactedBy: null, firstSeenAt: null,
  arrivalTimeKnown: false, slaState: "on_track", operationalStatus: "جديد", ...overrides,
});

test("closure reasons are a fixed list and validated", () => {
  assert.ok(CLOSURE_REASONS.includes("تذكرة مكررة"));
  assert.equal(isClosureReason("تذكرة مكررة"), true);
  assert.equal(isClosureReason("شي غير موجود"), false);
});

test("weekly report counts new, closed, open and merchant-wait tickets", () => {
  const now = Date.parse("2026-12-20T09:00:00Z");
  const records = [
    base({ ticketNumber: "A", closedAt: "2026-12-18T10:00:00Z", followupStatus: "مغلق", contactedAt: "2026-12-18T12:00:00Z", contactedBy: "علا", connectionStatus: "تم الرد", dissatisfactionReason: "تأخير التوصيل" }),
    base({ ticketNumber: "B", closedAt: "2026-12-01T10:00:00Z", followupStatus: "مغلق", contactedBy: "سراج" }),
    base({ ticketNumber: "C", closedAt: "2026-12-19T10:00:00Z", slaState: "overdue", traderStatus: "يفكّر يوقف التعامل" }),
    base({ ticketNumber: "D", closedAt: "2026-12-19T10:00:00Z", operationalStatus: "بانتظار رد التاجر", dissatisfactionReason: "تأخير التوصيل" }),
  ];
  const report = buildWeeklyReport(records, { startMs: now - 7 * 86_400_000, endMs: now });
  assert.equal(report.total, 4);
  assert.equal(report.newThisWeek, 3);
  assert.equal(report.closedThisWeek, 1);
  assert.equal(report.open, 2);
  assert.equal(report.overdueOpen, 1);
  assert.equal(report.merchantWait, 1);
  assert.equal(report.merchantAtRisk, 1);
  assert.deepEqual(report.contactedByWeek, [{ name: "علا", count: 1 }]);
  assert.equal(report.topReasons[0].label, "تأخير التوصيل");
});

test("week key follows the Tripoli calendar (Libya is UTC+2)", () => {
  assert.equal(weekKeyTripoli(new Date("2026-12-20T08:00:00Z")), "2026-W51");
  assert.equal(weekKeyTripoli(new Date("2026-12-21T08:00:00Z")), "2026-W52");
  assert.equal(weekKeyTripoli(new Date("2027-01-03T08:00:00Z")), "2026-W53");
});

import { buildReasonStats } from "../../src/domain/reports.ts";

test("reason stats group by issue type with stores, party and response speed", () => {
  const stats = buildReasonStats([
    base({ ticketNumber: "A", dissatisfactionReason: "تأخير التوصيل", store: "متجر أ", responsibleParty: "المندوبين", followupStatus: "مغلق", closedAt: "2026-12-18T10:00:00Z", contactedAt: "2026-12-18T12:00:00Z" }),
    base({ ticketNumber: "B", dissatisfactionReason: "تأخير التوصيل", store: "متجر أ" }),
    base({ ticketNumber: "C", dissatisfactionReason: "تأخير التوصيل", store: "متجر ب", followupStatus: "مغلق", closedAt: "2026-12-18T10:00:00Z", contactedAt: "2026-12-18T14:00:00Z" }),
    base({ ticketNumber: "D", dissatisfactionReason: "أسلوب موظف الدعم", store: "متجر ج" }),
    base({ ticketNumber: "E", dissatisfactionReason: "" }),
  ]);
  assert.equal(stats.length, 2);
  const first = stats[0];
  assert.equal(first.reason, "تأخير التوصيل");
  assert.equal(first.tickets, 3);
  assert.equal(first.open, 1);
  assert.equal(first.closedRate, 67);
  assert.equal(first.stores, 2);
  assert.equal(first.topStore, "متجر أ");
  assert.equal(first.topParty, "المندوبين");
  assert.equal(first.avgFirstResponseHours, 3);
});
