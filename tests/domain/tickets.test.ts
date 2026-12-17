import test from "node:test";
import assert from "node:assert/strict";
import { inspectTicketIdentities, normalizeTicketNumber, resolveUniqueTicket } from "../../src/domain/tickets.ts";
import type { ReviewRecord } from "../../src/domain/types.ts";

const review = (ticketNumber: string | number | null): ReviewRecord => ({ ticketNumber });

test("ticket identity uses ticket number, trims whitespace, and preserves leading zeroes", () => {
  assert.equal(normalizeTicketNumber("  0007 "), "0007");
  assert.equal(normalizeTicketNumber(7), "7");
  const report = inspectTicketIdentities([review(" 8 "), review("08")]);
  assert.equal(report.unique, true);
  assert.deepEqual(report.duplicateTicketNumbers, []);
});

test("duplicate or missing ticket identifiers are review blockers", () => {
  const report = inspectTicketIdentities([review("T-42"), review(" T-42 "), review(null), review("")]);
  assert.deepEqual(report, {
    unique: false,
    duplicateTicketNumbers: ["T-42"],
    missingTicketCount: 2,
  });
  assert.deepEqual(resolveUniqueTicket([review("T-42"), review("T-42")], "T-42"), {
    safe: false,
    reason: "duplicate_ticket_number",
  });
});

test("latest ticket lookup never uses row number and returns only unambiguous matches", () => {
  const records = [review("A-1"), review("B-2")];
  const resolved = resolveUniqueTicket(records, "B-2");
  assert.equal(resolved.safe, true);
  if (resolved.safe) assert.equal(resolved.record.ticketNumber, "B-2");
  assert.deepEqual(resolveUniqueTicket(records, "missing"), { safe: false, reason: "ticket_not_found" });
  assert.deepEqual(resolveUniqueTicket(records, null), { safe: false, reason: "missing_ticket_number" });
});
