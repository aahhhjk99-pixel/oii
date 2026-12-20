export const SYSTEM_ROLES = [
  "system_admin",
  "company_manager",
  "quality_manager",
  "review_agent",
  "viewer",
] as const;

export type SystemRole = (typeof SYSTEM_ROLES)[number];

export interface Actor {
  role: SystemRole;
  active: boolean;
}

export const REVIEW_STATUSES = ["جديد", "قيد المتابعة", "مغلق"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export const CONNECTION_STATUSES = [
  "تم الرد",
  "لم يرد - محاولة 1",
  "لم يرد - محاولة 2",
  "لم يرد - 3 محاولات",
  "رقم غير صحيح",
  "طلب الاتصال لاحقاً",
] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

export type CallOutcome = "answered" | "no_answer" | "invalid_number" | "callback_requested";

/** Minimal, source-neutral shape for a single row read from Google Sheets. */
export interface ReviewRecord {
  ticketNumber: string | number | null | undefined;
  store?: string | null;
  reviewDate?: string | null;
  /** Source column I: reported count of poor reviews for the store in the last 30 days. */
  badReviews30Days?: number | null;
  stars?: number | string | null;
  status?: ReviewStatus | string | null;
  connectionStatus?: ConnectionStatus | string | null;
  firstSeenAt?: string | null;
  contactBefore?: string | null;
  callbackAt?: string | null;
  contactedBy?: string | null;
  dissatisfactionReason?: string | null;
  callAttempts?: readonly CallAttempt[];
}

export interface CallAttempt {
  attemptedAt: string;
  outcome: CallOutcome;
  notes?: string;
  callbackAt?: string | null;
}
