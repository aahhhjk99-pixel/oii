import type { Actor } from "./types.ts";

export const ACTIONS = [
  "reviews.read",
  "dashboard.read",
  "reports.read",
  "followup.read",
  "followup.start",
  "followup.update",
  "followup.close",
  "calls.read",
  "calls.record",
  "escalations.read",
  "users.manage",
  "settings.manage",
  "sync.manage",
  "sync.read",
  "audit.read",
  "audit.modify",
  "reviews.delete",
] as const;

export type Action = (typeof ACTIONS)[number];

export interface ActionContext {
  /** Quality users may update only a case that has been escalated or is repeated. */
  escalated?: boolean;
  badReviewsInThirtyDays?: number;
}

export interface ReviewScopeSource {
  actionTaken?: string | null;
  traderStatus?: string | null;
  badReviews30Days?: number | null;
}

/** Build quality scope only from the currently-read review record, never request-body fields. */
export function reviewActionContext(review: ReviewScopeSource): ActionContext {
  return {
    escalated: review.actionTaken === "تصعيد لمدير الجودة" || review.traderStatus === "يفكّر يوقف",
    badReviewsInThirtyDays: review.badReviews30Days ?? 0,
  };
}

export type AuthorizationResult =
  | { allowed: true }
  | { allowed: false; reason: "inactive_account" | "role_not_allowed" | "outside_quality_scope" | "forbidden_action" };

const roleActions: Record<Actor["role"], ReadonlySet<Action>> = {
  system_admin: new Set([
    "reviews.read", "dashboard.read", "reports.read", "followup.read", "followup.start",
    "followup.update", "followup.close", "calls.read", "calls.record", "escalations.read",
    "users.manage", "settings.manage", "sync.manage", "sync.read", "audit.read",
  ]),
  company_manager: new Set([
    "reviews.read", "dashboard.read", "reports.read", "followup.read", "calls.read", "escalations.read",
  ]),
  quality_manager: new Set([
    "reviews.read", "dashboard.read", "reports.read", "followup.read", "followup.start",
    "followup.update", "followup.close", "calls.read", "calls.record", "escalations.read",
  ]),
  review_agent: new Set([
    "reviews.read", "dashboard.read", "followup.read", "followup.start", "followup.update",
    "followup.close", "calls.read", "calls.record", "escalations.read",
  ]),
  viewer: new Set(["reviews.read", "dashboard.read", "reports.read"]),
};

const forbiddenActions = new Set<Action>(["reviews.delete", "audit.modify"]);

/** Server-side policy check. The caller must derive role and active state from trusted session data. */
export function authorizeAction(
  actor: Actor,
  action: Action,
  context: ActionContext = {},
): AuthorizationResult {
  if (!actor.active) return { allowed: false, reason: "inactive_account" };
  if (forbiddenActions.has(action)) return { allowed: false, reason: "forbidden_action" };
  if (!roleActions[actor.role].has(action)) return { allowed: false, reason: "role_not_allowed" };

  if (
    actor.role === "quality_manager" &&
    ["followup.start", "followup.update", "followup.close", "calls.record"].includes(action) &&
    context.escalated !== true &&
    (context.badReviewsInThirtyDays ?? 0) < 2
  ) {
    return { allowed: false, reason: "outside_quality_scope" };
  }

  return { allowed: true };
}

/** Safe default for route/action guards: missing authorization is always denied. */
export function requireAction(
  actor: Actor | null | undefined,
  action: Action,
  context: ActionContext = {},
): AuthorizationResult {
  if (!actor) return { allowed: false, reason: "role_not_allowed" };
  return authorizeAction(actor, action, context);
}
