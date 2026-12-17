import test from "node:test";
import assert from "node:assert/strict";
import { closeFollowup, deriveOperationalStatus, recordCallAttempt, startFollowup } from "../../src/domain/followup.ts";
import type { FollowupState } from "../../src/domain/followup.ts";

const base: FollowupState = { status: "جديد", attempts: [] };
const call = (at: string, outcome: "no_answer" | "answered" = "no_answer", notes?: string) => ({
  attemptedAt: at,
  outcome,
  ...(notes ? { notes } : {}),
});

test("follow-up transitions through three unanswered attempts at distinct times", () => {
  let state = startFollowup(base);
  state = recordCallAttempt(state, call("2026-12-16T08:00:00.000Z"));
  assert.equal(state.connectionStatus, "لم يرد - محاولة 1");
  state = recordCallAttempt(state, call("2026-12-16T09:00:00.000Z"));
  assert.equal(state.connectionStatus, "لم يرد - محاولة 2");
  state = recordCallAttempt(state, call("2026-12-16T10:00:00.000Z"));
  assert.equal(state.connectionStatus, "لم يرد - 3 محاولات");
  assert.equal(state.attempts.length, 3);
  assert.throws(() => recordCallAttempt(state, call("2026-12-16T11:00:00.000Z")), /اكتملت/);
  assert.equal(closeFollowup({ state, issueOngoing: true }).status, "مغلق");
});

test("repeated call timestamps are rejected and callback status is operational only", () => {
  let state = recordCallAttempt(startFollowup(base), call("2026-12-16T08:00:00.000Z"));
  assert.throws(() => recordCallAttempt(state, call("2026-12-16T08:00:00.000Z")), /أوقات مختلفة/);
  state = recordCallAttempt(state, {
    attemptedAt: "2026-12-16T09:00:00.000Z",
    outcome: "callback_requested",
    callbackAt: "2026-12-17T09:00:00.000Z",
  });
  assert.equal(state.status, "قيد المتابعة");
  assert.equal(deriveOperationalStatus(state), "بانتظار رد التاجر");
});

test("response closure requires an action and a plan when the problem remains open", () => {
  const answered = recordCallAttempt(startFollowup(base), call("2026-12-16T08:00:00.000Z", "answered"));
  assert.throws(() => closeFollowup({ state: answered, issueOngoing: false }), /الإجراء المتخذ/);
  assert.throws(() => closeFollowup({ state: answered, actionTaken: "إعادة فتح تذكرة", issueOngoing: true }), /خطة متابعة/);
  assert.equal(closeFollowup({
    state: answered,
    actionTaken: "إعادة فتح تذكرة",
    issueOngoing: true,
    hasFollowupPlan: true,
  }).status, "مغلق");
});

test("sheet connection status supports closure when call-attempt history is unavailable", () => {
  const answered: FollowupState = { status: "قيد المتابعة", attempts: [], connectionStatus: "تم الرد" };
  assert.throws(() => closeFollowup({ state: answered, issueOngoing: false }), /الإجراء المتخذ/);
  assert.equal(closeFollowup({ state: answered, actionTaken: "اعتذار وتوضيح", issueOngoing: false }).status, "مغلق");

  const exhausted: FollowupState = { status: "قيد المتابعة", attempts: [], connectionStatus: "لم يرد - 3 محاولات" };
  assert.equal(closeFollowup({ state: exhausted, issueOngoing: false }).status, "مغلق");
});

test("compensation promises are blocked but recording a claim alone is allowed", () => {
  assert.throws(() => recordCallAttempt(startFollowup(base), call(
    "2026-12-16T08:00:00.000Z", "answered", "أوعدك سنعوضك غداً",
  )), /يُمنع وعد/);
  const answered = recordCallAttempt(startFollowup(base), call("2026-12-16T08:00:00.000Z", "answered"));
  assert.throws(() => closeFollowup({
    state: answered,
    actionTaken: "سنعوضك",
    issueOngoing: false,
  }), /يُمنع وعد/);
  assert.equal(closeFollowup({
    state: answered,
    actionTaken: "تسجيل المطالبة وتحويلها للجهة المخولة",
    issueOngoing: false,
  }).status, "مغلق");
});
