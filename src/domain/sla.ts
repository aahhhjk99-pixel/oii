export type SlaState = "unknown" | "on_track" | "due_soon" | "overdue";
export type SlaSource = "first_seen_at" | "legacy_contact_before" | "unknown";

export interface SlaAssessment {
  state: SlaState;
  source: SlaSource;
  arrivalTimeKnown: boolean;
  deadlineAt: string | null;
  /** Kept verbatim for old records so the source J value is not silently rewritten. */
  legacyContactBefore: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DUE_SOON_MS = 6 * 60 * 60 * 1000;

function parseTimestamp(value: string | null | undefined): number | null {
  if (!value || value.trim() === "") return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function assessContactSla(input: {
  firstSeenAt?: string | null;
  legacyContactBefore?: string | null;
  now?: string | Date;
  dueSoonWithinMs?: number;
}): SlaAssessment {
  const nowMs = input.now instanceof Date ? input.now.getTime() : Date.parse(input.now ?? new Date().toISOString());
  const firstSeenMs = parseTimestamp(input.firstSeenAt);
  const legacyValue = input.legacyContactBefore ?? null;

  if (Number.isFinite(nowMs) && firstSeenMs !== null) {
    const deadlineMs = firstSeenMs + DAY_MS;
    return {
      state: nowMs > deadlineMs ? "overdue" : classifyDeadline(deadlineMs, nowMs, input.dueSoonWithinMs),
      source: "first_seen_at",
      arrivalTimeKnown: true,
      deadlineAt: new Date(deadlineMs).toISOString(),
      legacyContactBefore: legacyValue,
    };
  }

  const legacyMs = parseTimestamp(legacyValue);
  if (Number.isFinite(nowMs) && legacyMs !== null) {
    return {
      state: nowMs > legacyMs ? "overdue" : classifyDeadline(legacyMs, nowMs, input.dueSoonWithinMs),
      source: "legacy_contact_before",
      arrivalTimeKnown: false,
      deadlineAt: legacyValue,
      legacyContactBefore: legacyValue,
    };
  }

  return {
    state: "unknown",
    source: "unknown",
    arrivalTimeKnown: false,
    deadlineAt: null,
    legacyContactBefore: legacyValue,
  };
}

function classifyDeadline(deadlineMs: number, nowMs: number, dueSoonWithinMs?: number): SlaState {
  return deadlineMs - nowMs <= (dueSoonWithinMs ?? DEFAULT_DUE_SOON_MS) ? "due_soon" : "on_track";
}
