import { apiFetch } from './api';

export type CallOutcome = 'answered' | 'no_answer' | 'invalid_number' | 'callback_requested';

export const CALL_OUTCOME_LABELS: Record<string, string> = {
  answered: 'تم الرد',
  no_answer: 'لم يرد',
  invalid_number: 'رقم غير صحيح',
  callback_requested: 'طلب الاتصال لاحقاً',
};

interface CallResponse {
  status: string;
  message?: string;
  attemptsUsed?: number;
  suggestClose?: boolean;
  sheetUpdate: {
    changes: Record<string, string>;
    expectedValues: Record<string, string | null>;
  } | null;
}

export interface LoggedCall {
  message: string;
  sheetMessage: string;
  sheetWritten: boolean;
  suggestClose: boolean;
  attemptsUsed: number | null;
}

/**
 * Records one call attempt (1..3) and, when the server returns the matching
 * Sheet values, writes K/L/U through the existing guarded follow-up endpoint.
 * The attempt is stored even if the Sheet write is refused, and the reason is
 * returned so the user knows what still needs to be done manually.
 */
export async function logCallAttempt(
  ticketNumber: string,
  token: string | undefined,
  input: { outcome: CallOutcome; notes: string; callbackAt: string | null },
): Promise<LoggedCall> {
  const result = await apiFetch<CallResponse>(`/api/reviews/${encodeURIComponent(ticketNumber)}/calls`, token, {
    method: 'POST',
    body: JSON.stringify({
      requestId: crypto.randomUUID(),
      outcome: input.outcome,
      notes: input.notes,
      callbackAt: input.callbackAt,
      attemptedAt: new Date().toISOString(),
    }),
  });
  let sheetMessage = 'لم يُرسل تحديث للشيت.';
  let sheetWritten = false;
  if (result.sheetUpdate) {
    try {
      const write = await apiFetch<{ message: string }>(`/api/reviews/${encodeURIComponent(ticketNumber)}/updates`, token, {
        method: 'POST',
        body: JSON.stringify({ requestId: crypto.randomUUID(), ...result.sheetUpdate }),
      });
      sheetMessage = write.message || 'تم تحديث خلايا الاتصال في الشيت.';
      sheetWritten = true;
    } catch (reason) {
      sheetMessage = `حُفظت المحاولة، لكن تعذر تحديث الشيت: ${reason instanceof Error ? reason.message : 'خطأ غير معروف'}`;
    }
  }
  return {
    message: result.message || 'تم تسجيل المحاولة.',
    sheetMessage,
    sheetWritten,
    suggestClose: result.suggestClose === true,
    attemptsUsed: typeof result.attemptsUsed === 'number' ? result.attemptsUsed : null,
  };
}
