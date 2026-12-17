import test from "node:test";
import assert from "node:assert/strict";
import { authorizeAction, requireAction, reviewActionContext } from "../../src/domain/access-control.ts";
import type { Actor } from "../../src/domain/types.ts";

const actor = (role: Actor["role"], active = true): Actor => ({ role, active });

 test("all five roles have intended read and mutation boundaries", () => {
  for (const role of ["system_admin", "company_manager", "quality_manager", "review_agent", "viewer"] as const) {
    assert.equal(authorizeAction(actor(role), "reviews.read").allowed, true, `${role} can read reviews`);
    assert.equal(authorizeAction(actor(role), "reviews.delete").allowed, false, `${role} cannot delete reviews`);
    assert.equal(authorizeAction(actor(role), "audit.modify").allowed, false, `${role} cannot change audit records`);
  }

  assert.equal(authorizeAction(actor("system_admin"), "users.manage").allowed, true);
  assert.equal(authorizeAction(actor("system_admin"), "sync.manage").allowed, true);
  assert.equal(authorizeAction(actor("company_manager"), "reports.read").allowed, true);
  assert.equal(authorizeAction(actor("company_manager"), "settings.manage").allowed, false);
  assert.equal(authorizeAction(actor("quality_manager"), "calls.read").allowed, true);
  assert.equal(authorizeAction(actor("quality_manager"), "users.manage").allowed, false);
  assert.equal(authorizeAction(actor("review_agent"), "calls.record").allowed, true);
  assert.equal(authorizeAction(actor("review_agent"), "users.manage").allowed, false);
  assert.equal(authorizeAction(actor("viewer"), "dashboard.read").allowed, true);
  assert.equal(authorizeAction(actor("viewer"), "followup.update").allowed, false);
});

test("quality manager writes require escalated or repeated case context", () => {
  assert.deepEqual(authorizeAction(actor("quality_manager"), "followup.update"), {
    allowed: false,
    reason: "outside_quality_scope",
  });
  assert.equal(authorizeAction(actor("quality_manager"), "followup.update", { badReviewsInThirtyDays: 2 }).allowed, true);
  assert.equal(authorizeAction(actor("quality_manager"), "calls.record", { escalated: true }).allowed, true);
});

test("quality scope derives escalation and repeat count from the current review", () => {
  assert.deepEqual(reviewActionContext({ actionTaken: "لا يوجد إجراء", traderStatus: "مستمر", badReviews30Days: 1 }), {
    escalated: false,
    badReviewsInThirtyDays: 1,
  });
  assert.equal(authorizeAction(actor("quality_manager"), "followup.update", reviewActionContext({
    actionTaken: "اعتذار وتوضيح", traderStatus: "مستمر", badReviews30Days: 1,
  })).allowed, false);
  assert.equal(authorizeAction(actor("quality_manager"), "followup.update", reviewActionContext({
    actionTaken: "تصعيد لمدير الجودة", traderStatus: "مستمر", badReviews30Days: 1,
  })).allowed, true);
  assert.equal(authorizeAction(actor("quality_manager"), "followup.update", reviewActionContext({
    actionTaken: "لا يوجد إجراء", traderStatus: "مستمر", badReviews30Days: 2,
  })).allowed, true);
});

test("inactive and missing actors are denied before action dispatch", () => {
  assert.deepEqual(authorizeAction(actor("system_admin", false), "users.manage"), {
    allowed: false,
    reason: "inactive_account",
  });
  assert.equal(requireAction(undefined, "reviews.read").allowed, false);
});
