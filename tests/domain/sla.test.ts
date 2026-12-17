import test from "node:test";
import assert from "node:assert/strict";
import { assessContactSla } from "../../src/domain/sla.ts";

const now = "2026-12-16T12:00:00.000Z";

test("new reviews use exactly 24 hours after first_seen_at", () => {
  const assessment = assessContactSla({ firstSeenAt: "2026-12-15T12:00:00.000Z", now });
  assert.equal(assessment.arrivalTimeKnown, true);
  assert.equal(assessment.source, "first_seen_at");
  assert.equal(assessment.deadlineAt, "2026-12-16T12:00:00.000Z");
  assert.equal(assessment.state, "due_soon");
  assert.equal(assessContactSla({ firstSeenAt: "2026-12-15T11:59:59.000Z", now }).state, "overdue");
  assert.equal(assessContactSla({ firstSeenAt: "2026-12-16T13:00:00.000Z", now }).state, "on_track");
});

test("legacy records retain J deadline but never infer a historical arrival timestamp", () => {
  const assessment = assessContactSla({
    legacyContactBefore: "2026-12-16T22:00:00.000Z",
    now,
  });
  assert.equal(assessment.arrivalTimeKnown, false);
  assert.equal(assessment.source, "legacy_contact_before");
  assert.equal(assessment.deadlineAt, "2026-12-16T22:00:00.000Z");
  assert.equal(assessment.legacyContactBefore, "2026-12-16T22:00:00.000Z");
  assert.equal(assessment.state, "on_track");
});

test("missing or malformed timestamps remain explicitly unknown", () => {
  assert.deepEqual(assessContactSla({ now, legacyContactBefore: null }), {
    state: "unknown",
    source: "unknown",
    arrivalTimeKnown: false,
    deadlineAt: null,
    legacyContactBefore: null,
  });
  assert.equal(assessContactSla({ firstSeenAt: "not-a-date", now }).state, "unknown");
});
