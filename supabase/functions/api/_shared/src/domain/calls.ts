import { SHEET_LISTS } from '../data/sheetLists.ts';

export type CallOutcome = 'answered' | 'no_answer' | 'invalid_number' | 'callback_requested';
export const CALL_OUTCOMES: readonly CallOutcome[] = ['answered', 'no_answer', 'invalid_number', 'callback_requested'];
export const MAX_CALL_ATTEMPTS = 3;

/** Maps an attempt outcome + attempt number (1..3) to the Sheet connection-status list value. */
export function connectionStatusFor(outcome: CallOutcome, attemptNumber: number): string {
  if (outcome === 'answered') return 'تم الرد';
  if (outcome === 'invalid_number') return 'رقم غير صحيح';
  if (outcome === 'callback_requested') return 'طلب الاتصال لاحقاً';
  return attemptNumber >= MAX_CALL_ATTEMPTS ? 'لم يرد - 3 محاولات' : `لم يرد - محاولة ${attemptNumber}`;
}

/** Attempts are exhausted (close the follow-up) only after 3 unanswered calls. */
export function isCallExhausted(attempts: Array<{ outcome: string }>): boolean {
  return attempts.length >= MAX_CALL_ATTEMPTS && !attempts.some((attempt) => attempt.outcome === 'answered');
}

/** Callback is required for unanswered outcomes, forbidden for a reached merchant. */
export function requiresCallback(outcome: CallOutcome): boolean {
  return outcome === 'no_answer' || outcome === 'callback_requested';
}

export function isKnownConnectionStatus(value: string): boolean {
  return (SHEET_LISTS.connectionStatus as readonly string[]).includes(value);
}
