import test from "node:test";
import assert from "node:assert/strict";
import { buildCellUpdates, containsCompensationPromise, groupContiguousCellUpdates } from "../../src/domain/sheet-writes.ts";

test("only allow-listed K:U fields produce updates", () => {
  const updates = buildCellUpdates({
    connectionStatus: "تم الرد",
    issueOngoing: true,
    contactedBy: "موظف تجريبي",
  });
  assert.deepEqual(updates.map(({ column }) => column), ["L", "O", "U"]);
  assert.deepEqual(groupContiguousCellUpdates(updates), [
    { startColumn: "L", endColumn: "L", values: ["تم الرد"] },
    { startColumn: "O", endColumn: "O", values: [true] },
    { startColumn: "U", endColumn: "U", values: ["موظف تجريبي"] },
  ]);
});

test("contiguous cells group without filling gaps; static and unknown fields are rejected", () => {
  const grouped = groupContiguousCellUpdates(buildCellUpdates({ contactedAt: "2026-12-16T12:00:00Z", connectionStatus: "تم الرد", dissatisfactionReason: "تأخير التوصيل" }));
  assert.deepEqual(grouped, [{ startColumn: "K", endColumn: "M", values: ["2026-12-16T12:00:00Z", "تم الرد", "تأخير التوصيل"] }]);
  assert.throws(() => buildCellUpdates({ ticketNumber: "T-1", contactedAt: "2026-12-16" }), /غير مسموح/);
  assert.throws(() => buildCellUpdates({ A: "تاريخ أصلي" }), /غير مسموح/);
  assert.throws(() => buildCellUpdates({}), /لا توجد خلايا/);
});

test("no compensation promise is accepted in writable notes or actions", () => {
  assert.equal(containsCompensationPromise("سنعوضك بكامل المبلغ"), true);
  assert.equal(containsCompensationPromise("تم تسجيل مطالبتك بالتعويض للتحويل للجهة المختصة"), false);
  assert.throws(() => buildCellUpdates({ traderNotes: "أوعدك بتعويض" }), /يُمنع وعد/);
});
