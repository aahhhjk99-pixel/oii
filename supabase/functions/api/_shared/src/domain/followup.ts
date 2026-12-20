import type { CallAttempt, CallOutcome, ConnectionStatus, ReviewStatus } from "./types.ts";
import { containsCompensationPromise } from "./sheet-writes.ts";

export interface FollowupState {
  status: ReviewStatus;
  attempts: readonly CallAttempt[];
  connectionStatus?: ConnectionStatus | null;
  callbackAt?: string | null;
}

export type OperationalStatus = ReviewStatus | "بانتظار رد التاجر";

export function startFollowup(state: FollowupState): FollowupState {
  if (state.status !== "جديد") throw new Error("لا يمكن بدء المتابعة إلا للحالة الجديدة");
  return { ...state, status: "قيد المتابعة" };
}

export function recordCallAttempt(
  state: FollowupState,
  attempt: CallAttempt,
): FollowupState {
  if (state.status === "مغلق") throw new Error("لا يمكن تسجيل اتصال لمتابعة مغلقة");
  const timestamp = Date.parse(attempt.attemptedAt);
  if (!Number.isFinite(timestamp)) throw new Error("وقت الاتصال غير صالح");
  if (state.attempts.some((existing) => Date.parse(existing.attemptedAt) === timestamp)) {
    throw new Error("يجب أن تكون محاولات الاتصال في أوقات مختلفة");
  }
  if (attempt.notes && containsCompensationPromise(attempt.notes)) {
    throw new Error("يُمنع وعد التاجر بتعويض أو خصم أو مبلغ مالي");
  }
  if (attempt.callbackAt && !Number.isFinite(Date.parse(attempt.callbackAt))) {
    throw new Error("موعد إعادة الاتصال غير صالح");
  }

  const unansweredBefore = state.attempts.filter((item) => item.outcome === "no_answer").length;
  if (attempt.outcome === "no_answer" && unansweredBefore >= 3) {
    throw new Error("اكتملت محاولات الاتصال الثلاث");
  }

  const attempts = [...state.attempts, { ...attempt }];
  const connectionStatus = mapConnectionStatus(attempt.outcome, unansweredBefore + (attempt.outcome === "no_answer" ? 1 : 0));
  return {
    ...state,
    status: "قيد المتابعة",
    attempts,
    connectionStatus,
    callbackAt: attempt.callbackAt ?? state.callbackAt ?? null,
  };
}

function mapConnectionStatus(outcome: CallOutcome, unansweredCount: number): ConnectionStatus {
  switch (outcome) {
    case "answered": return "تم الرد";
    case "no_answer":
      if (unansweredCount >= 3) return "لم يرد - 3 محاولات";
      return unansweredCount === 2 ? "لم يرد - محاولة 2" : "لم يرد - محاولة 1";
    case "invalid_number": return "رقم غير صحيح";
    case "callback_requested": return "طلب الاتصال لاحقاً";
  }
}

/** This is display-only; it never changes the original sheet status. */
export function deriveOperationalStatus(state: FollowupState): OperationalStatus {
  if (state.status !== "مغلق" && state.callbackAt) return "بانتظار رد التاجر";
  return state.status;
}

export function closeFollowup(input: {
  state: FollowupState;
  actionTaken?: string | null;
  issueOngoing: boolean;
  hasFollowupPlan?: boolean;
}): FollowupState {
  const { state } = input;
  if (state.status === "مغلق") throw new Error("المتابعة مغلقة مسبقاً");
  if (input.actionTaken && containsCompensationPromise(input.actionTaken)) {
    throw new Error("يُمنع وعد التاجر بتعويض أو خصم أو مبلغ مالي");
  }

  const unansweredCount = state.attempts.filter((attempt) => attempt.outcome === "no_answer").length;
  const exhaustedRetries = state.connectionStatus === "لم يرد - 3 محاولات"
    && (state.attempts.length === 0 || unansweredCount >= 3);
  if (!exhaustedRetries) {
    const answered = state.connectionStatus === "تم الرد" || state.attempts.some((attempt) => attempt.outcome === "answered");
    if (!answered) throw new Error("يتطلب الإغلاق نتيجة اتصال أو استكمال ثلاث محاولات بلا رد");
    if (!input.actionTaken?.trim()) throw new Error("يتطلب الإغلاق تسجيل الإجراء المتخذ");
    if (input.actionTaken.trim() === "لا يوجد إجراء") throw new Error("لا يمكن إغلاق الحالة دون إجراء متخذ");
    if (input.issueOngoing && input.hasFollowupPlan !== true) {
      throw new Error("لا يمكن الإغلاق مع استمرار المشكلة دون خطة متابعة");
    }
  }

  return { ...state, status: "مغلق" };
}
