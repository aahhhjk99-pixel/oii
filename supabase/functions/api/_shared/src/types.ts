import type { SystemRole } from './domain/types.ts';

export interface UserProfile {
  userId: string;
  fullName: string;
  email: string;
  role: SystemRole;
  isActive: boolean;
  mustChangePassword: boolean;
  telegramChatId?: string | null;
  deletedAt?: string | null;
}

export interface PublicConfig {
  supabaseUrl: string | null;
  publishableKey: string | null;
  supabaseConfigured: boolean;
  bootstrapConfigured: boolean;
  sheetsReadConfigured: boolean;
  sheetsSupabaseWriteEnabled: boolean;
  sheetsAppsScriptWriteEnabled: boolean | null;
  sheetsWriteEnabled: boolean;
  appMode: 'unconfigured' | 'preview' | 'connected';
}

export interface Review {
  ticketNumber: string;
  orderCode: string;
  store: string;
  category: string;
  ticketSubject: string;
  supportEmployee: string;
  stars: number | null;
  badReviews30Days: number | null;
  closedAt: string | null;
  contactBefore: string | null;
  contactedAt: string | null;
  connectionStatus: string | null;
  dissatisfactionReason: string | null;
  responsibleParty: string | null;
  issueOngoing: string | null;
  actionTaken: string | null;
  satisfaction: string | null;
  traderStatus: string | null;
  traderNotes: string | null;
  followupStatus: string | null;
  contactedBy: string | null;
  firstSeenAt: string | null;
  arrivalTimeKnown: boolean;
  slaState: 'unknown' | 'on_track' | 'due_soon' | 'overdue';
  operationalStatus: string;
}

export interface CallAttempt {
  call_attempt_id: string;
  ticket_number: string;
  attempt_number: number;
  outcome: string;
  notes: string | null;
  callback_at: string | null;
  attempted_at: string;
  performed_by: string;
  performed_by_name?: string;
}

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'danger';

export interface AlertItem {
  notification_id: string;
  notification_type: string;
  title: string | null;
  message: string | null;
  severity: NotificationSeverity;
  is_manual: boolean;
  ticket_number: string | null;
  created_at: string;
  read_at: string | null;
  target_role: SystemRole | null;
  recipient_user_id: string | null;
  created_by_name: string | null;
}

export interface DirectoryUser {
  userId: string;
  fullName: string;
  role: SystemRole;
  isActive: boolean;
}

export interface CallQueueItem {
  review: Review;
  storePhone?: string | null;
  attemptsUsed: number;
  lastOutcome: string | null;
  lastAttemptAt: string | null;
  lastPerformedBy: string | null;
  callbackAt: string | null;
  answered: boolean;
  priority?: string | null;
  suggestedPriority?: string | null;
  assignment: { userId: string; name: string; updatedAt: string } | null;
  nextStep?: { step: string; detail: string; tone: 'urgent' | 'due' | 'normal' | 'done' };
  idleHours?: number | null;
  merchantWait?: { note: string | null; since: string; name: string } | null;
}

export interface AuditEvent {
  audit_event_id: string;
  event_type: string;
  subject_type: 'review' | 'user' | 'system';
  subject_user_id: string | null;
  ticket_number: string | null;
  changed_columns: string[];
  old_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
  outcome: string;
  created_at: string;
  actor_user_id: string | null;
  actor_name?: string;
}

export interface DashboardMetrics {
  totalReviews: number;
  newReviews: number;
  inProgressReviews: number;
  closedReviews: number;
  overdueReviews: number;
  urgentReviews: number;
  waitingForMerchant: number;
  callsToday: number | null;
  unansweredCalls: number | null;
  closureRate: number;
  topStores: Array<{ store: string; count: number }>;
  repeatedStores: Array<{ store: string; count: number }>;
}

export interface SyncStatus {
  status: 'not_configured' | 'idle' | 'running' | 'succeeded' | 'failed' | 'partial';
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  rowsSeen: number;
  rowsAccepted: number;
  rowsRejected: number;
  errorCode: string | null;
  writeEnabled: boolean;
}

export interface ApiErrorPayload {
  error?: { code?: string; message?: string; details?: unknown };
}
