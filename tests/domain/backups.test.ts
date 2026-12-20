import test from "node:test";
import assert from "node:assert/strict";
import { changedColumns, fingerprintOf, normalizeFollowupValues } from "../../server/backups.ts";

test("fingerprint changes when any follow-up column is edited", () => {
  const values = normalizeFollowupValues({ L: "تم الرد", T: "قيد المتابعة" });
  assert.equal(Object.keys(values).length, 11);
  assert.equal(fingerprintOf(values), fingerprintOf({ ...values }));
  assert.notEqual(fingerprintOf(values), fingerprintOf({ ...values, T: "مغلق" }));
});

test("changed columns reports only edited cells", () => {
  const before = normalizeFollowupValues({ Q: "راضٍ", S: "ملاحظة" });
  const after = normalizeFollowupValues({ Q: "غير راضٍ", S: "ملاحظة" });
  assert.deepEqual(changedColumns(before, after), ["Q"]);
});
