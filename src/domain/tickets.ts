import type { ReviewRecord } from "./types.ts";

export interface TicketIdentityReport {
  unique: boolean;
  duplicateTicketNumbers: string[];
  missingTicketCount: number;
}

/** Preserve ticket-number formatting (including leading zeroes); trim only surrounding whitespace. */
export function normalizeTicketNumber(value: ReviewRecord["ticketNumber"]): string | null {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim();
  return normalized.length === 0 ? null : normalized;
}

/** Re-scan the complete supplied dataset; no row number or offset is treated as identity. */
export function inspectTicketIdentities(records: readonly ReviewRecord[]): TicketIdentityReport {
  const counts = new Map<string, number>();
  let missingTicketCount = 0;

  for (const record of records) {
    const ticket = normalizeTicketNumber(record.ticketNumber);
    if (ticket === null) {
      missingTicketCount += 1;
      continue;
    }
    counts.set(ticket, (counts.get(ticket) ?? 0) + 1);
  }

  const duplicateTicketNumbers = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([ticket]) => ticket)
    .sort((a, b) => a.localeCompare(b));

  return {
    unique: duplicateTicketNumbers.length === 0 && missingTicketCount === 0,
    duplicateTicketNumbers,
    missingTicketCount,
  };
}

export type TicketResolution =
  | { safe: true; record: ReviewRecord }
  | { safe: false; reason: "missing_ticket_number" | "ticket_not_found" | "duplicate_ticket_number" };

/** Resolve by ticket number on the latest read, never by a remembered sheet row. */
export function resolveUniqueTicket(
  records: readonly ReviewRecord[],
  ticketNumber: string | number | null | undefined,
): TicketResolution {
  const target = normalizeTicketNumber(ticketNumber);
  if (target === null) return { safe: false, reason: "missing_ticket_number" };
  const matches = records.filter((record) => normalizeTicketNumber(record.ticketNumber) === target);
  if (matches.length === 0) return { safe: false, reason: "ticket_not_found" };
  if (matches.length > 1) return { safe: false, reason: "duplicate_ticket_number" };
  return { safe: true, record: matches[0]! };
}
