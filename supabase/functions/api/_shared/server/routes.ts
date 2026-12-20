import { Router, type Request, type Response } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { calculateDashboardMetrics } from '../src/domain/analytics.ts';
import { authorizeAction, reviewActionContext } from '../src/domain/access-control.ts';
import { closeFollowup } from '../src/domain/followup.ts';
import { closureOnTime, closureQuality, computeAgentKpis, DEFAULT_KPI_TARGETS, normalizeTargets, type KpiResult } from './kpis.ts';
import { resolveUniqueTicket } from '../src/domain/tickets.ts';
import { buildReasonStats, buildWeeklyReport, isClosureReason, UNKNOWN_CLOSURE_REASON, weekKeyTripoli } from '../src/domain/reports.ts';
import { SHEET_LISTS } from '../src/data/sheetLists.ts';
import { buildCellUpdates, FOLLOWUP_COLUMNS, type FollowupField } from '../src/domain/sheet-writes.ts';
import {
  effectiveWritableColumns, isGeneralCellColumn, SHEET_COLUMN_LABELS, validateGeneralCellChanges,
  WRITABLE_SHEET_COLUMNS,
} from '../src/domain/sheet-permissions.ts';
import type { ConnectionStatus, ReviewRecord, ReviewStatus, SystemRole } from '../src/domain/types.ts';
import type { Review } from '../src/types.ts';
import { CALL_SCRIPT } from '../src/data/callScript.ts';
import { authOf, invalidateAllAuth, invalidateAuthUser, requireAuth, requireRoles } from './auth.ts';
import { assertKnownPermissions, bumpAccessVersion, currentAccessVersion, permissionsForUser, rawAccessContext, requirePerm } from './permissions.ts';
import { PERMISSIONS } from '../src/domain/permissions.ts';
import {
  appConfiguration, envValue, GOOGLE_APPS_SCRIPT_URL, GOOGLE_SHEETS_BRIDGE_HMAC_SECRET,
  NAWRAS_BOOTSTRAP_TOKEN, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL,
} from './config.ts';
import { getAdminClient, getAuthClient, ServiceConfigurationError } from './db.ts';
import { readAppsScriptReviewPayload, SheetsBridgeError, writeAppsScriptCells } from './apps-script-bridge.ts';
import { parseReviewSheetPayload, ReviewSheetError, type ReviewDataset } from './review-reader.ts';
import { connectionStatusFor, MAX_CALL_ATTEMPTS, requiresCallback } from '../src/domain/calls.ts';
import { activeAccounts, deliverNotifications, recipientsForRoles, type NotificationDraft } from './notifications.ts';
import { changedColumns, normalizeFollowupValues, runSheetBackupSweep } from './backups.ts';

export const apiRouter = Router();
const roles: SystemRole[] = ['system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer'];
const createUserSchema = z.object({
  fullName: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(128),
  role: z.enum(['company_manager', 'quality_manager', 'review_agent', 'viewer']),
});
const updateUserSchema = z.object({
  role: z.enum(['company_manager', 'quality_manager', 'review_agent', 'viewer']).optional(),
  isActive: z.boolean().optional(),
  telegramChatId: z.union([z.string().trim().regex(/^-?\d{5,20}$/), z.null()]).optional(),
  fullName: z.string().trim().min(1).max(160).optional(),
  email: z.string().trim().email().max(320).optional(),
  password: z.string().min(12).max(128).optional(),
  mustChangePassword: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0);
const bootstrapSchema = z.object({
  fullName: z.string().trim().min(1).max(160),
  email: z.string().trim().email().max(320),
  password: z.string().min(12).max(128),
  token: z.string().min(24).max(512),
});
const followupUpdateSchema = z.object({
  requestId: z.string().uuid(),
  changes: z.record(z.string(), z.string().max(3000).nullable()),
  expectedValues: z.record(z.string(), z.string().max(3000).nullable()),
  /** Administrative closure reason (stored in Supabase, not in the sheet). */
  closureReason: z.string().trim().max(200).optional(),
  closureNote: z.string().trim().max(500).nullish(),
}).strict().superRefine((value, context) => {
  const changed = Object.keys(value.changes);
  const expected = Object.keys(value.expectedValues);
  if (changed.length === 0 && value.closureReason) return; // reason-only update on an already closed ticket
  if (changed.length === 0 || changed.length !== expected.length || changed.some((field) => !Object.hasOwn(value.expectedValues, field))) {
    context.addIssue({ code: 'custom', message: 'يجب إرسال القيم السابقة لكل حقل متغير فقط.' });
  }
});
const generalCellUpdateSchema = z.object({
  requestId: z.string().uuid(),
  changes: z.record(z.string(), z.union([z.string().max(3000), z.number().finite(), z.null()])),
  expectedValues: z.record(z.string(), z.string().max(3000).nullable()),
}).strict().superRefine((value, context) => {
  const changed = Object.keys(value.changes);
  const expected = Object.keys(value.expectedValues);
  if (changed.length === 0 || changed.length !== expected.length || changed.some((column) => !Object.hasOwn(value.expectedValues, column))) {
    context.addIssue({ code: 'custom', message: 'يجب إرسال القيم السابقة لكل خلية متغيرة فقط.' });
  }
});
const columnPermissionChangeSchema = z.object({
  column: z.string(),
  granted: z.boolean(),
}).strict();
const settingToggleSchema = z.object({ enabled: z.boolean() }).strict();

const FORM_FIELD_TO_SHEET_FIELD = {
  contactedAt: 'contactedAt',
  connectionStatus: 'connectionStatus',
  dissatisfactionReason: 'dissatisfactionReason',
  responsibleParty: 'responsibleParty',
  issueOngoing: 'issueOngoing',
  actionTaken: 'actionTaken',
  satisfaction: 'postCallSatisfaction',
  traderStatus: 'traderStatus',
  traderNotes: 'traderNotes',
  followupStatus: 'followupStatus',
  contactedBy: 'contactedBy',
} as const satisfies Record<string, FollowupField>;
type FollowupFormField = keyof typeof FORM_FIELD_TO_SHEET_FIELD;
const FORM_FIELD_TO_COLUMN = Object.fromEntries(
  Object.entries(FORM_FIELD_TO_SHEET_FIELD).map(([formField, sheetField]) => [formField, FOLLOWUP_COLUMNS[sheetField]]),
) as Record<FollowupFormField, string>;

const setupAttempts = new Map<string, { count: number; expiresAt: number }>();
const SHEETS_READ_CACHE_MS = 30_000;
/** Serve an expired-but-recent snapshot immediately while a fresh read runs in the background. */
const SHEETS_STALE_SERVE_MS = 10 * 60_000;
let reviewReadCache: { expiresAt: number; dataset: ReviewDataset } | null = null;
let reviewReadInFlight: Promise<ReviewDataset> | null = null;
let sharedSnapshotChecked = false;

/**
 * Serverless instances (Supabase Edge) start cold. A shared snapshot in Postgres lets a fresh
 * instance answer instantly while it refreshes from Apps Script in the background.
 */
type MapDatasetField = 'followupDisplayValuesByTicket' | 'cellDisplayValuesByTicket' | 'cellEditValuesByTicket' | 'formulaColumnsByTicket';
const MAP_DATASET_FIELDS: MapDatasetField[] = [
  'followupDisplayValuesByTicket', 'cellDisplayValuesByTicket', 'cellEditValuesByTicket', 'formulaColumnsByTicket',
];

function serializeReviewDataset(dataset: ReviewDataset) {
  const maps: Partial<Record<MapDatasetField, Array<[string, unknown]>>> = {};
  for (const field of MAP_DATASET_FIELDS) maps[field] = [...dataset[field].entries()];
  return { ...dataset, ...maps };
}

function reviveReviewDataset(stored: Record<string, unknown>): ReviewDataset | null {
  if (!stored || !Array.isArray(stored.records) || !Array.isArray(stored.allRecords)) return null;
  const dataset = { ...stored } as unknown as ReviewDataset;
  for (const field of MAP_DATASET_FIELDS) {
    const entries = stored[field];
    if (!Array.isArray(entries)) return null;
    (dataset as unknown as Record<MapDatasetField, Map<string, unknown>>)[field] = new Map(entries);
  }
  return dataset;
}

async function persistReviewSnapshot(dataset: ReviewDataset) {
  if (!appConfiguration.supabaseConfigured) return;
  try {
    await getAdminClient().from('sheets_review_snapshot').upsert(
      { snapshot_key: 'reviews', payload: serializeReviewDataset(dataset), fetched_at: new Date().toISOString() },
      { onConflict: 'snapshot_key' },
    );
  } catch { /* the in-memory cache still works */ }
}

async function loadSharedReviewSnapshot() {
  if (sharedSnapshotChecked || !appConfiguration.supabaseConfigured) return;
  sharedSnapshotChecked = true;
  try {
    const { data } = await getAdminClient().from('sheets_review_snapshot')
      .select('payload,fetched_at').eq('snapshot_key', 'reviews').limit(1).maybeSingle();
    const fetchedAt = Date.parse(String(data?.fetched_at || ''));
    if (!Number.isFinite(fetchedAt) || Date.now() - fetchedAt > SHEETS_STALE_SERVE_MS) return;
    const dataset = reviveReviewDataset((data?.payload || {}) as Record<string, unknown>);
    if (dataset && !reviewReadCache) reviewReadCache = { expiresAt: fetchedAt + SHEETS_READ_CACHE_MS, dataset };
  } catch { /* fall back to a direct read */ }
}

function sendError(res: Response, status: number, code: string, message: string) {
  return res.status(status).json({ error: { code, message } });
}

function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function sameOriginRequest(req: Request): boolean {
  const origin = req.get('origin');
  if (!origin) return false;
  const originalHost = req.get('x-original-host');
  const forwardedHost = req.get('x-forwarded-host');
  const host = originalHost || forwardedHost || req.get('host');
  if (!host || host.includes(',')) return false;
  const forwardedProto = req.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  const protocol = forwardedProto === 'https' || originalHost ? 'https' : forwardedProto === 'http' ? 'http' : req.protocol;
  try {
    const candidate = new URL(origin);
    const normalizedHost = host.toLowerCase().replace(protocol === 'https' ? /:443$/ : /:80$/, '');
    return candidate.origin === `${protocol}://${normalizedHost}`;
  } catch {
    return false;
  }
}

async function addAudit(input: {
  actorUserId?: string | null;
  eventType: string;
  subjectType: 'review' | 'user' | 'system';
  subjectUserId?: string | null;
  ticketNumber?: string | null;
  changedColumns?: string[];
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, unknown>;
  outcome?: 'success' | 'failure' | 'conflict' | 'info';
}) {
  const { error } = await getAdminClient().from('audit_events').insert({
    actor_user_id: input.actorUserId || null,
    event_type: input.eventType,
    subject_type: input.subjectType,
    subject_user_id: input.subjectUserId || null,
    ticket_number: input.ticketNumber || null,
    changed_columns: input.changedColumns || [],
    old_values: input.oldValues || {},
    new_values: input.newValues || {},
    outcome: input.outcome || 'success',
  });
  if (error) throw new Error('تعذر حفظ سجل التدقيق.');
}

async function fetchReviewDataset(): Promise<ReviewDataset> {
  const payload = await readAppsScriptReviewPayload({
    endpointUrl: GOOGLE_APPS_SCRIPT_URL,
    secret: GOOGLE_SHEETS_BRIDGE_HMAC_SECRET,
  });
  const dataset = parseReviewSheetPayload(payload);
  reviewReadCache = { expiresAt: Date.now() + SHEETS_READ_CACHE_MS, dataset };
  void persistReviewSnapshot(dataset);
  return dataset;
}

export async function readReviewsFromAppsScript(options: { forceRefresh?: boolean } = {}): Promise<ReviewDataset> {
  if (!reviewReadCache && !options.forceRefresh) await loadSharedReviewSnapshot();
  const cache = reviewReadCache;
  const cacheAge = cache ? Date.now() - cache.expiresAt : Number.POSITIVE_INFINITY;
  if (!options.forceRefresh && cache && cacheAge <= 0) return cache.dataset;
  if (reviewReadInFlight) return options.forceRefresh ? reviewReadInFlight : cache?.dataset ?? reviewReadInFlight;
  const refresh = fetchReviewDataset().finally(() => { reviewReadInFlight = null; });
  reviewReadInFlight = refresh;
  // Stale-while-revalidate: answer instantly from the recent snapshot and refresh in the background.
  if (!options.forceRefresh && cache && cacheAge <= SHEETS_STALE_SERVE_MS) {
    refresh.catch(() => undefined);
    return cache.dataset;
  }
  return refresh;
}

/** Keeps the Google Sheets snapshot hot so page requests never wait on an Apps Script cold start. */
export function startReviewCacheWarmup() {
  if (!appConfiguration.sheetsReadConfigured) return;
  const warm = () => { readReviewsFromAppsScript().catch(() => undefined); };
  warm();
  const timer = setInterval(warm, 60_000);
  timer.unref?.();
}

interface SheetsWriteGateStatus {
  sheetsSupabaseWriteEnabled: boolean;
  sheetsAppsScriptWriteEnabled: boolean | null;
  sheetsWriteEnabled: boolean;
}

async function writableColumnsForUser(
  userId: string,
  role: SystemRole,
  formulaColumns: readonly string[] = [],
): Promise<{ columns: string[]; available: boolean }> {
  if (role === 'system_admin') {
    return { columns: effectiveWritableColumns(role, [], formulaColumns), available: true };
  }
  try {
    const { data, error } = await getAdminClient().from('user_column_write_grants')
      .select('column_code').eq('user_id', userId).limit(20);
    if (error) return { columns: [], available: false };
    const granted = (data || []).map((row) => String(row.column_code));
    return { columns: effectiveWritableColumns(role, granted, formulaColumns), available: true };
  } catch {
    return { columns: [], available: false };
  }
}

let writeGateCache: { value: SheetsWriteGateStatus; at: number } | null = null;
const WRITE_GATE_TTL_MS = 30_000;

async function getSheetsWriteGateStatus(options: { forceRefresh?: boolean } = {}): Promise<SheetsWriteGateStatus> {
  // Dashboards poll this on every load; cache briefly so a page view never waits on Apps Script.
  if (!options.forceRefresh && writeGateCache && Date.now() - writeGateCache.at < WRITE_GATE_TTL_MS) return writeGateCache.value;
  let sheetsSupabaseWriteEnabled = false;
  if (appConfiguration.supabaseConfigured) {
    try {
      const { data, error } = await getAdminClient().from('app_settings')
        .select('setting_value').eq('setting_key', 'sheets_write_enabled').limit(1).maybeSingle();
      sheetsSupabaseWriteEnabled = !error && data?.setting_value === true;
    } catch {
      sheetsSupabaseWriteEnabled = false;
    }
  }

  let sheetsAppsScriptWriteEnabled: boolean | null = null;
  if (appConfiguration.sheetsReadConfigured) {
    try {
      // The write path itself force-refreshes the snapshot right before queueing, so the status can use the cached one.
      sheetsAppsScriptWriteEnabled = (await readReviewsFromAppsScript()).appsScriptWriteEnabled;
    } catch {
      sheetsAppsScriptWriteEnabled = null;
    }
  }

  const value: SheetsWriteGateStatus = {
    sheetsSupabaseWriteEnabled,
    sheetsAppsScriptWriteEnabled,
    sheetsWriteEnabled: sheetsSupabaseWriteEnabled && sheetsAppsScriptWriteEnabled === true,
  };
  writeGateCache = { value, at: Date.now() };
  return value;
}

async function sheetsWriteIsEnabled(): Promise<boolean> {
  return (await getSheetsWriteGateStatus()).sheetsWriteEnabled;
}

function formValuesFromReview(review: Review): Record<FollowupFormField, string | null> {
  return {
    contactedAt: review.contactedAt,
    connectionStatus: review.connectionStatus,
    dissatisfactionReason: review.dissatisfactionReason,
    responsibleParty: review.responsibleParty,
    issueOngoing: review.issueOngoing,
    actionTaken: review.actionTaken,
    satisfaction: review.satisfaction,
    traderStatus: review.traderStatus,
    traderNotes: review.traderNotes,
    followupStatus: review.followupStatus,
    contactedBy: review.contactedBy,
  };
}

function formValuesFromDisplay(displayValues: Record<string, string>): Record<FollowupFormField, string> {
  return {
    contactedAt: displayValues.K ?? '',
    connectionStatus: displayValues.L ?? '',
    dissatisfactionReason: displayValues.M ?? '',
    responsibleParty: displayValues.N ?? '',
    issueOngoing: displayValues.O ?? '',
    actionTaken: displayValues.P ?? '',
    satisfaction: displayValues.Q ?? '',
    traderStatus: displayValues.R ?? '',
    traderNotes: displayValues.S ?? '',
    followupStatus: displayValues.T ?? '',
    contactedBy: displayValues.U ?? '',
  };
}

function formValuesToColumns(values: Record<string, string | null>): Record<string, string> {
  const output: Record<string, string> = {};
  for (const [field, column] of Object.entries(FORM_FIELD_TO_COLUMN)) {
    if (Object.hasOwn(values, field)) output[column] = values[field] ?? '';
  }
  return output;
}

/** Fields that accept a list value or free text typed by the employee. */
const CUSTOM_TEXT_FIELDS = new Set<FollowupFormField>([
  'connectionStatus', 'dissatisfactionReason', 'responsibleParty', 'actionTaken', 'satisfaction', 'traderStatus',
]);

function validateFollowupChanges(changes: Record<string, string | null>) {
  const fields = Object.keys(changes);
  if (fields.some((field) => !Object.hasOwn(FORM_FIELD_TO_SHEET_FIELD, field))) {
    throw new Error('يوجد حقل غير مسموح ضمن تحديث المتابعة.');
  }

  const optionLists: Partial<Record<FollowupFormField, readonly string[]>> = {
    connectionStatus: SHEET_LISTS.connectionStatus,
    dissatisfactionReason: SHEET_LISTS.dissatisfactionReason,
    responsibleParty: SHEET_LISTS.responsibleParty,
    issueOngoing: SHEET_LISTS.issueOngoing,
    actionTaken: SHEET_LISTS.actionTaken,
    satisfaction: SHEET_LISTS.satisfaction,
    traderStatus: SHEET_LISTS.traderStatus,
    followupStatus: SHEET_LISTS.followupStatus,
  };
  for (const field of fields as FollowupFormField[]) {
    const value = changes[field] ?? '';
    if (field === 'contactedAt' && value && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
      || !Number.isFinite(Date.parse(value)))) {
      throw new Error('صيغة تاريخ الاتصال غير صالحة.');
    }
    if (field === 'contactedBy' && value.length > 160) throw new Error('اسم الموظف أطول من الحد المسموح.');
    if (value.length > 160) throw new Error('القيمة أطول من الحد المسموح (160 حرفاً).');
    const options = optionLists[field];
    if (options && value && !options.includes(value) && !CUSTOM_TEXT_FIELDS.has(field)) {
      throw new Error(`الخيار المرسل للحقل ${field} غير موجود في القائمة الأصلية.`);
    }
  }

  const domainChanges: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(changes)) {
    domainChanges[FORM_FIELD_TO_SHEET_FIELD[field as FollowupFormField]] = typeof value === 'string' ? value.trim() : value;
  }
  return buildCellUpdates(domainChanges);
}

function normalizeExpectedDisplay(value: string | null): string {
  return value ?? '';
}

function normalizeDesiredCell(value: string | null): string | null {
  return value === null || value === '' ? null : value.trim();
}

function sameStringMap(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index] && left[key] === right[key]);
}

function sameCellValueForVerify(current: unknown, desired: unknown, column: string): boolean {
  if (desired === null) return current === null || current === '';
  if (column === 'H' || column === 'I') return typeof current === 'number' && current === desired;
  if ((column === 'A' || column === 'J') && typeof current === 'string' && typeof desired === 'string'
    && Number.isFinite(Date.parse(current)) && Number.isFinite(Date.parse(desired))) {
    return Date.parse(current) === Date.parse(desired);
  }
  return current === desired;
}

async function ensureReviewReceipt(ticketNumber: string, timestamp: string) {
  const admin = getAdminClient();
  const { error: insertError } = await admin.from('review_receipts').upsert({
    ticket_number: ticketNumber,
    first_seen_at: timestamp,
    last_seen_at: timestamp,
  }, { onConflict: 'ticket_number', ignoreDuplicates: true });
  if (insertError) throw new Error('تعذر تجهيز مفتاح التشغيل للتذكرة.');
  const { error: updateError } = await admin.from('review_receipts')
    .update({ last_seen_at: timestamp }).eq('ticket_number', ticketNumber);
  if (updateError) throw new Error('تعذر تحديث وقت مشاهدة التذكرة.');
}

function sendSheetReadError(res: Response, error: unknown) {
  if (error instanceof SheetsBridgeError) {
    const message = error.code === 'sheets_not_configured'
      ? 'اتصال Apps Script غير مهيأ على الخادم.'
      : 'تعذر قراءة المصدر من Google Sheets؛ لم يتم تحميل بيانات افتراضية.';
    return sendError(res, error.code === 'sheets_payload_invalid' ? 502 : 503, error.code, message);
  }
  if (error instanceof ReviewSheetError) {
    const message = error.code === 'sheet_layout_mismatch'
      ? 'عناوين أعمدة الشيت تغيّرت؛ أوقفنا القراءة بدلاً من تخمين البيانات.'
      : 'استجابة المصدر غير صالحة؛ لم نعرض السجلات.';
    return sendError(res, 503, error.code, message);
  }
  return sendError(res, 503, 'sheets_read_failed', 'تعذر قراءة التقييمات حالياً.');
}

function toAnalyticsRecord(review: Review): ReviewRecord {
  return {
    ticketNumber: review.ticketNumber,
    store: review.store,
    reviewDate: review.closedAt,
    badReviews30Days: review.badReviews30Days,
    stars: review.stars,
    status: review.followupStatus || 'جديد',
    connectionStatus: review.connectionStatus,
    firstSeenAt: review.firstSeenAt,
    contactBefore: review.contactBefore,
    callbackAt: review.operationalStatus === 'بانتظار رد التاجر' ? review.contactBefore : null,
    contactedBy: review.contactedBy,
    dissatisfactionReason: review.dissatisfactionReason,
    callAttempts: [],
  };
}

function publicConfig() {
  return {
    supabaseUrl: appConfiguration.supabaseUrl,
    publishableKey: SUPABASE_PUBLISHABLE_KEY || null,
    supabaseConfigured: appConfiguration.supabaseConfigured,
    bootstrapConfigured: appConfiguration.bootstrapConfigured,
    sheetsReadConfigured: appConfiguration.sheetsReadConfigured,
    sheetsSupabaseWriteEnabled: false,
    sheetsAppsScriptWriteEnabled: null,
    sheetsWriteEnabled: false,
    appMode: 'preview' as const,
  };
}

apiRouter.get('/health', (_req, res) => res.status(200).json({ ok: true, service: 'nawras-api' }));
apiRouter.get('/public-config', (_req, res) => res.status(200).json(publicConfig()));
apiRouter.get('/sheets/write-status', requireAuth, requirePerm('page_reviews'), async (_req, res) => {
  res.status(200).json(await getSheetsWriteGateStatus());
});

apiRouter.get('/setup/status', async (_req, res) => {
  try {
    if (!appConfiguration.bootstrapConfigured) {
      return res.json({ setupRequired: false, available: false, reason: 'server_secrets_missing' });
    }
    const admin = getAdminClient();
    const { data: firstAdmin, error } = await admin.from('app_users')
      .select('user_id').eq('role', 'system_admin').limit(1).maybeSingle();
    if (error) {
      console.error('Bootstrap status database query failed', {
        errorKeys: Object.keys(error),
        errorName: error.name,
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
      });
      return sendError(res, 503, 'database_not_ready', 'قاعدة التشغيل غير مهيأة بعد.');
    }
    return res.json({ setupRequired: !firstAdmin, available: true });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'server_secrets_missing', error.message);
    return sendError(res, 503, 'setup_unavailable', 'تعذر التحقق من حالة الإعداد.');
  }
});

apiRouter.post('/setup/bootstrap', async (req, res) => {
  if (!sameOriginRequest(req)) return sendError(res, 403, 'origin_rejected', 'طلب الإعداد غير صادر من نفس الموقع.');
  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_setup', 'تأكد من صحة الاسم والبريد وكلمة المرور ورمز الإعداد.');
  if (!appConfiguration.bootstrapConfigured || !NAWRAS_BOOTSTRAP_TOKEN) {
    return sendError(res, 503, 'bootstrap_not_configured', 'إعداد المدير الأول غير مهيأ على الخادم.');
  }

  const bucketKey = req.ip || 'unknown';
  const now = Date.now();
  const bucket = setupAttempts.get(bucketKey);
  if (bucket && bucket.expiresAt > now && bucket.count >= 5) return sendError(res, 429, 'too_many_attempts', 'تجاوزت محاولات الإعداد؛ انتظر قليلاً.');
  if (!safeCompare(parsed.data.token, NAWRAS_BOOTSTRAP_TOKEN)) {
    const current = bucket && bucket.expiresAt > now ? bucket : { count: 0, expiresAt: now + 15 * 60 * 1000 };
    setupAttempts.set(bucketKey, { count: current.count + 1, expiresAt: current.expiresAt });
    return sendError(res, 401, 'invalid_bootstrap_token', 'رمز الإعداد غير صحيح.');
  }

  try {
    const admin = getAdminClient();
    const { data: firstAdmin, error: countError } = await admin.from('app_users')
      .select('user_id').eq('role', 'system_admin').limit(1).maybeSingle();
    if (countError) return sendError(res, 503, 'database_not_ready', 'قاعدة التشغيل غير مهيأة بعد.');
    if (firstAdmin) return sendError(res, 409, 'bootstrap_already_used', 'تم إنشاء مدير النظام الأول مسبقاً.');

    const { data: claim, error: claimError } = await admin.from('app_settings')
      .update({ setting_value: true, updated_at: new Date().toISOString() })
      .eq('setting_key', 'bootstrap_used')
      .eq('setting_value', false)
      .select('setting_key')
      .maybeSingle();
    if (claimError || !claim) return sendError(res, 409, 'bootstrap_already_used', 'تم استهلاك رمز الإعداد أو لم يُجهّز قفل الإعداد.');

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: parsed.data.email.toLowerCase(),
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName },
    });
    if (createError || !created.user) {
      await admin.from('app_settings').update({ setting_value: false, updated_at: new Date().toISOString() }).eq('setting_key', 'bootstrap_used').eq('setting_value', true);
      return sendError(res, 400, 'admin_creation_failed', 'تعذر إنشاء حساب المدير. راجع البريد وكلمة المرور وإعداد Supabase.');
    }

    const { error: profileError } = await admin.from('app_users').insert({
      user_id: created.user.id,
      full_name: parsed.data.fullName,
      email: parsed.data.email.toLowerCase(),
      role: 'system_admin',
      is_active: true,
      must_change_password: false,
      created_by: null,
    });
    if (profileError) return sendError(res, 500, 'admin_profile_failed', 'تم إنشاء حساب المصادقة لكن تعذر تجهيز ملف المدير؛ أوقفنا الإعداد للمراجعة.');

    await addAudit({
      eventType: 'user_created', subjectType: 'user', subjectUserId: created.user.id,
      changedColumns: ['role', 'is_active', 'must_change_password', 'full_name'],
      newValues: { role: 'system_admin', is_active: true, must_change_password: false, full_name: parsed.data.fullName },
      outcome: 'success',
    });
    setupAttempts.delete(bucketKey);
    return res.status(201).json({ ok: true, message: 'تم إنشاء حساب مدير النظام الأول.' });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', error.message);
    return sendError(res, 503, 'setup_unavailable', 'تعذر إكمال إعداد المدير الأول. رمز التهيئة يبقى مقفلاً للمراجعة.');
  }
});

apiRouter.use(requireAuth);

apiRouter.get('/me', async (req, res) => {
  const auth = authOf(req);
  let permissions: string[] = [];
  let unavailable = false;
  try {
    permissions = [...(await permissionsForUser(auth.userId, auth.profile.role))];
  } catch {
    unavailable = true;
  }
  return res.json({ profile: auth.profile, permissions, permissionsUnavailable: unavailable, accessVersion: currentAccessVersion() });
});

apiRouter.post('/me/password-changed', async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: profile, error: profileError } = await admin.from('app_users')
      .select('created_at,must_change_password').eq('user_id', auth.userId).maybeSingle();
    if (profileError || !profile) return sendError(res, 503, 'profile_update_failed', 'تعذر التحقق من حالة كلمة المرور.');
    if (!profile.must_change_password) return res.json({ ok: true });
    const { data: authRecord, error: authError } = await admin.auth.admin.getUserById(auth.userId);
    const changedAfterProvisioning = Boolean(authRecord.user?.updated_at && profile.created_at && new Date(authRecord.user.updated_at).getTime() > new Date(profile.created_at).getTime());
    if (authError || !changedAfterProvisioning) return sendError(res, 409, 'password_change_not_confirmed', 'غيّر كلمة المرور عبر شاشة الأمان أولاً.');
    const { error } = await admin.from('app_users').update({ must_change_password: false, updated_at: new Date().toISOString() }).eq('user_id', auth.userId);
    if (error) return sendError(res, 503, 'profile_update_failed', 'تعذر تحديث حالة كلمة المرور.');
    await addAudit({ actorUserId: auth.userId, eventType: 'password_change_completed', subjectType: 'user', subjectUserId: auth.userId, changedColumns: ['must_change_password'], oldValues: { must_change_password: true }, newValues: { must_change_password: false } });
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, 'profile_update_failed', 'تعذر تحديث حالة كلمة المرور.');
  }
});

apiRouter.put('/my-profile', async (req, res) => {
  const auth = authOf(req);
  const parsed = z.object({ fullName: z.string().trim().min(2).max(120) }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_profile', 'الاسم مطلوب (حرفان على الأقل).');
  try {
    const admin = getAdminClient();
    const { data: previous, error: readError } = await admin.from('app_users').select('full_name,deleted_at').eq('user_id', auth.userId).maybeSingle();
    if (readError || !previous) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if ((previous as { deleted_at?: string | null }).deleted_at) return sendError(res, 409, 'account_deleted', 'الحساب محذوف.');
    const oldName = String((previous as { full_name?: string }).full_name || '');
    if (oldName === parsed.data.fullName) return res.json({ ok: true, fullName: oldName });
    const { error } = await admin.from('app_users').update({ full_name: parsed.data.fullName, updated_at: new Date().toISOString() }).eq('user_id', auth.userId);
    if (error) return sendError(res, 503, 'profile_update_failed', 'تعذر حفظ الاسم.');
    invalidateAuthUser(auth.userId);
    await addAudit({ actorUserId: auth.userId, eventType: 'user_updated', subjectType: 'user', subjectUserId: auth.userId, changedColumns: ['full_name'], oldValues: { full_name: oldName }, newValues: { full_name: parsed.data.fullName } });
    return res.json({ ok: true, fullName: parsed.data.fullName });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة.');
    return sendError(res, 503, 'profile_update_failed', 'تعذر حفظ الاسم.');
  }
});

const selfPasswordAttempts = new Map<string, { count: number; until: number }>();
apiRouter.post('/my-profile/password', async (req, res) => {
  const auth = authOf(req);
  const parsed = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(12).max(200) }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_password', 'كلمة المرور الجديدة لازم 12 حرفاً على الأقل.');
  if (parsed.data.currentPassword === parsed.data.newPassword) return sendError(res, 400, 'password_unchanged', 'كلمة المرور الجديدة مطابقة للحالية.');
  const now = Date.now();
  const attempt = selfPasswordAttempts.get(auth.userId);
  if (attempt && attempt.count >= 5 && now < attempt.until) return sendError(res, 429, 'too_many_attempts', 'محاولات كثيرة؛ حاول بعد دقائق.');
  try {
    const email = auth.profile.email;
    const { error: verifyError } = await getAuthClient().auth.signInWithPassword({ email, password: parsed.data.currentPassword });
    if (verifyError) {
      const next = attempt && now < attempt.until ? { count: attempt.count + 1, until: attempt.until } : { count: 1, until: now + 10 * 60_000 };
      selfPasswordAttempts.set(auth.userId, next);
      await addAudit({ actorUserId: auth.userId, eventType: 'password_change_completed', subjectType: 'user', subjectUserId: auth.userId, outcome: 'failure' });
      return sendError(res, 400, 'wrong_password', 'كلمة المرور الحالية غير صحيحة.');
    }
    selfPasswordAttempts.delete(auth.userId);
    const admin = getAdminClient();
    const { error: updateError } = await admin.auth.admin.updateUserById(auth.userId, { password: parsed.data.newPassword });
    if (updateError) return sendError(res, 400, 'user_password_failed', 'تعذر تعيين كلمة المرور الجديدة.');
    const { data: profile } = await admin.from('app_users').select('must_change_password').eq('user_id', auth.userId).maybeSingle();
    const wasForced = Boolean((profile as { must_change_password?: boolean } | null)?.must_change_password);
    await admin.from('app_users').update({ must_change_password: false, updated_at: new Date().toISOString() }).eq('user_id', auth.userId);
    await addAudit({ actorUserId: auth.userId, eventType: 'password_change_completed', subjectType: 'user', subjectUserId: auth.userId, changedColumns: wasForced ? ['password_reset', 'must_change_password'] : ['password_reset'], newValues: { password_reset: new Date().toISOString() } });
    return res.json({ ok: true });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة.');
    return sendError(res, 503, 'user_password_failed', 'تعذر تغيير كلمة المرور.');
  }
});

apiRouter.get('/dashboard', requirePerm('page_dashboard'), async (_req, res) => {
  try {
    const dataset = await readReviewsFromAppsScript();
    applyMerchantWaitStatus(dataset.records, await loadMerchantWaitSet());
    const computed = calculateDashboardMetrics(dataset.records.map(toAnalyticsRecord), dataset.syncedAt);
    const statusPriority: Record<string, number> = { overdue: 0, due_soon: 1, on_track: 2, unknown: 3 };
    const latestActivity = dataset.records
      .filter((review) => review.followupStatus !== 'مغلق')
      .sort((a, b) => statusPriority[a.slaState] - statusPriority[b.slaState])
      .slice(0, 6)
      .map((review) => ({
        ticketNumber: review.ticketNumber,
        store: review.store,
        status: review.operationalStatus || review.followupStatus || 'جديد',
        stars: review.stars,
        nextAction: review.slaState === 'overdue' ? 'المهلة متجاوزة؛ راجع موعد الاتصال'
          : review.slaState === 'due_soon' ? 'المهلة تقترب؛ ابدأ المتابعة'
            : review.operationalStatus === 'بانتظار رد التاجر' ? 'اتبع الموعد المسجل للاتصال'
              : 'راجع الحالة وحدد الخطوة التالية',
      }));
    return res.json({
      metrics: { ...computed, callsToday: null, unansweredCalls: null },
      sync: {
        status: dataset.rowsRejected ? 'partial' : 'succeeded',
        lastAttemptAt: dataset.syncedAt,
        lastSuccessAt: dataset.syncedAt,
        rowsSeen: dataset.rowsSeen,
        rowsBeforeWindow: dataset.rowsBeforeWindow,
        windowStart: dataset.windowStart,
        rowsAccepted: dataset.rowsAccepted,
        rowsRejected: dataset.rowsRejected,
        errorCode: dataset.duplicateTickets.length ? 'duplicate_ticket_number'
          : dataset.missingTicketCount ? 'missing_ticket_number' : null,
        writeEnabled: await sheetsWriteIsEnabled(),
      },
      duplicateTickets: dataset.duplicateTickets,
      unknownArrivalTime: dataset.records.filter((review) => !review.arrivalTimeKnown).length,
      latestActivity,
    });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});

apiRouter.get('/reviews', requirePerm('page_reviews'), async (req, res) => {
  try {
    const dataset = await readReviewsFromAppsScript();
    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200).toLocaleLowerCase() : '';
    const requestedPage = Number(req.query.page);
    const requestedPageSize = Number(req.query.pageSize);
    const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const pageSize = Number.isInteger(requestedPageSize) && requestedPageSize > 0 ? Math.min(100, requestedPageSize) : 25;
    const selectedStatus = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const listFilter = (key: string): string => (typeof req.query[key] === 'string' ? (req.query[key] as string).trim().slice(0, 100) : '');
    const exactFilters: Array<[string, (review: Review) => string | null]> = [
      ['connection', (review) => review.connectionStatus],
      ['reason', (review) => review.dissatisfactionReason],
      ['party', (review) => review.responsibleParty],
      ['issue', (review) => review.issueOngoing],
      ['action', (review) => review.actionTaken],
      ['satisfaction', (review) => review.satisfaction],
      ['trader', (review) => review.traderStatus],
    ];
    const activeFilters = exactFilters
      .map(([key, pick]) => [listFilter(key), pick] as const)
      .filter(([value]) => value !== '');
    const priorityFilter = listFilter('priority');
    const dateFrom = listFilter('from');
    const dateTo = listFilter('to');
    const manualWait = await loadMerchantWaitSet();
    applyMerchantWaitStatus(dataset.records, manualWait);
    let priorityByTicket = new Map<string, string>();
    if (priorityFilter) {
      try {
        const { data } = await getAdminClient().from('ticket_priorities').select('ticket_number,priority').limit(20000);
        priorityByTicket = new Map((data || []).map((row) => [String(row.ticket_number), String(row.priority)]));
      } catch { /* filter unavailable: treat as no priorities set */ }
    }
    const filtered = dataset.records.filter((review) => {
      if (priorityFilter) {
        const manual = priorityByTicket.get(review.ticketNumber) || null;
        const effective = manual || suggestPriority(review);
        if (priorityFilter === 'none' ? effective !== null : effective !== priorityFilter) return false;
      }
      if (dateFrom || dateTo) {
        const day = (review.closedAt || '').slice(0, 10);
        if (!day) return false;
        if (dateFrom && day < dateFrom) return false;
        if (dateTo && day > dateTo) return false;
      }
      if (selectedStatus === 'متأخر' && review.slaState !== 'overdue') return false;
      if (selectedStatus && selectedStatus !== 'متأخر' && review.operationalStatus !== selectedStatus) return false;
      if (activeFilters.some(([value, pick]) => (pick(review) ?? '') !== value)) return false;
      if (!query) return true;
      const searchable = [review.ticketNumber, review.orderCode, review.store, review.category, review.ticketSubject,
        review.supportEmployee, review.followupStatus, review.dissatisfactionReason, review.contactedBy]
        .join(' ').toLocaleLowerCase();
      return searchable.includes(query);
    });
    // Newest first: the sheet arrives oldest→newest, so reverse before paging.
    const ordered = [...filtered].reverse();
    const start = (page - 1) * pageSize;
    return res.json({
      items: ordered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
      duplicateTickets: dataset.duplicateTickets,
      rowsBeforeWindow: dataset.rowsBeforeWindow,
      windowStart: dataset.windowStart,
    });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});

apiRouter.get('/reviews/:ticketNumber', requirePerm('page_review_detail', 'page_calls'), async (req, res) => {
  try {
    const dataset = await readReviewsFromAppsScript();
    const resolution = resolveUniqueTicket(dataset.allRecords, req.params.ticketNumber);
    if (!resolution.safe) {
      return resolution.reason === 'duplicate_ticket_number'
        ? sendError(res, 409, 'duplicate_ticket_number', 'رقم التذكرة مكرر في المصدر؛ أوقفنا فتح التحديث.')
        : sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة فارغ.');
    }
    const review = dataset.records.find((item) => item.ticketNumber === resolution.record.ticketNumber);
    if (!review) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود.');
    const displayValues = dataset.followupDisplayValuesByTicket.get(review.ticketNumber);
    const cellValues = dataset.cellDisplayValuesByTicket.get(review.ticketNumber);
    if (!displayValues || !cellValues) return sendError(res, 409, 'write_baseline_unavailable', 'تعذر تحديد خلايا التحديث بأمان؛ أعد قراءة التقييم.');
    const formulaColumns = dataset.formulaColumnsByTicket.get(review.ticketNumber) || [];
    const auth = authOf(req);
    const access = await writableColumnsForUser(auth.userId, auth.profile.role, formulaColumns);
    applyMerchantWaitStatus([review], await loadMerchantWaitSet());
    const { data: workStartRow } = await getAdminClient().from('ticket_work_starts')
      .select('started_by,started_at,source').eq('ticket_number', review.ticketNumber).maybeSingle();
    const workStartNames = workStartRow ? await userNames([workStartRow.started_by]) : new Map<string, string>();
    const workStart = workStartRow ? {
      startedAt: workStartRow.started_at as string, source: workStartRow.source as string,
      name: workStartNames.get(workStartRow.started_by) || 'موظف', mine: workStartRow.started_by === auth.userId,
    } : null;
    const { data: closureRow } = await getAdminClient().from('ticket_closure_reasons')
      .select('reason,note,closed_at').eq('ticket_number', review.ticketNumber).maybeSingle();
    return res.json({
      workStart,
      storePhone: dataset.storePhoneByTicket.get(review.ticketNumber) || null,
      closureReason: closureRow ? { reason: closureRow.reason as string, note: (closureRow.note as string | null) ?? null, closedAt: closureRow.closed_at as string } : null,
      review,
      expectedValues: formValuesFromDisplay(displayValues),
      cellValues,
      cellEditValues: dataset.cellEditValuesByTicket.get(review.ticketNumber) || {},
      editableColumns: access.columns,
      formulaColumns,
      permissionsAvailable: access.available,
      ...(await callContextFor(auth.userId, review.ticketNumber)),
      ...(await priorityContextFor(review)),
      duplicateTicket: false,
    });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});

async function priorityContextFor(review: { ticketNumber: string; stars: number | null; badReviews30Days: number | null }) {
  try {
    const { data } = await getAdminClient().from('ticket_priorities').select('priority').eq('ticket_number', review.ticketNumber).maybeSingle();
    return { priority: data?.priority || null, suggestedPriority: suggestPriority(review) };
  } catch {
    return { priority: null, suggestedPriority: suggestPriority(review) };
  }
}

async function callContextFor(userId: string, ticketNumber: string) {
  try {
    const admin = getAdminClient();
    const [{ data: calls, error }, { data: assignment }, { data: waitRow }] = await Promise.all([
      admin.from('call_attempts')
        .select('call_attempt_id,ticket_number,attempt_number,outcome,notes,callback_at,attempted_at,performed_by')
        .eq('ticket_number', ticketNumber).order('attempt_number').limit(3),
      admin.from('review_assignments').select('assigned_to,updated_at').eq('ticket_number', ticketNumber).maybeSingle(),
      admin.from('ticket_merchant_wait').select('note,set_by,created_at').eq('ticket_number', ticketNumber).maybeSingle(),
    ]);
    if (error) return { calls: [], callsAvailable: false, assignment: null, merchantWait: null };
    const names = await userNames([...(calls || []).map((row) => row.performed_by), assignment?.assigned_to, waitRow?.set_by]);
    const list = (calls || []).map((row) => ({ ...row, performed_by_name: names.get(row.performed_by) || 'موظف' }));
    return {
      calls: list,
      callsAvailable: true,
      attemptsUsed: list.length,
      answered: list.some((row) => row.outcome === 'answered'),
      merchantWait: waitRow ? { note: waitRow.note ?? null, since: waitRow.created_at, name: names.get(waitRow.set_by) || 'حساب' } : null,
      assignment: assignment ? { userId: assignment.assigned_to, name: names.get(assignment.assigned_to) || 'حساب', isMe: assignment.assigned_to === userId } : null,
    };
  } catch {
    return { calls: [], callsAvailable: false, assignment: null };
  }
}

apiRouter.post('/reviews/:ticketNumber/updates', requirePerm('act_update_review'), async (req, res) => {
  const parsed = followupUpdateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_followup_update', 'بيانات التحديث أو القيم السابقة غير مكتملة.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');

  let updates;
  try {
    updates = validateFollowupChanges(parsed.data.changes);
    callQueueCache = null;
  } catch (error) {
    return sendError(res, 400, 'invalid_followup_update', error instanceof Error ? error.message : 'بيانات التحديث غير صالحة.');
  }
  const requestId = parsed.data.requestId;
  const auth = authOf(req);
  const targetColumns = updates.map((update) => update.column);
  const clientExpectedValues = formValuesToColumns(parsed.data.expectedValues);
  const clientDesiredValues: Record<string, string | null> = Object.fromEntries(updates.map(({ column, value }) => [
    column, value === null || value === '' ? null : String(value),
  ]));
  if (updates.length === 0) {
    // Reason-only update: the sheet is untouched, only the administrative reason changes.
    const reason = parsed.data.closureReason && isClosureReason(parsed.data.closureReason) ? parsed.data.closureReason : UNKNOWN_CLOSURE_REASON;
    const { error: reasonError } = await getAdminClient().from('ticket_closure_reasons').upsert({
      ticket_number: ticketNumber, reason, note: parsed.data.closureNote || null,
      closed_by: auth.userId, updated_at: new Date().toISOString(),
    }, { onConflict: 'ticket_number' });
    if (reasonError) return sendError(res, 503, 'closure_reason_failed', 'تعذر حفظ سبب الإغلاق؛ حاول مرة أخرى.');
    return res.json({ status: 'succeeded', requestId, message: 'تم حفظ سبب الإغلاق.' });
  }
  const columnAccess = await writableColumnsForUser(auth.userId, auth.profile.role);
  if (!columnAccess.available) return sendError(res, 503, 'column_permissions_unavailable', 'تعذر التحقق من صلاحيات الأعمدة؛ لم نسجل طلباً ولم نكتب إلى الشيت.');
  if (targetColumns.some((column) => !columnAccess.columns.includes(column))) {
    return sendError(res, 403, 'column_permission_required', 'حسابك لا يملك منحة صريحة لكل أعمدة المتابعة المطلوبة.');
  }

  try {
    const admin = getAdminClient();
    const { data: existing, error: existingError } = await admin.from('pending_sheet_writes')
      .select('request_id,ticket_number,target_columns,previous_values,desired_values,status,attempt_count,requested_by,updated_at')
      .eq('request_id', requestId).maybeSingle();
    if (existingError) return sendError(res, 503, 'write_queue_unavailable', 'تعذر قراءة سجل التحديث المعلّق؛ لم نكتب إلى الشيت.');

    if (existing && (existing.ticket_number !== ticketNumber || existing.requested_by !== auth.userId
      || !sameStringMap(existing.previous_values || {}, clientExpectedValues)
      || !sameStringMap(existing.desired_values || {}, clientDesiredValues)
      || [...(existing.target_columns || [])].sort().join(',') !== [...targetColumns].sort().join(','))) {
      return sendError(res, 409, 'request_id_reused', 'معرّف الطلب مرتبط بتحديث مختلف؛ أعد تحميل التذكرة ثم احفظ من جديد.');
    }
    if (existing?.status === 'succeeded') {
      return res.json({ status: 'succeeded', requestId, message: 'هذا التحديث محفوظ مسبقاً.' });
    }
    if (existing?.status === 'conflict') {
      return sendError(res, 409, 'write_conflict', 'التحديث السابق متعارض؛ أعد تحميل التذكرة وراجع القيم الحالية قبل إنشاء طلب جديد.');
    }
    if (!(await sheetsWriteIsEnabled())) {
      return sendError(res, 503, 'sheets_write_disabled', 'الكتابة متوقفة حتى نجاح اختبار الربط وتفعيلها من إعدادات مدير النظام.');
    }

    const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
    if (dataset.appsScriptWriteEnabled !== true) {
      return sendError(res, 503, 'apps_script_write_disabled', 'بوابة Apps Script مغلقة أو تعذر التحقق منها؛ لم نسجل طلباً ولم نرسل كتابة.');
    }
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) {
      return resolution.reason === 'duplicate_ticket_number'
        ? sendError(res, 409, 'duplicate_ticket_number', 'رقم التذكرة مكرر في الشيت؛ أوقفنا الكتابة.')
        : sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة فارغ.');
    }
    const review = dataset.records.find((item) => item.ticketNumber === resolution.record.ticketNumber);
    const currentDisplayValues = dataset.followupDisplayValuesByTicket.get(ticketNumber);
    if (!review || !currentDisplayValues) return sendError(res, 409, 'write_baseline_unavailable', 'تعذر تحديد خلايا المتابعة بأمان.');
    const formulaColumns = dataset.formulaColumnsByTicket.get(ticketNumber) || [];
    if (targetColumns.some((column) => formulaColumns.includes(column))) {
      return sendError(res, 409, 'formula_cell_protected', 'إحدى الخلايا المطلوبة تحتوي صيغة؛ لم نضعها في الطابور ولم نرسل كتابة.');
    }

    const requestedStatus = parsed.data.changes.followupStatus;
    const action = requestedStatus === 'مغلق'
      ? 'followup.close'
      : (review.followupStatus || 'جديد') === 'جديد' && requestedStatus === 'قيد المتابعة'
        ? 'followup.start'
        : 'followup.update';
    const authorization = authorizeAction({
      role: auth.profile.role,
      active: auth.profile.isActive,
    }, action, reviewActionContext(review));
    if (!authorization.allowed) {
      return authorization.reason === 'outside_quality_scope'
        ? sendError(res, 403, 'quality_scope_restricted', 'يقتصر تحديث مدير الجودة على الحالات المصعّدة أو المتكررة وفق بيانات الشيت الحالية.')
        : sendError(res, 403, 'followup_forbidden', 'ليست لديك صلاحية تنفيذ تحديث المتابعة المطلوب.');
    }
    if (requestedStatus === 'مغلق') {
      if (!parsed.data.closureReason) {
        return sendError(res, 400, 'closure_reason_required', 'اختر «سبب الإغلاق» قبل إغلاق التذكرة.');
      }
      const effectiveConnectionStatus = Object.hasOwn(parsed.data.changes, 'connectionStatus')
        ? parsed.data.changes.connectionStatus
        : review.connectionStatus;
      const effectiveIssueOngoing = Object.hasOwn(parsed.data.changes, 'issueOngoing')
        ? parsed.data.changes.issueOngoing
        : review.issueOngoing;
      const effectiveActionTaken = Object.hasOwn(parsed.data.changes, 'actionTaken')
        ? parsed.data.changes.actionTaken
        : review.actionTaken;
      const effectiveTraderNotes = Object.hasOwn(parsed.data.changes, 'traderNotes')
        ? parsed.data.changes.traderNotes
        : review.traderNotes;
      if (effectiveIssueOngoing !== 'نعم' && effectiveIssueOngoing !== 'لا') {
        return sendError(res, 400, 'followup_close_incomplete', 'حدد هل المشكلة ما زالت قائمة قبل إغلاق المتابعة.');
      }
      try {
        closeFollowup({
          state: {
            status: (review.followupStatus || 'جديد') as ReviewStatus,
            attempts: [],
            connectionStatus: effectiveConnectionStatus as ConnectionStatus | null,
          },
          actionTaken: effectiveActionTaken,
          issueOngoing: effectiveIssueOngoing === 'نعم',
          hasFollowupPlan: Boolean(effectiveTraderNotes?.trim()),
        });
      } catch (error) {
        return sendError(res, 400, 'followup_close_incomplete', error instanceof Error ? error.message : 'لم تستوفِ شروط إغلاق المتابعة.');
      }
    }

    const priorValues: Record<string, string> = existing
      ? existing.previous_values as Record<string, string>
      : clientExpectedValues;
    const desiredValues: Record<string, string | null> = existing
      ? existing.desired_values as Record<string, string | null>
      : clientDesiredValues;
    const staleColumns = existing ? [] : targetColumns.filter((column) =>
      normalizeExpectedDisplay(clientExpectedValues[column] ?? '') !== (currentDisplayValues[column] ?? ''));

    const now = new Date().toISOString();
    await ensureReviewReceipt(ticketNumber, now);
    if (!existing) {
      const { data: inserted, error: insertError } = await admin.from('pending_sheet_writes').insert({
        request_id: requestId,
        ticket_number: ticketNumber,
        target_columns: targetColumns,
        previous_values: priorValues,
        desired_values: desiredValues,
        status: staleColumns.length ? 'conflict' : 'pending',
        attempt_count: 0,
        requested_by: auth.userId,
        last_error_code: staleColumns.length ? 'STALE_SOURCE' : null,
      }).select('request_id').maybeSingle();
      if (insertError || !inserted) return sendError(res, 503, 'write_queue_insert_failed', 'تعذر تسجيل طلب التحديث؛ لم نكتب إلى الشيت.');
    }

    if (staleColumns.length) {
      await addAudit({
        actorUserId: auth.userId, eventType: 'write_conflict', subjectType: 'review', ticketNumber,
        changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'conflict',
      });
      return sendError(res, 409, 'write_conflict', 'تغيّرت خلايا المتابعة منذ فتح التذكرة؛ لم نكتب شيئاً. أعد تحميل التقييم وراجع القيم.');
    }

    await addAudit({
      actorUserId: auth.userId, eventType: 'write_queued', subjectType: 'review', ticketNumber,
      changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'info',
    });

    if (!(await sheetsWriteIsEnabled())) {
      await admin.from('pending_sheet_writes').update({
        status: 'failed', last_error_code: 'SHEETS_WRITE_DISABLED', updated_at: new Date().toISOString(),
      }).eq('request_id', requestId);
      await addAudit({
        actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber,
        changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure',
      });
      return sendError(res, 503, 'sheets_write_disabled', 'تم إيقاف الكتابة قبل إرسال الطلب؛ بقي محفوظاً لإعادة المحاولة بعد التفعيل.');
    }

    const staleProcessingCutoff = new Date(Date.now() - 90_000).toISOString();
    if (existing?.status === 'processing' && Date.parse(existing.updated_at) > Date.parse(staleProcessingCutoff)) {
      return sendError(res, 409, 'write_in_progress', 'طلب التحديث نفسه قيد المعالجة؛ انتظر لحظات ثم أعد المحاولة بالمعرّف نفسه.');
    }
    let claim = admin.from('pending_sheet_writes').update({
      status: 'processing',
      attempt_count: Number(existing?.attempt_count || 0) + 1,
      last_error_code: null,
      updated_at: now,
    }).eq('request_id', requestId);
    if (existing?.status === 'processing') {
      claim = claim.eq('status', 'processing').lt('updated_at', staleProcessingCutoff);
    } else {
      claim = claim.in('status', ['pending', 'failed']);
    }
    const { data: claimed, error: claimError } = await claim.select('request_id,attempt_count').maybeSingle();
    if (claimError || !claimed) return sendError(res, 409, 'write_in_progress', 'تعذر حجز طلب التحديث؛ لم نرسل كتابة جديدة.');

    const bridgeRequest = {
      requestId,
      ticketNumber,
      expectedDisplayValues: priorValues,
      desiredValues,
    };
    const latestAccess = await writableColumnsForUser(auth.userId, auth.profile.role, formulaColumns);
    if (!latestAccess.available || targetColumns.some((column) => !latestAccess.columns.includes(column))) {
      await admin.from('pending_sheet_writes').update({
        status: 'failed', last_error_code: 'COLUMN_PERMISSION_REVOKED', updated_at: new Date().toISOString(),
      }).eq('request_id', requestId);
      return sendError(res, latestAccess.available ? 403 : 503, 'column_permission_required', 'صلاحية العمود لم تعد متاحة؛ لم نرسل الكتابة إلى Apps Script.');
    }
    let bridgeResult;
    try {
      bridgeResult = await writeAppsScriptCells({
        endpointUrl: GOOGLE_APPS_SCRIPT_URL,
        secret: GOOGLE_SHEETS_BRIDGE_HMAC_SECRET,
      }, bridgeRequest);
    } catch (error) {
      await admin.from('pending_sheet_writes').update({
        status: 'failed', last_error_code: 'SHEETS_BRIDGE_UNAVAILABLE', updated_at: new Date().toISOString(),
      }).eq('request_id', requestId);
      await addAudit({
        actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber,
        changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure',
      });
      const code = error instanceof SheetsBridgeError ? error.code : 'sheets_bridge_unavailable';
      return sendError(res, 503, code, 'تعذر تأكيد نتيجة الكتابة؛ بقي الطلب محفوظاً لإعادة المحاولة الآمنة.');
    }

    if (!bridgeResult.ok) {
      const conflict = ['write_conflict', 'duplicate_ticket_number', 'ticket_not_found'].includes(bridgeResult.error.code);
      const errorCode = bridgeResult.error.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64);
      await admin.from('pending_sheet_writes').update({
        status: conflict ? 'conflict' : 'failed', last_error_code: errorCode, updated_at: new Date().toISOString(),
      }).eq('request_id', requestId);
      await addAudit({
        actorUserId: auth.userId, eventType: conflict ? 'write_conflict' : 'write_failed', subjectType: 'review', ticketNumber,
        changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues,
        outcome: conflict ? 'conflict' : 'failure',
      });
      const status = bridgeResult.error.code === 'ticket_not_found' ? 404 : conflict ? 409 : 503;
      return sendError(res, status, errorCode.toLowerCase(), conflict
        ? 'اكتشف الجسر تعارضاً أو مشكلة في هوية التذكرة؛ لم يستبدل قيمة مختلفة.'
        : 'رفض جسر Apps Script التحديث؛ بقي الطلب مسجلاً للمراجعة أو المحاولة الآمنة.');
    }

    let verifiedDataset: ReviewDataset;
    try {
      verifiedDataset = await readReviewsFromAppsScript({ forceRefresh: true });
    } catch {
      await admin.from('pending_sheet_writes').update({
        status: 'failed', last_error_code: 'WRITE_VERIFY_FAILED', updated_at: new Date().toISOString(),
      }).eq('request_id', requestId);
      await addAudit({
        actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber,
        changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure',
      });
      return sendError(res, 503, 'write_verify_failed', 'أرسلنا الطلب لكن تعذر تأكيد القيم بقراءة جديدة؛ أعد المحاولة بالمعرّف نفسه.');
    }
    const verifiedResolution = resolveUniqueTicket(verifiedDataset.allRecords, ticketNumber);
    const verifiedReview = verifiedResolution.safe
      ? verifiedDataset.records.find((item) => item.ticketNumber === ticketNumber)
      : undefined;
    const verifiedDisplay = verifiedDataset.followupDisplayValuesByTicket.get(ticketNumber);
    const verifiedForm = verifiedReview ? formValuesFromReview(verifiedReview) : null;
    const verified = Boolean(verifiedReview && verifiedDisplay && verifiedForm) && targetColumns.every((column) => {
      const desired = desiredValues[column] ?? null;
      if (column === 'K') {
        const current = verifiedForm!.contactedAt;
        return desired === null ? current === null : Boolean(current && Date.parse(current) === Date.parse(desired));
      }
      return (verifiedDisplay![column] ?? '') === (desired ?? '');
    });
    if (!verified) {
      await admin.from('pending_sheet_writes').update({
        status: 'conflict', last_error_code: 'WRITE_VERIFY_MISMATCH', updated_at: new Date().toISOString(),
      }).eq('request_id', requestId);
      await addAudit({
        actorUserId: auth.userId, eventType: 'write_conflict', subjectType: 'review', ticketNumber,
        changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'conflict',
      });
      return sendError(res, 409, 'write_verify_mismatch', 'لم تطابق القراءة اللاحقة القيم المطلوبة؛ أوقفنا أي إعادة كتابة تلقائية.');
    }

    await addAudit({
      actorUserId: auth.userId, eventType: 'write_succeeded', subjectType: 'review', ticketNumber,
      changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'success',
    });
    await autoRecordWorkStart(ticketNumber, auth.userId, now);
    if (desiredValues.T === 'مغلق') {
      const reason = parsed.data.closureReason && isClosureReason(parsed.data.closureReason)
        ? parsed.data.closureReason : UNKNOWN_CLOSURE_REASON;
      await admin.from('ticket_closure_reasons').upsert({
        ticket_number: ticketNumber, reason, note: parsed.data.closureNote || null,
        closed_by: auth.userId, updated_at: new Date().toISOString(),
      }, { onConflict: 'ticket_number' }).then(() => undefined, () => undefined);
    }
    const { error: completeError } = await admin.from('pending_sheet_writes').update({
      status: 'succeeded', last_error_code: null, updated_at: new Date().toISOString(),
    }).eq('request_id', requestId);
    if (completeError) return sendError(res, 503, 'write_status_unavailable', 'تم التحقق من التحديث، لكن تعذر إقفال سجل الطلب؛ أعد المحاولة بالمعرّف نفسه.');
    return res.json({ status: 'succeeded', requestId, message: 'تم حفظ خلايا المتابعة المطلوبة والتحقق منها. لم تتغير A:J أو الصفوف.' });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة؛ بقيت الكتابة مغلقة.');
    if (error instanceof SheetsBridgeError) return sendError(res, 503, error.code, 'تعذر الاتصال بجسر Sheets؛ لم نؤكد اكتمال التحديث.');
    if (error instanceof ReviewSheetError) return sendSheetReadError(res, error);
    return sendError(res, 503, 'followup_write_unavailable', 'تعذر إكمال تحديث المتابعة أو تسجيله؛ لم نعتبره ناجحاً.');
  }
});
apiRouter.post('/reviews/:ticketNumber/cells', requirePerm('act_update_review'), async (req, res) => {
  const parsed = generalCellUpdateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_cell_update', 'بيانات الخلايا أو القيم السابقة غير مكتملة.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');

  let updates;
  try { updates = validateGeneralCellChanges(parsed.data.changes); }
  catch (error) { return sendError(res, 400, 'invalid_cell_update', error instanceof Error ? error.message : 'بيانات الخلايا غير صالحة.'); }
  if (updates.some(({ column }) => !isGeneralCellColumn(column))) {
    return sendError(res, 400, 'invalid_cell_update', 'هذا المسار لا يقبل إلا الأعمدة A وC:J.');
  }
  const requestId = parsed.data.requestId;
  const auth = authOf(req);
  const targetColumns = updates.map(({ column }) => column);
  const clientExpectedValues: Record<string, string> = Object.fromEntries(targetColumns.map((column) => [
    column, parsed.data.expectedValues[column] ?? '',
  ]));
  const clientDesiredValues: Record<string, string | number | null> = Object.fromEntries(updates.map(({ column, value }) => [column, value]));
  const initialAccess = await writableColumnsForUser(auth.userId, auth.profile.role);
  if (!initialAccess.available) return sendError(res, 503, 'column_permissions_unavailable', 'تعذر التحقق من صلاحيات الأعمدة؛ لم نسجل طلباً ولم نكتب إلى الشيت.');
  if (targetColumns.some((column) => !initialAccess.columns.includes(column))) {
    return sendError(res, 403, 'column_permission_required', 'لا يملك حسابك منحة صريحة لكل الأعمدة المطلوبة.');
  }

  try {
    const admin = getAdminClient();
    callQueueCache = null;
    const { data: existing, error: existingError } = await admin.from('pending_sheet_writes')
      .select('request_id,ticket_number,target_columns,previous_values,desired_values,status,attempt_count,requested_by,updated_at')
      .eq('request_id', requestId).maybeSingle();
    if (existingError) return sendError(res, 503, 'write_queue_unavailable', 'تعذر قراءة سجل التحديث؛ لم نكتب إلى الشيت.');
    if (existing && (existing.ticket_number !== ticketNumber || existing.requested_by !== auth.userId
      || !sameStringMap(existing.previous_values || {}, clientExpectedValues)
      || !sameStringMap(existing.desired_values || {}, clientDesiredValues)
      || [...(existing.target_columns || [])].sort().join(',') !== [...targetColumns].sort().join(','))) {
      return sendError(res, 409, 'request_id_reused', 'معرّف الطلب مرتبط بتغيير مختلف؛ أعد تحميل البيانات ثم أنشئ طلباً جديداً.');
    }
    if (existing?.status === 'succeeded') return res.json({ status: 'succeeded', requestId, message: 'هذا التحديث محفوظ مسبقاً.' });
    if (existing?.status === 'conflict') return sendError(res, 409, 'write_conflict', 'التحديث السابق متعارض؛ أعد تحميل التقييم قبل إنشاء طلب جديد.');
    if (!(await sheetsWriteIsEnabled())) return sendError(res, 503, 'sheets_write_disabled', 'الكتابة إلى الشيت متوقفة حالياً.');

    const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
    if (dataset.appsScriptWriteEnabled !== true) return sendError(res, 503, 'apps_script_write_disabled', 'بوابة Apps Script مغلقة أو غير مؤكدة؛ لم نرسل كتابة.');
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) {
      return resolution.reason === 'duplicate_ticket_number'
        ? sendError(res, 409, 'duplicate_ticket_number', 'رقم التذكرة مكرر في المصدر؛ أوقفنا الكتابة.')
        : sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة فارغ.');
    }
    const review = dataset.records.find((item) => item.ticketNumber === resolution.record.ticketNumber);
    const currentValues = dataset.cellDisplayValuesByTicket.get(ticketNumber);
    const formulaColumns = dataset.formulaColumnsByTicket.get(ticketNumber) || [];
    if (!review || !currentValues) return sendError(res, 409, 'write_baseline_unavailable', 'تعذر تحديد خلايا المصدر بأمان.');
    if (targetColumns.some((column) => formulaColumns.includes(column))) {
      if (existing) {
        await admin.from('pending_sheet_writes').update({ status: 'conflict', last_error_code: 'FORMULA_CELL', updated_at: new Date().toISOString() }).eq('request_id', requestId);
        await addAudit({ actorUserId: auth.userId, eventType: 'write_conflict', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: existing.previous_values || {}, newValues: existing.desired_values || {}, outcome: 'conflict' });
      }
      return sendError(res, 409, 'formula_cell_protected', 'إحدى الخلايا المطلوبة تحتوي صيغة؛ لم نرسل كتابة إليها.');
    }
    const authorization = authorizeAction({ role: auth.profile.role, active: auth.profile.isActive }, 'followup.update', reviewActionContext(review));
    if (!authorization.allowed) {
      return authorization.reason === 'outside_quality_scope'
        ? sendError(res, 403, 'quality_scope_restricted', 'يقتصر تحديث مدير الجودة على الحالات المصعّدة أو المتكررة.')
        : sendError(res, 403, 'cell_update_forbidden', 'ليست لديك صلاحية تعديل خلايا المصدر.');
    }

    const priorValues: Record<string, string> = existing ? existing.previous_values as Record<string, string> : clientExpectedValues;
    const desiredValues: Record<string, string | number | null> = existing ? existing.desired_values as Record<string, string | number | null> : clientDesiredValues;
    const staleColumns = existing ? [] : targetColumns.filter((column) => (clientExpectedValues[column] ?? '') !== (currentValues[column] ?? ''));
    const now = new Date().toISOString();
    await ensureReviewReceipt(ticketNumber, now);
    if (!existing) {
      const { data: inserted, error: insertError } = await admin.from('pending_sheet_writes').insert({
        request_id: requestId, ticket_number: ticketNumber, target_columns: targetColumns,
        previous_values: priorValues, desired_values: desiredValues,
        status: staleColumns.length ? 'conflict' : 'pending', attempt_count: 0, requested_by: auth.userId,
        last_error_code: staleColumns.length ? 'STALE_SOURCE' : null,
      }).select('request_id').maybeSingle();
      if (insertError || !inserted) return sendError(res, 503, 'write_queue_insert_failed', 'تعذر تسجيل طلب التعديل؛ لم نكتب إلى الشيت.');
    }
    if (staleColumns.length) {
      await addAudit({ actorUserId: auth.userId, eventType: 'write_conflict', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'conflict' });
      return sendError(res, 409, 'write_conflict', 'تغيرت خلية أو أكثر منذ تحميل التقييم؛ أعد تحميل البيانات وراجعها.');
    }
    await addAudit({ actorUserId: auth.userId, eventType: 'write_queued', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'info' });
    if (!(await sheetsWriteIsEnabled())) {
      await admin.from('pending_sheet_writes').update({ status: 'failed', last_error_code: 'SHEETS_WRITE_DISABLED', updated_at: new Date().toISOString() }).eq('request_id', requestId);
      await addAudit({ actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure' });
      return sendError(res, 503, 'sheets_write_disabled', 'تم إغلاق بوابة الكتابة قبل الإرسال؛ بقي الطلب مسجلاً دون تغيير الشيت.');
    }

    const staleCutoff = new Date(Date.now() - 90_000).toISOString();
    if (existing?.status === 'processing' && Date.parse(existing.updated_at) > Date.parse(staleCutoff)) {
      return sendError(res, 409, 'write_in_progress', 'الطلب نفسه قيد المعالجة؛ انتظر ثم أعد المحاولة بالمعرّف نفسه.');
    }
    let claim = admin.from('pending_sheet_writes').update({ status: 'processing', attempt_count: Number(existing?.attempt_count || 0) + 1, last_error_code: null, updated_at: now }).eq('request_id', requestId);
    claim = existing?.status === 'processing'
      ? claim.eq('status', 'processing').lt('updated_at', staleCutoff)
      : claim.in('status', ['pending', 'failed']);
    const { data: claimed, error: claimError } = await claim.select('request_id').maybeSingle();
    if (claimError || !claimed) return sendError(res, 409, 'write_in_progress', 'تعذر حجز طلب التعديل؛ لم نرسل كتابة جديدة.');

    const latestAccess = await writableColumnsForUser(auth.userId, auth.profile.role, formulaColumns);
    if (!latestAccess.available || targetColumns.some((column) => !latestAccess.columns.includes(column))) {
      await admin.from('pending_sheet_writes').update({ status: 'failed', last_error_code: 'COLUMN_PERMISSION_REVOKED', updated_at: new Date().toISOString() }).eq('request_id', requestId);
      await addAudit({ actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure' });
      return sendError(res, latestAccess.available ? 403 : 503, 'column_permission_required', 'لم تعد صلاحية كل الأعمدة المطلوبة متاحة؛ لم نرسل الكتابة.');
    }

    let bridgeResult;
    try {
      bridgeResult = await writeAppsScriptCells({ endpointUrl: GOOGLE_APPS_SCRIPT_URL, secret: GOOGLE_SHEETS_BRIDGE_HMAC_SECRET }, {
        requestId, ticketNumber, expectedDisplayValues: priorValues, desiredValues,
      });
    } catch (error) {
      await admin.from('pending_sheet_writes').update({ status: 'failed', last_error_code: 'SHEETS_BRIDGE_UNAVAILABLE', updated_at: new Date().toISOString() }).eq('request_id', requestId);
      await addAudit({ actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure' });
      const code = error instanceof SheetsBridgeError ? error.code : 'sheets_bridge_unavailable';
      return sendError(res, 503, code, 'تعذر تأكيد نتيجة الجسر؛ بقي الطلب محفوظاً لإعادة المحاولة الآمنة.');
    }
    if (!bridgeResult.ok) {
      const conflict = ['write_conflict', 'duplicate_ticket_number', 'ticket_not_found', 'formula_cell'].includes(bridgeResult.error.code);
      const errorCode = bridgeResult.error.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 64);
      await admin.from('pending_sheet_writes').update({ status: conflict ? 'conflict' : 'failed', last_error_code: errorCode, updated_at: new Date().toISOString() }).eq('request_id', requestId);
      await addAudit({ actorUserId: auth.userId, eventType: conflict ? 'write_conflict' : 'write_failed', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: conflict ? 'conflict' : 'failure' });
      return sendError(res, conflict ? 409 : 503, errorCode.toLowerCase(), bridgeResult.error.code === 'formula_cell'
        ? 'ظهرت صيغة في خلية مطلوبة؛ لم نكتب فوقها.' : 'رفض جسر Apps Script الطلب أو اكتشف تعارضاً؛ لم يستبدل قيمة مختلفة.');
    }

    let verifiedDataset: ReviewDataset;
    try { verifiedDataset = await readReviewsFromAppsScript({ forceRefresh: true }); }
    catch {
      await admin.from('pending_sheet_writes').update({ status: 'failed', last_error_code: 'WRITE_VERIFY_FAILED', updated_at: new Date().toISOString() }).eq('request_id', requestId);
      await addAudit({ actorUserId: auth.userId, eventType: 'write_failed', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'failure' });
      return sendError(res, 503, 'write_verify_failed', 'تعذر تأكيد التحديث بقراءة لاحقة؛ أعد المحاولة بالمعرّف نفسه.');
    }
    const verifiedResolution = resolveUniqueTicket(verifiedDataset.allRecords, ticketNumber);
    const verifiedValues = verifiedResolution.safe ? verifiedDataset.cellDisplayValuesByTicket.get(ticketNumber) : undefined;
    const verified = Boolean(verifiedValues) && targetColumns.every((column) => sameCellValueForVerify(
      verifiedDataset.cellEditValuesByTicket.get(ticketNumber)?.[column], desiredValues[column], column,
    ));
    if (!verified) {
      await admin.from('pending_sheet_writes').update({ status: 'conflict', last_error_code: 'WRITE_VERIFY_MISMATCH', updated_at: new Date().toISOString() }).eq('request_id', requestId);
      await addAudit({ actorUserId: auth.userId, eventType: 'write_conflict', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'conflict' });
      return sendError(res, 409, 'write_verify_mismatch', 'لم تطابق القراءة اللاحقة القيم المطلوبة؛ أوقفنا أي إعادة كتابة تلقائية.');
    }
    await addAudit({ actorUserId: auth.userId, eventType: 'write_succeeded', subjectType: 'review', ticketNumber, changedColumns: targetColumns, oldValues: priorValues, newValues: desiredValues, outcome: 'success' });
    const { error: completeError } = await admin.from('pending_sheet_writes').update({ status: 'succeeded', last_error_code: null, updated_at: new Date().toISOString() }).eq('request_id', requestId);
    if (completeError) return sendError(res, 503, 'write_status_unavailable', 'تم تأكيد الخلايا لكن تعذر إقفال سجل الطلب؛ أعد المحاولة بالمعرّف نفسه.');
    return res.json({ status: 'succeeded', requestId, message: 'تم حفظ الخلايا المصرح بها والتحقق منها؛ لم نغيّر العمود B أو الصفوف كاملة.' });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة؛ بقيت الكتابة مغلقة.');
    if (error instanceof SheetsBridgeError) return sendError(res, 503, error.code, 'تعذر الاتصال بجسر Sheets أو التحقق من بياناته.');
    if (error instanceof ReviewSheetError) return sendSheetReadError(res, error);
    return sendError(res, 503, 'cell_write_unavailable', 'تعذر إكمال تحديث الخلايا أو تسجيله؛ لم نعتبره ناجحاً.');
  }
});
apiRouter.post('/reviews/:ticketNumber/calls', requirePerm('act_log_calls'), (_req, res) => sendError(res, 503, 'calls_write_disabled', 'تسجيل الاتصالات غير متاح حتى تهيئة قاعدة التشغيل وموافقة منفصلة؛ لم يتم حفظ أي شيء.'));
apiRouter.get('/reports', requirePerm('page_reports'), async (_req, res) => {
  try {
    const dataset = await readReviewsFromAppsScript();
    callQueueCache = null;
    applyMerchantWaitStatus(dataset.records, await loadMerchantWaitSet());
    const countBy = (select: (review: Review) => string | null) => {
      const counts = new Map<string, number>();
      for (const review of dataset.records) {
        const key = select(review)?.trim();
        if (key) counts.set(key, (counts.get(key) || 0) + 1);
      }
      return [...counts.entries()].map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)).slice(0, 10);
    };
    const metrics = calculateDashboardMetrics(dataset.records.map(toAnalyticsRecord), dataset.syncedAt);
    const closedRecords = dataset.records.filter((review) => review.followupStatus === 'مغلق');
    const closureRows = closedRecords.length
      ? (await getAdminClient().from('ticket_closure_reasons').select('ticket_number,reason')
        .in('ticket_number', closedRecords.slice(0, 1000).map((review) => review.ticketNumber)).limit(1000)).data || []
      : [];
    const reasonByTicket = new Map(closureRows.map((row) => [String(row.ticket_number), String(row.reason)]));
    const closureCounts = new Map<string, number>();
    for (const review of closedRecords) {
      const label = reasonByTicket.get(review.ticketNumber) || UNKNOWN_CLOSURE_REASON;
      closureCounts.set(label, (closureCounts.get(label) || 0) + 1);
    }
    const nowMs = Date.now();
    const weekly = buildWeeklyReport(dataset.records, { startMs: nowMs - 7 * 86_400_000, endMs: nowMs + 60_000 });
    return res.json({
      reasonStats: buildReasonStats(dataset.records),
      closureBreakdown: [...closureCounts.entries()].map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
      closureCoverage: { closed: closedRecords.length, withReason: closedRecords.filter((review) => reasonByTicket.has(review.ticketNumber)).length },
      weekly,
      readOnly: true,
      writeEnabled: false,
      sourceReadAt: dataset.syncedAt,
      rowsSeen: dataset.rowsSeen,
      rowsAccepted: dataset.rowsAccepted,
      rowsRejected: dataset.rowsRejected,
      duplicateTickets: dataset.duplicateTickets,
      missingTicketCount: dataset.missingTicketCount,
      statusBreakdown: countBy((review) => review.operationalStatus),
      reasonBreakdown: countBy((review) => review.dissatisfactionReason),
      repeatedStores: metrics.repeatedStores,
      topStores: metrics.topStores,
    });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});
apiRouter.get('/call-script', requirePerm('widget_call_script'), (_req, res) => res.json(CALL_SCRIPT));

apiRouter.get('/message-templates', requirePerm('page_reviews'), async (_req, res) => {
  try {
    const { data, error } = await getAdminClient().from('message_templates')
      .select('template_id,name,body,sort_order,updated_at,category').order('sort_order').limit(100);
    if (error) return sendError(res, 503, 'templates_unavailable', 'تعذر تحميل القوالب.');
    return res.json({ items: (data || []).map((row) => ({ templateId: row.template_id, name: row.name, body: row.body, sortOrder: row.sort_order, updatedAt: row.updated_at, category: (row.category as string) || 'عام' })) });
  } catch { return sendError(res, 503, 'templates_unavailable', 'تعذر تحميل القوالب.'); }
});

const templateSchema = z.object({ name: z.string().trim().min(2).max(80), body: z.string().trim().min(5).max(2000), sortOrder: z.number().int().min(0).max(10000).optional(), category: z.string().trim().min(2).max(80).optional() });

apiRouter.post('/message-templates', requirePerm('act_alerts_send'), async (req, res) => {
  const parsed = templateSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_template', 'اسم القالب ونصه مطلوبان.');
  try {
    const { data, error } = await getAdminClient().from('message_templates').insert({
      name: parsed.data.name, body: parsed.data.body, sort_order: parsed.data.sortOrder ?? 100, category: parsed.data.category || 'عام', updated_by: authOf(req).userId,
    }).select('template_id').single();
    if (error || !data) return sendError(res, 503, 'template_save_failed', 'تعذر إنشاء القالب.');
    await addAudit({ actorUserId: authOf(req).userId, eventType: 'other', subjectType: 'system', newValues: { features: { template: parsed.data.name } } });
    return res.status(201).json({ ok: true, templateId: data.template_id, message: 'تم إنشاء القالب.' });
  } catch { return sendError(res, 503, 'template_save_failed', 'تعذر إنشاء القالب.'); }
});

apiRouter.patch('/message-templates/:id', requirePerm('act_alerts_send'), async (req, res) => {
  const parsed = templateSchema.partial().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_template', 'بيانات القالب غير صالحة.');
  try {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: authOf(req).userId };
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.body !== undefined) patch.body = parsed.data.body;
    if (parsed.data.sortOrder !== undefined) patch.sort_order = parsed.data.sortOrder;
    if (parsed.data.category !== undefined) patch.category = parsed.data.category;
    const { data, error } = await getAdminClient().from('message_templates').update(patch).eq('template_id', req.params.id).select('template_id').maybeSingle();
    if (error || !data) return sendError(res, 404, 'template_not_found', 'القالب غير موجود.');
    return res.json({ ok: true, message: 'تم حفظ القالب.' });
  } catch { return sendError(res, 503, 'template_save_failed', 'تعذر حفظ القالب.'); }
});

apiRouter.delete('/message-templates/:id', requirePerm('act_alerts_send'), async (req, res) => {
  try {
    const { data, error } = await getAdminClient().from('message_templates').delete().eq('template_id', req.params.id).select('template_id').maybeSingle();
    if (error || !data) return sendError(res, 404, 'template_not_found', 'القالب غير موجود.');
    return res.json({ ok: true, message: 'تم حذف القالب.' });
  } catch { return sendError(res, 503, 'template_save_failed', 'تعذر حذف القالب.'); }
});

apiRouter.get('/sync/status', requirePerm('page_settings'), (_req, res) => res.json({
  sync: {
    status: appConfiguration.sheetsReadConfigured ? 'idle' : 'not_configured',
    last_attempt_at: null, last_success_at: null, rows_seen: 0, rows_accepted: 0, rows_rejected: 0, error_code: null,
  },
  writeEnabled: false,
}));

apiRouter.post('/sync', requirePerm('act_sync'), async (_req, res) => {
  try {
    const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
    return res.json({
      ok: true,
      mode: 'read_only',
      writeEnabled: false,
      syncedAt: dataset.syncedAt,
      rowsSeen: dataset.rowsSeen,
      rowsAccepted: dataset.rowsAccepted,
      rowsRejected: dataset.rowsRejected,
      duplicateTickets: dataset.duplicateTickets,
      missingTicketCount: dataset.missingTicketCount,
      message: 'تمت قراءة المصدر والتحقق من أرقام التذاكر فقط؛ لم تُكتب بيانات إلى الشيت أو قاعدة التشغيل.',
    });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});

/* ---------------------------------------------------------------- *
 * Notifications and call attempts
 * ---------------------------------------------------------------- */
const alertScope = (userId: string, role: SystemRole) =>
  `recipient_user_id.eq.${userId},and(recipient_user_id.is.null,target_role.eq.${role})`;

const sendAlertSchema = z.object({
  audience: z.enum(['all', 'role', 'user']),
  role: z.enum(['system_admin', 'company_manager', 'quality_manager', 'review_agent', 'viewer']).optional(),
  recipientUserId: z.string().uuid().optional(),
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(1000),
  severity: z.enum(['info', 'success', 'warning', 'danger']).default('info'),
  ticketNumber: z.string().trim().max(128).optional(),
}).strict();

async function userNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (!unique.length) return names;
  const { data } = await getAdminClient().from('app_users').select('user_id,full_name').in('user_id', unique).limit(500);
  for (const user of data || []) names.set(user.user_id as string, user.full_name as string);
  return names;
}

apiRouter.get('/alerts', requirePerm('page_alerts'), async (req, res) => {
  try {
    const auth = authOf(req);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    let query = getAdminClient().from('notifications')
      .select('notification_id,notification_type,title,message,severity,is_manual,ticket_number,target_role,recipient_user_id,created_by,created_at,read_at')
      .or(alertScope(auth.userId, auth.profile.role))
      .order('created_at', { ascending: false }).limit(limit);
    if (req.query.unread === '1') query = query.is('read_at', null);
    const { data, error } = await query;
    if (error) return sendError(res, 503, 'alerts_unavailable', 'تعذر تحميل الإشعارات.');
    const names = await userNames((data || []).map((row) => row.created_by));
    return res.json({ items: (data || []).map((row) => ({ ...row, created_by_name: names.get(row.created_by as string) || null })) });
  } catch {
    return sendError(res, 503, 'alerts_unavailable', 'قاعدة الإشعارات غير متاحة.');
  }
});

apiRouter.get('/alerts/unread', requirePerm('page_alerts'), async (req, res) => {
  try {
    const auth = authOf(req);
    const { count, error } = await getAdminClient().from('notifications')
      .select('notification_id', { count: 'exact', head: true })
      .or(alertScope(auth.userId, auth.profile.role)).is('read_at', null).limit(1);
    if (error) return sendError(res, 503, 'alerts_unavailable', 'تعذر حساب الإشعارات غير المقروءة.');
    return res.json({ count: count || 0 });
  } catch {
    return sendError(res, 503, 'alerts_unavailable', 'قاعدة الإشعارات غير متاحة.');
  }
});

apiRouter.post('/alerts/read-all', requirePerm('page_alerts'), async (req, res) => {
  try {
    const auth = authOf(req);
    const { data, error } = await getAdminClient().from('notifications').update({ read_at: new Date().toISOString() })
      .or(alertScope(auth.userId, auth.profile.role)).is('read_at', null).select('notification_id').limit(500);
    if (error) return sendError(res, 503, 'alert_update_failed', 'تعذر تحديث الإشعارات.');
    return res.json({ ok: true, count: (data || []).length });
  } catch {
    return sendError(res, 503, 'alert_update_failed', 'تعذر تحديث الإشعارات.');
  }
});

apiRouter.patch('/alerts/:id/read', requirePerm('page_alerts'), async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: item, error: readError } = await admin.from('notifications')
      .select('notification_id,target_role,recipient_user_id,read_at')
      .eq('notification_id', req.params.id).maybeSingle();
    if (readError || !item) return sendError(res, 404, 'alert_not_found', 'الإشعار غير موجود.');
    if (item.recipient_user_id !== auth.userId && !(item.recipient_user_id === null && item.target_role === auth.profile.role)) {
      return sendError(res, 403, 'forbidden', 'ليس لديك صلاحية لهذا الإشعار.');
    }
    if (item.read_at) return res.json({ ok: true });
    const { error } = await admin.from('notifications').update({ read_at: new Date().toISOString() }).eq('notification_id', req.params.id);
    if (error) return sendError(res, 503, 'alert_update_failed', 'تعذر تحديث الإشعار.');
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, 'alert_update_failed', 'تعذر تحديث الإشعار.');
  }
});

apiRouter.post('/alerts/delete-read', requirePerm('act_alerts_delete'), async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: own, error: ownError } = await admin.from('notifications')
      .select('notification_id').eq('recipient_user_id', auth.userId).not('read_at', 'is', null).limit(500);
    const { data: roleRows, error: roleError } = await admin.from('notifications')
      .select('notification_id').is('recipient_user_id', null).eq('target_role', auth.profile.role).not('read_at', 'is', null).limit(500);
    if (ownError || roleError) return sendError(res, 503, 'alert_delete_failed', 'تعذر حذف الإشعارات.');
    const ids = [...(own || []), ...(roleRows || [])].map((row) => row.notification_id);
    if (!ids.length) return res.json({ ok: true, count: 0 });
    for (let index = 0; index < ids.length; index += 100) {
      const { error } = await admin.from('notifications').delete().in('notification_id', ids.slice(index, index + 100));
      if (error) return sendError(res, 503, 'alert_delete_failed', 'تعذر حذف بعض الإشعارات.');
    }
    await addAudit({ actorUserId: auth.userId, eventType: 'other', subjectType: 'system', outcome: 'info' });
    return res.json({ ok: true, count: ids.length });
  } catch {
    return sendError(res, 503, 'alert_delete_failed', 'تعذر حذف الإشعارات.');
  }
});

apiRouter.delete('/alerts/:id', requirePerm('act_alerts_delete'), async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: item, error: readError } = await admin.from('notifications')
      .select('notification_id,recipient_user_id,target_role,read_at').eq('notification_id', req.params.id).maybeSingle();
    if (readError || !item) return sendError(res, 404, 'alert_not_found', 'الإشعار غير موجود.');
    const mine = item.recipient_user_id === auth.userId
      || (item.recipient_user_id === null && item.target_role === auth.profile.role);
    if (!mine) return sendError(res, 403, 'forbidden', 'ليس لديك صلاحية لحذف هذا الإشعار.');
    if (!item.read_at) return sendError(res, 409, 'alert_not_read', 'علّم الإشعار كمقروء أولاً ثم احذفه.');
    const { error } = await admin.from('notifications').delete().eq('notification_id', item.notification_id);
    if (error) return sendError(res, 503, 'alert_delete_failed', 'تعذر حذف الإشعار.');
    await addAudit({ actorUserId: auth.userId, eventType: 'other', subjectType: 'system', outcome: 'info' });
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, 'alert_delete_failed', 'تعذر حذف الإشعار.');
  }
});

apiRouter.post('/alerts/send', requirePerm('act_alerts_send'), async (req, res) => {
  const parsed = sendAlertSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_alert', 'اكتب عنواناً ونصاً صالحين للرسالة (حتى 120 و1000 حرف).');
  const auth = authOf(req);
  const input = parsed.data;
  try {
    const accounts = await activeAccounts();
    let recipients: string[] = [];
    if (input.audience === 'all') recipients = [...accounts.keys()];
    else if (input.audience === 'role') {
      if (!input.role) return sendError(res, 400, 'invalid_alert', 'حدد الدور المستهدف.');
      recipients = recipientsForRoles(accounts, [input.role]);
    } else {
      if (!input.recipientUserId || !accounts.has(input.recipientUserId)) return sendError(res, 404, 'recipient_not_found', 'الحساب المستهدف غير موجود أو معطل.');
      recipients = [input.recipientUserId];
    }
    if (!recipients.length) return sendError(res, 409, 'no_recipients', 'لا يوجد حساب نشط مطابق للاختيار.');
    let ticketNumber: string | null = null;
    if (input.ticketNumber) {
      const dataset = await readReviewsFromAppsScript();
      const resolution = resolveUniqueTicket(dataset.allRecords, input.ticketNumber);
      if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'رقم التذكرة غير موجود أو غير فريد.');
      ticketNumber = String(resolution.record.ticketNumber || '');
      if (!ticketNumber) return sendError(res, 404, 'review_not_found', 'رقم التذكرة غير موجود.');
      await ensureReviewReceipt(ticketNumber, new Date().toISOString());
    }
    const targetRole = input.audience === 'role' ? input.role || null : null;
    const sent = await deliverNotifications([{
      type: 'manual', title: input.title, message: input.message, severity: input.severity,
      ticketNumber, recipients, targetRole, createdBy: auth.userId, isManual: true,
    }]);
    await addAudit({
      actorUserId: auth.userId, eventType: 'notification_created', subjectType: 'system',
      newValues: {}, outcome: 'info',
    });
    return res.json({ sent, message: sent ? `تم إرسال الإشعار إلى ${sent} حساب.` : 'لم يُرسل إشعار جديد.' });
  } catch {
    return sendError(res, 503, 'alert_send_failed', 'تعذر إرسال الإشعار.');
  }
});

apiRouter.get('/users/directory', requirePerm('act_directory'), async (_req, res) => {
  try {
    const { data, error } = await getAdminClient().from('app_users')
      // Deactivated and deleted accounts never appear in pickers, filters or recipient lists.
      .select('user_id,full_name,role,is_active').is('deleted_at', null).eq('is_active', true).order('full_name').limit(500);
    if (error) return sendError(res, 503, 'users_unavailable', 'تعذر تحميل الحسابات.');
    return res.json({ items: (data || []).map((row) => ({ userId: row.user_id, fullName: row.full_name, role: row.role, isActive: row.is_active })) });
  } catch {
    return sendError(res, 503, 'users_unavailable', 'تعذر تحميل الحسابات.');
  }
});

const callOutcomeValues = ['answered', 'no_answer', 'invalid_number', 'callback_requested'] as const;
type CallOutcome = (typeof callOutcomeValues)[number];
const callAttemptSchema = z.object({
  requestId: z.string().uuid(),
  outcome: z.enum(callOutcomeValues),
  notes: z.string().max(1000).optional().default(''),
  callbackAt: z.string().datetime({ offset: true }).nullable().optional(),
  attemptedAt: z.string().datetime({ offset: true }).optional(),
}).strict();


apiRouter.post('/reviews/:ticketNumber/calls', requirePerm('act_log_calls'), async (req, res) => {
  const parsed = callAttemptSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_call_attempt', 'بيانات المحاولة غير مكتملة.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  const input = parsed.data;
  if (requiresCallback(input.outcome) && !input.callbackAt) {
    return sendError(res, 400, 'callback_required', 'حدد موعد إعادة الاتصال مع نتيجة «لم يرد» أو «طلب الاتصال لاحقاً».');
  }
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    callQueueCache = null;
    const { data: prior, error: priorError } = await admin.from('call_attempts')
      .select('call_attempt_id,ticket_number,attempt_number,outcome,notes,callback_at,attempted_at,performed_by')
      .eq('request_id', input.requestId).maybeSingle();
    if (priorError) return sendError(res, 503, 'calls_unavailable', 'تعذر قراءة سجل الاتصالات.');
    if (prior) {
      if (prior.ticket_number !== ticketNumber || prior.performed_by !== auth.userId) return sendError(res, 409, 'request_id_reused', 'معرّف الطلب مستخدم لمحاولة أخرى.');
      return res.json({ status: 'succeeded', attempt: prior, sheetUpdate: null, message: 'هذه المحاولة محفوظة مسبقاً.' });
    }
    const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة مكرر؛ لم نسجل المحاولة.');
    const review = dataset.records.find((item) => item.ticketNumber === resolution.record.ticketNumber);
    const displayValues = dataset.followupDisplayValuesByTicket.get(ticketNumber);
    if (!review || !displayValues) return sendError(res, 409, 'write_baseline_unavailable', 'تعذر تحديد خلايا المتابعة؛ أعد المحاولة.');
    if (review.followupStatus === 'مغلق') return sendError(res, 409, 'followup_closed', 'التذكرة مغلقة في الشيت؛ لا يُسجل عليها اتصال جديد.');
    const { data: attempts, error: attemptsError } = await admin.from('call_attempts')
      .select('attempt_number,outcome').eq('ticket_number', ticketNumber).order('attempt_number').limit(5);
    if (attemptsError) return sendError(res, 503, 'calls_unavailable', 'تعذر قراءة سجل المحاولات.');
    const list = attempts || [];
    if (list.some((row) => row.outcome === 'answered')) return sendError(res, 409, 'already_answered', 'تم الرد على هذه التذكرة في محاولة سابقة.');
    const attemptNumber = list.length + 1;
    if (attemptNumber > MAX_CALL_ATTEMPTS) return sendError(res, 409, 'calls_exhausted', 'استنفدت التذكرة المحاولات الثلاث؛ أغلِق المتابعة أو راجعها مع مدير الجودة.');
    const now = new Date().toISOString();
    await ensureReviewReceipt(ticketNumber, now);
    const { data: inserted, error: insertError } = await admin.from('call_attempts').insert({
      ticket_number: ticketNumber,
      attempt_number: attemptNumber,
      outcome: input.outcome,
      notes: input.notes?.trim() || null,
      callback_at: input.callbackAt || null,
      attempted_at: now,
      performed_by: auth.userId,
      request_id: input.requestId,
    }).select('call_attempt_id,ticket_number,attempt_number,outcome,notes,callback_at,attempted_at,performed_by').maybeSingle();
    if (insertError || !inserted) {
      if (insertError?.code === '23505') return sendError(res, 409, 'calls_conflict', 'سجّل زميل محاولة في نفس اللحظة؛ أعد التحميل ثم سجّل من جديد.');
      return sendError(res, 503, 'call_insert_failed', 'تعذر حفظ المحاولة.');
    }
    await autoRecordWorkStart(ticketNumber, auth.userId, now);
    // Any outcome other than "no answer" means the merchant responded: leave the waiting state.
    if (input.outcome !== 'no_answer') {
      void admin.from('ticket_merchant_wait').delete().eq('ticket_number', ticketNumber).then(() => undefined, () => undefined);
    }
    const connectionStatus = connectionStatusFor(input.outcome, attemptNumber);
    await addAudit({
      actorUserId: auth.userId, eventType: 'call_logged', subjectType: 'review', ticketNumber,
      changedColumns: ['K', 'L', 'U'],
      oldValues: { L: displayValues.L ?? '' },
      newValues: { K: now, L: connectionStatus, U: auth.profile.fullName }, outcome: 'success',
    });
    const sheetUpdate = {
      changes: { contactedAt: now, connectionStatus, contactedBy: auth.profile.fullName },
      expectedValues: { contactedAt: displayValues.K ?? '', connectionStatus: displayValues.L ?? '', contactedBy: displayValues.U ?? '' },
    };
    const suggestClose = input.outcome === 'no_answer' && attemptNumber === 3;
    const attempt = { ...inserted, performed_by_name: auth.profile.fullName };
    void (async () => {
      try {
        const accounts = await activeAccounts();
        const { data: assignment } = await admin.from('review_assignments').select('assigned_to').eq('ticket_number', ticketNumber).maybeSingle();
        const managers = recipientsForRoles(accounts, ['quality_manager', 'system_admin']);
        const label = review.store ? `${review.store} · تذكرة ${ticketNumber}` : `تذكرة ${ticketNumber}`;
        const drafts: NotificationDraft[] = [];
        if (suggestClose) {
          drafts.push({
            type: 'call_exhausted', title: 'استنفدت التذكرة المحاولات الثلاث دون رد', severity: 'danger' as const,
            message: `${label}: 3 محاولات بدون رد. حدّث حالة الاتصال إلى «لم يرد - 3 محاولات» وأغلِق المتابعة.`,
            ticketNumber, recipients: managers, dedupeKey: `call_exhausted:${ticketNumber}`,
          });
        }
        if (attemptNumber > 1) {
          drafts.push({
            type: 'call_update', title: `محاولة الاتصال رقم ${attemptNumber}`, severity: 'info' as const,
            message: `${label}: سجّل ${auth.profile.fullName} المحاولة ${attemptNumber} من 3 (${connectionStatus}).`,
            ticketNumber, recipients: managers.filter((id) => id !== auth.userId),
            dedupeKey: `call_${attemptNumber}:${inserted.call_attempt_id}`,
          });
        }
        if (assignment?.assigned_to && assignment.assigned_to !== auth.userId) {
          drafts.push({
            type: 'call_update', title: `تحديث على تذكرة مسندة إليك`, severity: 'info' as const,
            message: `${label}: ${auth.profile.fullName} سجّل المحاولة ${attemptNumber} (${connectionStatus}).`,
            ticketNumber, recipients: [assignment.assigned_to as string], dedupeKey: `call_assignee:${inserted.call_attempt_id}`,
          });
        }
        if (drafts.length) await deliverNotifications(drafts);
      } catch { /* notifications are best effort; the attempt is already stored */ }
    })();
    return res.json({
      status: 'logged', attempt, sheetUpdate, suggestClose, attemptsUsed: attemptNumber,
      message: suggestClose
        ? 'سُجلت المحاولة الثالثة. حدّث حالة الاتصال إلى «لم يرد - 3 محاولات» وأغلِق المتابعة بعد استيفاء الشروط.'
        : `سُجلت المحاولة ${attemptNumber} من 3.`,
    });
  } catch {
    return sendError(res, 503, 'call_insert_failed', 'تعذر تسجيل المحاولة حالياً.');
  }
});

const CALL_OUTCOME_LABEL_AR: Record<string, string> = { answered: 'تم الرد', no_answer: 'لم يرد', invalid_number: 'رقم غير صحيح', callback_requested: 'طلب الاتصال لاحقاً' };

/** "Next step" guidance for a ticket: what the agent should do right now. */
function nextStepFor(item: { attemptsUsed: number; lastOutcome: string | null; callbackAt: string | null; answered: boolean; merchantWait?: { note: string | null } | null; review: { slaState: string; contactBefore: string | null; followupStatus: string | null } }, now = Date.now()): { step: string; detail: string; tone: 'urgent' | 'due' | 'normal' | 'done' } {
  if (item.review.followupStatus === 'مغلق') return { step: 'مغلقة', detail: 'لا إجراء مطلوب', tone: 'done' };
  if (item.merchantWait) return { step: 'بانتظار رد التاجر', detail: item.merchantWait.note || 'التاجر لم يرد بعد؛ تابعه إذا تأخر الرد', tone: 'normal' };
  if (item.callbackAt && Date.parse(item.callbackAt) <= now) return { step: 'موعد إعادة الاتصال حان', detail: `المطلوب من التاجر: ${new Date(item.callbackAt).toLocaleString('ar')}`, tone: 'urgent' };
  if (item.answered) return { step: 'متابعة بعد الرد', detail: 'وثّق الحل وتأكد من رضا التاجر ثم أغلق التذكرة', tone: 'normal' };
  if (item.lastOutcome === 'callback_requested') return { step: 'انتظار الموعد المتفق عليه', detail: item.callbackAt ? `الموعد: ${new Date(item.callbackAt).toLocaleString('ar')}` : 'لم يُسجل موعد؛ سجّل موعداً', tone: item.callbackAt ? 'normal' : 'due' };
  if (item.lastOutcome === 'invalid_number') return { step: 'تحديث رقم الاتصال', detail: 'الرقم غير صحيح؛ ابحث عن رقم بديل أو أغلق التذكرة', tone: 'due' };
  if (item.attemptsUsed >= 3) return { step: 'استنفاد المحاولات', detail: 'ثلاث محاولات دون رد؛ راجع الإغلاق مع مدير الجودة', tone: 'due' };
  if (item.attemptsUsed === 0) return { step: 'أول اتصال', detail: item.review.slaState === 'overdue' ? 'تذكرة متأخرة: ابدأ بها فوراً' : 'اتصل بالتاجر وسجّل النتيجة', tone: item.review.slaState === 'overdue' ? 'urgent' : 'due' };
  return { step: `إعادة اتصال (محاولة ${item.attemptsUsed + 1} من 3)`, detail: 'جرّب الاتصال في وقت مختلف', tone: item.review.slaState === 'overdue' ? 'urgent' : 'normal' };
}

/** Idle time since last movement; used to flag tickets with no activity. */
const IDLE_HOURS = 24;
function idleHoursFor(item: { lastAttemptAt: string | null; review: { firstSeenAt: string | null; contactBefore: string | null } }): number | null {
  const base = item.lastAttemptAt || item.review.firstSeenAt || item.review.contactBefore;
  if (!base) return null;
  const value = (Date.now() - Date.parse(base)) / 3_600_000;
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

const MERCHANT_WAIT_STATUS = 'بانتظار رد التاجر';
type StatusRecord = { ticketNumber: string; followupStatus: string | null; operationalStatus: string | null };

/** Tickets the staff explicitly moved to "waiting for the merchant"; closed ones never count. */
async function loadMerchantWaitSet(): Promise<Set<string>> {
  const set = new Set<string>();
  try {
    const { data } = await getAdminClient().from('ticket_merchant_wait').select('ticket_number').limit(20000);
    for (const row of data || []) set.add(String(row.ticket_number));
  } catch { /* unavailable: nobody is waiting */ }
  return set;
}

function applyMerchantWaitStatus<T extends StatusRecord>(records: T[], wait: Set<string>): T[] {
  for (const record of records) {
    record.operationalStatus = record.followupStatus !== 'مغلق' && wait.has(record.ticketNumber)
      ? MERCHANT_WAIT_STATUS
      : (record.followupStatus || 'جديد');
  }
  return records;
}

let callQueueCache: { items: Array<Record<string, any>>; at: number } | null = null;
const CALL_QUEUE_TTL_MS = 8_000;
/** Shared by the dashboard and the calls page; a few seconds of reuse keeps both fast without hiding fresh actions. */
async function buildCallQueueItems(): Promise<Array<Record<string, any>>> {
  if (callQueueCache && Date.now() - callQueueCache.at < CALL_QUEUE_TTL_MS) return callQueueCache.items;
  const items = await buildCallQueueItemsUncached();
  callQueueCache = { items, at: Date.now() };
  return items;
}

async function buildCallQueueItemsUncached(): Promise<Array<Record<string, any>>> {
    const dataset = await readReviewsFromAppsScript();
    const open = dataset.records.filter((review) => review.followupStatus !== 'مغلق');
    const tickets = open.map((review) => review.ticketNumber);
    if (!tickets.length) return [];
    const admin = getAdminClient();
    const chunks: string[][] = [];
    for (let index = 0; index < tickets.length; index += 80) chunks.push(tickets.slice(index, index + 80));
    const attempts: Array<{ call_attempt_id: string; ticket_number: string; attempt_number: number; outcome: string; notes: string | null; callback_at: string | null; attempted_at: string; performed_by: string }> = [];
    const assignments: Array<{ ticket_number: string; assigned_to: string; updated_at: string }> = [];
    const priorities = new Map<string, string>();
    const merchantWait = new Map<string, { note: string | null; setBy: string; since: string }>();
    let assignmentError: unknown = null;
    const chunkResults = await Promise.all(chunks.map(async (chunk) => {
      const [{ data: attemptRows, error: attemptsError }, { data: assignmentRows, error: assignError }] = await Promise.all([
        admin.from('call_attempts')
          .select('call_attempt_id,ticket_number,attempt_number,outcome,notes,callback_at,attempted_at,performed_by')
          .in('ticket_number', chunk).order('attempt_number').limit(1000),
        admin.from('review_assignments').select('ticket_number,assigned_to,updated_at').in('ticket_number', chunk).limit(1000),
      ]);
      const { data: priorityRows } = await admin.from('ticket_priorities').select('ticket_number,priority').in('ticket_number', chunk).limit(1000);
      const { data: waitRows } = await admin.from('ticket_merchant_wait').select('ticket_number,note,set_by,created_at').in('ticket_number', chunk).limit(1000);
      return { attemptRows: attemptRows || [], assignmentRows: assignmentRows || [], priorityRows: priorityRows || [], waitRows: waitRows || [], error: attemptsError || assignError };
    }));
    for (const result of chunkResults) {
      for (const row of result.priorityRows) priorities.set(String(row.ticket_number), String(row.priority));
      for (const row of result.waitRows) merchantWait.set(String(row.ticket_number), { note: row.note ?? null, setBy: row.set_by, since: row.created_at });
      if (result.error) { assignmentError = result.error; break; }
      attempts.push(...result.attemptRows);
      assignments.push(...result.assignmentRows);
    }
    if (assignmentError) throw new Error('calls_unavailable');
    const names = await userNames([
      ...[...merchantWait.values()].map((row) => row.setBy),
      ...attempts.map((row) => row.performed_by),
      ...assignments.map((row) => row.assigned_to),
    ]);
    const attemptsByTicket = new Map<string, typeof attempts>();
    for (const row of attempts) {
      const list = attemptsByTicket.get(row.ticket_number) || [];
      list.push(row);
      attemptsByTicket.set(row.ticket_number, list);
    }
    const assignmentByTicket = new Map(assignments.map((row) => [row.ticket_number, row]));
    const now = Date.now();
    const priority: Record<string, number> = { overdue: 0, due_soon: 1, on_track: 2, unknown: 3 };
    const items = open.map((review) => {
      const list = attemptsByTicket.get(review.ticketNumber) || [];
      const last = list[list.length - 1];
      const assignment = assignmentByTicket.get(review.ticketNumber);
      return {
        review,
        storePhone: dataset.storePhoneByTicket.get(review.ticketNumber) || null,
        attemptsUsed: list.length,
        lastOutcome: last?.outcome || null,
        lastAttemptAt: last?.attempted_at || null,
        lastPerformedBy: last ? names.get(last.performed_by) || 'موظف' : null,
        callbackAt: last?.callback_at || null,
        answered: list.some((row) => row.outcome === 'answered'),
        priority: priorities.get(review.ticketNumber) || null,
        merchantWait: (() => { const w = merchantWait.get(review.ticketNumber); return w ? { note: w.note, since: w.since, name: names.get(w.setBy) || 'حساب' } : null; })(),
        suggestedPriority: suggestPriority(review),
        assignment: assignment ? { userId: assignment.assigned_to, name: names.get(assignment.assigned_to) || 'حساب', updatedAt: assignment.updated_at } : null,
      };
    });
    const rank = (value: string | null) => (value === 'عاجل' ? 0 : value === 'عادي' ? 1 : value === 'منخفض' ? 3 : 2);
    items.sort((a, b) => (rank(a.priority || a.suggestedPriority) - rank(b.priority || b.suggestedPriority))
      || (priority[a.review.slaState] - priority[b.review.slaState])
      || Date.parse(a.review.contactBefore || '') - Date.parse(b.review.contactBefore || '')
      || a.attemptsUsed - b.attemptsUsed);
    for (const item of items) {
      item.review.operationalStatus = item.review.followupStatus !== 'مغلق' && item.merchantWait ? MERCHANT_WAIT_STATUS : (item.review.followupStatus || 'جديد');
    }
    return items.map((item) => ({ ...item, nextStep: nextStepFor(item as any), idleHours: idleHoursFor(item as any) }));

}

apiRouter.get('/calls/queue', requirePerm('page_calls'), async (req, res) => {
  try {
    const auth = authOf(req);
    const filter = typeof req.query.filter === 'string' ? req.query.filter : 'all';
    const now = Date.now();
    let items = await buildCallQueueItems();
    if (filter === 'mine') items = items.filter((item) => item.assignment?.userId === auth.userId);
    else if (filter === 'unassigned') items = items.filter((item) => !item.assignment);
    else if (filter === 'overdue') items = items.filter((item) => item.review.slaState === 'overdue');
    else if (filter === 'callback') items = items.filter((item) => item.callbackAt && Date.parse(item.callbackAt) <= now && !item.answered);
    else if (filter === 'merchant_wait') items = items.filter((item) => item.merchantWait);
    else items = items.filter((item) => !item.answered && !item.merchantWait);
    // Always send an explicit response: a bare `return array` never ends the request in Express 5.
    return res.json({ items: items.map((item) => ({ ...item, nextStep: nextStepFor(item as never), idleHours: idleHoursFor(item as never) })) });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});

/** Daily achievements (personal, read-only): every employee sees only their own work, computed from the existing logs. */
const ACH_DAY_MS = 86_400_000;
const ACH_OFFSET_MS = 2 * 3_600_000; // Libya time (UTC+2, no DST)
const ACH_DAYS = 35;
const achDayKey = (ms: number) => new Date(ms + ACH_OFFSET_MS).toISOString().slice(0, 10);
const ACH_LEVELS: Array<{ name: string; points: number; tone: string }> = [
  { name: 'بداية اليوم', points: 0, tone: 'muted' },
  { name: 'برونزية', points: 20, tone: 'bronze' },
  { name: 'فضية', points: 45, tone: 'silver' },
  { name: 'ذهبية', points: 80, tone: 'gold' },
  { name: 'ماسية', points: 130, tone: 'diamond' },
];
const ACH_OUTCOME_LABEL: Record<string, string> = {
  answered: 'تم الرد', no_answer: 'لم يرد', invalid_number: 'رقم غير صحيح', callback_requested: 'طلب الاتصال لاحقاً',
};

interface AchDay { date: string; calls: number; answered: number; closed: number; updates: number; notes: number; waiting: number; tickets: number; points: number; penalty?: number }
function emptyAchDay(date: string): AchDay {
  return { date, calls: 0, answered: 0, closed: 0, updates: 0, notes: 0, waiting: 0, tickets: 0, points: 0 };
}

const ACH_MANAGER_ROLES = new Set(['system_admin', 'company_manager', 'quality_manager']);

async function computeAchievements(userId: string): Promise<Record<string, unknown> | null> {
  try {
    const admin = getAdminClient();
    const dataset = await readReviewsFromAppsScript();
    const byTicket = new Map(dataset.allRecords.map((review) => [review.ticketNumber, review]));
    const kpis: KpiResult = await computeAgentKpis(admin, userId, { records: dataset.allRecords, days: ACH_DAYS });
    const todayKey = achDayKey(Date.now());
    const sinceMs = Date.parse(`${todayKey}T00:00:00Z`) + ACH_OFFSET_MS - (ACH_DAYS - 1) * ACH_DAY_MS;
    const since = new Date(sinceMs).toISOString();
    const [callsResult, writesResult, notesResult, waitResult] = await Promise.all([
      admin.from('call_attempts').select('ticket_number,outcome,attempted_at').eq('performed_by', userId).gte('attempted_at', since).limit(5000),
      admin.from('audit_events').select('ticket_number,new_values,created_at').eq('actor_user_id', userId).eq('event_type', 'write_succeeded').eq('outcome', 'success').gte('created_at', since).limit(5000),
      admin.from('ticket_notes').select('ticket_number,created_at').eq('created_by', userId).gte('created_at', since).limit(5000),
      admin.from('ticket_merchant_wait').select('ticket_number,created_at').eq('set_by', userId).gte('created_at', since).limit(5000),
    ]);
    if (callsResult.error || writesResult.error || notesResult.error || waitResult.error) {
      return null;
    }

    const days = new Map<string, AchDay>();
    for (let i = 0; i < ACH_DAYS; i += 1) {
      const key = achDayKey(Date.parse(`${todayKey}T00:00:00Z`) + ACH_OFFSET_MS - (ACH_DAYS - 1 - i) * ACH_DAY_MS);
      days.set(key, emptyAchDay(key));
    }
    const ticketsByDay = new Map<string, Set<string>>();
    const touch = (ms: number, ticket: string | null) => {
      const key = achDayKey(ms);
      const day = days.get(key);
      if (!day) return;
      if (ticket) {
        const set = ticketsByDay.get(key) || new Set<string>();
        set.add(ticket);
        ticketsByDay.set(key, set);
      }
      return day;
    };
    const recent: Array<{ kind: string; label: string; ticket: string | null; at: string }> = [];

    for (const row of callsResult.data || []) {
      const day = touch(Date.parse(row.attempted_at), row.ticket_number);
      if (!day) continue;
      day.calls += 1;
      if (row.outcome === 'answered') day.answered += 1;
      recent.push({ kind: 'call', label: `محاولة اتصال · ${ACH_OUTCOME_LABEL[row.outcome] || row.outcome}`, ticket: row.ticket_number, at: row.attempted_at });
    }
    for (const row of writesResult.data || []) {
      const day = touch(Date.parse(row.created_at), row.ticket_number);
      if (!day) continue;
      day.updates += 1;
      const written = row.new_values as Record<string, string | null> | null;
      const closed = written?.followupStatus === 'مغلق';
      if (closed) {
        day.closed += 1;
        // Closing quality decides the points: 20 when on time and properly closed, 10 otherwise.
        const review = row.ticket_number ? byTicket.get(row.ticket_number) : undefined;
        const onTime = closureOnTime(review, Date.parse(row.created_at)) !== false;
        const quality = closureQuality(review, written);
        day.points += onTime && quality ? 20 : 10;
      }
      recent.push({ kind: closed ? 'closed' : 'update', label: closed ? 'أغلقت التذكرة' : 'حدّثت بيانات المتابعة', ticket: row.ticket_number, at: row.created_at });
    }
    for (const row of notesResult.data || []) {
      const day = touch(Date.parse(row.created_at), row.ticket_number);
      if (!day) continue;
      day.notes += 1;
      recent.push({ kind: 'note', label: 'أضاف ملاحظة', ticket: row.ticket_number, at: row.created_at });
    }
    for (const row of waitResult.data || []) {
      const day = touch(Date.parse(row.created_at), row.ticket_number);
      if (!day) continue;
      day.waiting += 1;
      recent.push({ kind: 'wait', label: 'نقل التذكرة لانتظار رد التاجر', ticket: row.ticket_number, at: row.created_at });
    }

    const list = [...days.values()];
    for (const day of list) {
      day.tickets = ticketsByDay.get(day.date)?.size || 0;
      // Points: an answered call is worth more than a failed one; closures were scored above by quality.
      day.points += day.calls * 2 + day.answered * 5 + day.updates * 5 + day.notes * 2 + day.waiting * 2 + day.tickets;
    }

    // Today's penalties: tickets assigned to her that are overdue, and tickets parked >2 days without follow-up.
    const todayDate = days.get(todayKey) || emptyAchDay(todayKey);
    const openTicketNumbers = new Set(dataset.records.filter((review) => review.followupStatus !== 'مغلق').map((review) => review.ticketNumber));
    let overdueOwned = 0;
    if (openTicketNumbers.size) {
      const assigned = await admin.from('review_assignments').select('ticket_number').eq('assigned_to', userId).limit(5000);
      overdueOwned = (assigned.data || []).filter((row) => openTicketNumbers.has(row.ticket_number)
        && byTicket.get(row.ticket_number)?.slaState === 'overdue').length;
    }
    todayDate.penalty = overdueOwned * 3 + kpis.stuck.length * 2;
    todayDate.points = Math.max(0, todayDate.points - todayDate.penalty);

    const today = days.get(todayKey) || emptyAchDay(todayKey);
    const levelIndex = Math.max(0, ACH_LEVELS.reduce((idx, level, i) => (today.points >= level.points ? i : idx), 0));
    const level = ACH_LEVELS[levelIndex];
    const next = ACH_LEVELS[levelIndex + 1] || null;
    const progress = next ? Math.min(100, Math.round(((today.points - level.points) / (next.points - level.points)) * 100)) : 100;

    let streak = 0;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const day = list[i];
      const isToday = day.date === todayKey;
      if (day.points > 0) { streak += 1; continue; }
      if (isToday) continue; // the day just started: don't break the streak yet
      break;
    }
    const weekKeys = new Set(list.slice(-7).map((day) => day.date));
    const monthKeys = new Set(list.slice(-30).map((day) => day.date));
    const sum = (keys: Set<string>) => list.filter((day) => keys.has(day.date)).reduce((acc, day) => ({
      calls: acc.calls + day.calls, answered: acc.answered + day.answered, closed: acc.closed + day.closed,
      notes: acc.notes + day.notes, tickets: acc.tickets + day.tickets, points: acc.points + day.points,
    }), { calls: 0, answered: 0, closed: 0, notes: 0, tickets: 0, points: 0 });
    const totalDays = list.reduce((acc, day) => acc + day.points, 0);

    return {
      today,
      level: { ...level, progress, next },
      levels: ACH_LEVELS,
      streak,
      days: list,
      week: sum(weekKeys),
      month: sum(monthKeys),
      period: { days: ACH_DAYS, points: totalDays },
      recent: recent.filter((event) => Date.parse(event.at) >= Date.parse(since) && achDayKey(Date.parse(event.at)) === todayKey)
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 20),
      kpis: { ...kpis, penalties: { overdueOwned, stuck: kpis.stuck.length } },
    };
  } catch {
    return null;
  }
}

/** Active review agents whose work managers can review. */
/** Open tickets assigned to a deactivated/deleted account go back to the unassigned queue. */
async function releaseAssignmentsOf(userId: string) {
  callQueueCache = null;
  await getAdminClient().from('review_assignments').delete().eq('assigned_to', userId).then(() => undefined, () => undefined);
}

async function listReviewAgents(): Promise<Array<{ userId: string; fullName: string }>> {
  const { data } = await getAdminClient().from('app_users')
    .select('user_id,full_name').eq('role', 'review_agent').eq('is_active', true).is('deleted_at', null)
    .order('full_name').limit(500);
  return (data || []).map((row) => ({ userId: row.user_id, fullName: row.full_name || 'موظفة تقييمات' }));
}

async function isActiveReviewAgent(userId: string): Promise<boolean> {
  const { data } = await getAdminClient().from('app_users')
    .select('role,is_active,deleted_at').eq('user_id', userId).maybeSingle();
  return Boolean(data && data.role === 'review_agent' && data.is_active && !data.deleted_at);
}

function achievementsUnavailable(res: Parameters<typeof sendError>[0]) {
  return sendError(res, 503, 'achievements_unavailable', 'تعذر تحميل الإنجازات حالياً.');
}

/** Records who picked up a ticket and when (auto after the first call/write, or via the explicit button). */
async function recordWorkStart(ticketNumber: string, userId: string, at: string, source: 'manual' | 'auto'): Promise<{ startedBy: string; startedAt: string; name: string; mine: boolean } | null> {
  const admin = getAdminClient();
  await ensureReviewReceipt(ticketNumber, at);
  const { data: existing, error } = await admin.from('ticket_work_starts')
    .select('started_by,started_at').eq('ticket_number', ticketNumber).maybeSingle();
  if (error) return null;
  let row = existing;
  if (!row) {
    const { error: insertError } = await admin.from('ticket_work_starts').insert({ ticket_number: ticketNumber, started_by: userId, started_at: at, source });
    if (insertError) return null;
    const { data: created } = await admin.from('ticket_work_starts').select('started_by,started_at').eq('ticket_number', ticketNumber).maybeSingle();
    row = created;
  }
  if (!row) return null;
  const names = await userNames([row.started_by]);
  return { startedBy: row.started_by, startedAt: row.started_at, name: names.get(row.started_by) || 'موظف', mine: row.started_by === userId };
}

async function autoRecordWorkStart(ticketNumber: string, userId: string, at: string) {
  try { await recordWorkStart(ticketNumber, userId, at, 'auto'); } catch { /* never blocks the main action */ }
}

apiRouter.post('/reviews/:ticketNumber/start-work', requirePerm('page_reviews', 'page_calls'), async (req, res) => {
  const auth = authOf(req);
  if (auth.profile.role === 'viewer') return sendError(res, 403, 'forbidden', 'حساب المشاهد لا يبدأ العمل على التذاكر.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  try {
    const dataset = await readReviewsFromAppsScript();
    callQueueCache = null;
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة مكرر.');
    const review = dataset.records.find((item) => item.ticketNumber === resolution.record.ticketNumber);
    if (review?.followupStatus === 'مغلق') return sendError(res, 409, 'followup_closed', 'التذكرة مغلقة في الشيت.');
    const workStart = await recordWorkStart(ticketNumber, auth.userId, new Date().toISOString(), 'manual');
    if (!workStart) return sendError(res, 503, 'work_start_failed', 'تعذر حفظ بداية العمل على التذكرة.');
    await addAudit({ actorUserId: auth.userId, eventType: 'other', subjectType: 'review', ticketNumber, outcome: 'info', changedColumns: ['work_start'], newValues: { work_start: workStart.startedAt } });
    return res.json({ ok: true, workStart });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة.');
    return sendError(res, 503, 'work_start_failed', 'تعذر حفظ بداية العمل على التذكرة.');
  }
});

apiRouter.get('/kpi/settings', requirePerm('page_performance', 'page_achievements'), async (_req, res) => {
  try {
    const { data } = await getAdminClient().from('kpi_settings').select('targets,updated_at').eq('id', 1).maybeSingle();
    return res.json({ targets: normalizeTargets(data?.targets), defaults: DEFAULT_KPI_TARGETS, updatedAt: data?.updated_at || null });
  } catch {
    return sendError(res, 503, 'kpi_settings_unavailable', 'تعذر قراءة أهداف المؤشرات.');
  }
});

apiRouter.put('/kpi/settings', requirePerm('page_settings'), async (req, res) => {
  const auth = authOf(req);
  if (auth.profile.role !== 'system_admin') return sendError(res, 403, 'forbidden', 'أهداف المؤشرات يعدلها مدير النظام فقط.');
  const parsed = z.object({ targets: z.record(z.string(), z.number().finite().min(0).max(100)) }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_kpi_targets', 'أهداف غير صالحة.');
  try {
    const targets = normalizeTargets(parsed.data.targets);
    const { error } = await getAdminClient().from('kpi_settings')
      .upsert({ id: 1, targets, updated_by: auth.userId, updated_at: new Date().toISOString() }, { onConflict: 'id' });
    if (error) return sendError(res, 503, 'kpi_settings_unavailable', 'تعذر حفظ أهداف المؤشرات.');
    await addAudit({ actorUserId: auth.userId, eventType: 'other', subjectType: 'system', outcome: 'info', changedColumns: ['kpi_targets'], newValues: { ...targets } });
    return res.json({ ok: true, targets });
  } catch {
    return sendError(res, 503, 'kpi_settings_unavailable', 'تعذر حفظ أهداف المؤشرات.');
  }
});

apiRouter.get('/my-achievements', async (req, res) => {
  const auth = authOf(req);
  const data = await computeAchievements(auth.userId);
  return data ? res.json(data) : achievementsUnavailable(res);
});

/** Managers don't have their own achievements: they see the review agents' day instead. */
apiRouter.get('/achievements/agents', async (req, res) => {
  const auth = authOf(req);
  if (!ACH_MANAGER_ROLES.has(auth.profile.role)) return sendError(res, 403, 'forbidden', 'هذه الصفحة لمديري المنظومة فقط.');
  const agents = await listReviewAgents();
  const items = await Promise.all(agents.map(async (agent) => {
    const data = await computeAchievements(agent.userId) as any;
    return data ? {
      ...agent, today: data.today, level: data.level.name, streak: data.streak,
      weekPoints: (data.week as { points: number }).points, monthPoints: (data.month as { points: number }).points,
      kpiScore: (data.kpis as KpiResult).score.today, kpiWeek: (data.kpis as KpiResult).score.week,
    } : null;
  }));
  if (items.some((item) => item === null)) return achievementsUnavailable(res);
  const list = items.filter((item) => item !== null).sort((a: any, b: any) => b.today.points - a.today.points || a.fullName.localeCompare(b.fullName));
  return res.json({ items: list });
});

apiRouter.get('/achievements/user/:id', async (req, res) => {
  const auth = authOf(req);
  if (!ACH_MANAGER_ROLES.has(auth.profile.role)) return sendError(res, 403, 'forbidden', 'هذه الصفحة لمديري المنظومة فقط.');
  const target = String(req.params.id || '');
  if (!/^[0-9a-f-]{36}$/i.test(target)) return sendError(res, 400, 'invalid_user', 'الحساب غير صالح.');
  if (!(await isActiveReviewAgent(target))) return sendError(res, 404, 'agent_not_found', 'الموظفة غير موجودة أو غير مفعّلة.');
  const data = await computeAchievements(target);
  return data ? res.json(data) : achievementsUnavailable(res);
});

apiRouter.get('/my-day', requirePerm('page_calls'), async (req, res) => {
  try {
    const auth = authOf(req);
    const now = Date.now();
    const items = await buildCallQueueItems();
    const isMine = (item: any) => item.assignment?.userId === auth.userId;
    const dayEnd = new Date(); dayEnd.setHours(23, 59, 59, 999);
    const open = items.filter((item: any) => !item.answered && item.review.followupStatus !== 'مغلق');
    const mine = open.filter((item: any) => isMine(item) && !item.merchantWait);
    const callbacksDue = open.filter((item: any) => item.callbackAt && Date.parse(item.callbackAt) <= dayEnd.getTime());
    const stale = mine.filter((item: any) => (item.idleHours ?? 0) >= IDLE_HOURS && !item.merchantWait);
    const merchantWait = open.filter((item: any) => item.merchantWait && isMine(item));
    const summarize = (item: any) => ({
      ticketNumber: item.review.ticketNumber, store: item.review.store, priority: item.priority || item.suggestedPriority,
      slaState: item.review.slaState, attemptsUsed: item.attemptsUsed, callbackAt: item.callbackAt, idleHours: item.idleHours, merchantWait: item.merchantWait ? true : false,
      nextStep: item.nextStep, answered: item.answered, assignedToMe: isMine(item), assignedName: item.assignment?.name || null,
    });
    return res.json({
      generatedAt: new Date().toISOString(),
      mine: mine.slice(0, 30).map(summarize),
      callbacksDue: callbacksDue.slice(0, 30).map(summarize),
      stale: stale.slice(0, 30).map(summarize),
      merchantWait: merchantWait.slice(0, 30).map(summarize),
      counts: {
        mine: mine.length,
        callbacksDue: callbacksDue.length,
        stale: stale.length,
        overdue: open.filter((item: any) => item.review.slaState === 'overdue').length,
        unassigned: open.filter((item: any) => !item.assignment).length,
        merchantWait: merchantWait.length,
      },
    });
  } catch (error) {
    return sendSheetReadError(res, error);
  }
});

async function myCallStats(userId: string) {
  const admin = getAdminClient();
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data, error } = await admin.from('call_attempts')
    .select('outcome,attempted_at,ticket_number').eq('performed_by', userId).gte('attempted_at', since).order('attempted_at', { ascending: false }).limit(2000);
  if (error) throw new Error('stats_unavailable');
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const weekStart = Date.now() - 7 * 86_400_000;
  const rows = (data || []) as Array<{ outcome: string; attempted_at: string; ticket_number: string }>;
  const tally = (list: typeof rows) => ({
    total: list.length,
    answered: list.filter((row) => row.outcome === 'answered').length,
    noAnswer: list.filter((row) => row.outcome === 'no_answer').length,
    callbacks: list.filter((row) => row.outcome === 'callback_requested').length,
    tickets: new Set(list.map((row) => row.ticket_number)).size,
  });
  const daily = Array.from({ length: 14 }, (_, index) => {
    const day = new Date(Date.now() - (13 - index) * 86_400_000);
    const key = day.toISOString().slice(0, 10);
    return { day: key, count: rows.filter((row) => row.attempted_at.slice(0, 10) === key).length };
  });
  return {
    today: tally(rows.filter((row) => Date.parse(row.attempted_at) >= startOfDay.getTime())),
    week: tally(rows.filter((row) => Date.parse(row.attempted_at) >= weekStart)),
    daily,
  };
}

apiRouter.get('/my-stats', requirePerm('page_calls'), async (req, res) => {
  try {
    const stats = await myCallStats(authOf(req).userId);
    let closedWeek = 0;
    try {
      const auth = authOf(req);
      const dataset = await readReviewsFromAppsScript();
      const since = Date.now() - 7 * 86_400_000;
      closedWeek = dataset.records.filter((review) => review.followupStatus === 'مغلق'
        && review.contactedBy && review.contactedBy.trim() === auth.profile.fullName.trim()
        && review.contactBefore && Date.parse(review.contactBefore) >= since).length;
    } catch { closedWeek = 0; }
    return res.json({ ...stats, closedWeek });
  } catch {
    return sendError(res, 503, 'stats_unavailable', 'تعذر تحميل إنجازك.');
  }
});

apiRouter.post('/my-stats/send-weekly', requirePerm('page_calls'), async (req, res) => {
  try {
    const auth = authOf(req);
    const stats = await myCallStats(auth.userId);
    const accounts = await activeAccounts();
    const managers = recipientsForRoles(accounts, ['quality_manager', 'system_admin', 'company_manager']).filter((id) => id !== auth.userId);
    if (!managers.length) return sendError(res, 409, 'no_managers', 'لا يوجد مدير أو مدير جودة لاستقبال الملخص.');
    const text = `ملخص أسبوعي من ${auth.profile.fullName}: ${stats.week.total} محاولة اتصال على ${stats.week.tickets} تذكرة · تم الرد ${stats.week.answered} · لم يرد ${stats.week.noAnswer} · طلب إعادة الاتصال ${stats.week.callbacks}.`;
    const count = await deliverNotifications([{
      type: 'weekly_digest', title: 'ملخص إنجاز أسبوعي', message: text, severity: 'info',
      recipients: managers, createdBy: auth.userId, dedupeKey: `weekly:${auth.userId}:${new Date().toISOString().slice(0, 10)}`,
    }]);
    return res.json({ ok: true, sent: count, message: count ? `أُرسل ملخصك لـ${count} من الإدارة.` : 'أرسلت الملخص اليوم مسبقاً.' });
  } catch {
    return sendError(res, 503, 'stats_unavailable', 'تعذر إرسال الملخص.');
  }
});

apiRouter.get('/calls', requirePerm('page_calls'), async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const ticket = typeof req.query.ticket === 'string' ? req.query.ticket.trim() : '';
    const outcome = typeof req.query.outcome === 'string' ? req.query.outcome.trim() : '';
    const mine = req.query.mine === '1';
    let query = getAdminClient().from('call_attempts')
      .select('call_attempt_id,ticket_number,attempt_number,outcome,notes,callback_at,attempted_at,performed_by')
      .order('attempted_at', { ascending: false }).limit(limit);
    if (ticket) query = query.eq('ticket_number', ticket);
    if (outcome) query = query.eq('outcome', outcome);
    if (mine) query = query.eq('performed_by', authOf(req).userId);
    const { data, error } = await query;
    if (error) return sendError(res, 503, 'calls_unavailable', 'تعذر تحميل سجل الاتصالات.');
    const names = await userNames((data || []).map((row) => row.performed_by));
    return res.json({ items: (data || []).map((row) => ({ ...row, performed_by_name: names.get(row.performed_by) || 'مستخدم' })) });
  } catch {
    return sendError(res, 503, 'calls_unavailable', 'قاعدة الاتصالات غير متاحة.');
  }
});

apiRouter.post('/reviews/:ticketNumber/assign', requirePerm('act_assign'), async (req, res) => {
  const parsed = z.object({ userId: z.string().uuid().nullable() }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_assignment', 'بيانات الإسناد غير صالحة.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  const auth = authOf(req);
  const target = parsed.data.userId;
  if (target && !['system_admin', 'company_manager', 'quality_manager'].includes(auth.profile.role) && target !== auth.userId) {
    return sendError(res, 403, 'assignment_forbidden', 'يمكنك إسناد التذكرة لنفسك فقط. مدير الجودة أو مدير الشركة يمكنهم إسنادها لأي حساب.');
  }
  try {
    const admin = getAdminClient();
    callQueueCache = null;
    const dataset = await readReviewsFromAppsScript();
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة مكرر.');
    await ensureReviewReceipt(ticketNumber, new Date().toISOString());
    const { data: previous } = await admin.from('review_assignments').select('assigned_to').eq('ticket_number', ticketNumber).maybeSingle();
    if (!target) {
      await admin.from('review_assignments').delete().eq('ticket_number', ticketNumber);
    } else {
      const { data: account } = await admin.from('app_users').select('user_id,full_name,is_active,deleted_at').eq('user_id', target).maybeSingle();
      if (!account || !account.is_active || account.deleted_at) return sendError(res, 404, 'assignee_not_found', 'الحساب المستهدف غير موجود أو معطل.');
      const { error } = await admin.from('review_assignments').upsert({
        ticket_number: ticketNumber, assigned_to: target, assigned_by: auth.userId, updated_at: new Date().toISOString(),
      }, { onConflict: 'ticket_number' });
      if (error) return sendError(res, 503, 'assignment_failed', 'تعذر حفظ الإسناد.');
      if (target !== auth.userId) {
        const review = dataset.records.find((item) => item.ticketNumber === ticketNumber);
        void deliverNotifications([{
          type: 'assignment', title: 'تم إسناد تذكرة إليك', severity: 'info',
          message: `${auth.profile.fullName} أسند إليك تذكرة ${ticketNumber}${review?.store ? ` (${review.store})` : ''} للمتابعة.`,
          ticketNumber, recipients: [target], createdBy: auth.userId,
        }]).catch(() => undefined);
      }
    }
    await addAudit({
      actorUserId: auth.userId, eventType: 'assignment_changed', subjectType: 'user', subjectUserId: target || previous?.assigned_to || auth.userId,
      newValues: {}, outcome: 'info',
    });
    return res.json({ ok: true, assignedTo: target, message: target ? 'تم إسناد التذكرة.' : 'تم إلغاء الإسناد.' });
  } catch {
    return sendError(res, 503, 'assignment_failed', 'تعذر حفظ الإسناد.');
  }
});

/* ---------------------------------------------------------------- *
 * Team notes, priority, login alerts, sign-out, performance
 * ---------------------------------------------------------------- */
const PRIORITIES = ['عاجل', 'عادي', 'منخفض'] as const;
type Priority = (typeof PRIORITIES)[number];

/** Suggested priority from the Sheet facts; never overrides a manual choice. */
function suggestPriority(review: { stars: number | null; badReviews30Days: number | null }): Priority | null {
  if ((review.stars !== null && review.stars <= 2) || (review.badReviews30Days !== null && review.badReviews30Days >= 3)) return 'عاجل';
  if ((review.badReviews30Days ?? 0) >= 2) return 'عادي';
  return null;
}

apiRouter.get('/reviews/:ticketNumber/notes', requirePerm('page_review_detail'), async (req, res) => {
  try {
    const ticketNumber = String(req.params.ticketNumber || '').trim();
    if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
    const { data, error } = await getAdminClient().from('ticket_notes')
      .select('note_id,ticket_number,body,created_by,created_at')
      .eq('ticket_number', ticketNumber).order('created_at', { ascending: false }).limit(200);
    if (error) return sendError(res, 503, 'notes_unavailable', 'تعذر تحميل الملاحظات الداخلية.');
    const names = await userNames((data || []).map((row) => row.created_by));
    return res.json({ items: (data || []).map((row) => ({ ...row, author_name: names.get(row.created_by as string) || 'موظف' })) });
  } catch {
    return sendError(res, 503, 'notes_unavailable', 'تعذر تحميل الملاحظات الداخلية.');
  }
});

apiRouter.post('/reviews/:ticketNumber/notes', requirePerm('act_notes_add'), async (req, res) => {
  const parsed = z.object({ body: z.string().trim().min(1).max(2000) }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_note', 'اكتب ملاحظة بين 1 و2000 حرف.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    callQueueCache = null;
    const dataset = await readReviewsFromAppsScript();
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة مكرر.');
    await ensureReviewReceipt(ticketNumber, new Date().toISOString());
    const { data: note, error } = await admin.from('ticket_notes').insert({
      ticket_number: ticketNumber, body: parsed.data.body, created_by: auth.userId,
    }).select('note_id,ticket_number,body,created_by,created_at').maybeSingle();
    if (error || !note) return sendError(res, 503, 'note_insert_failed', 'تعذر حفظ الملاحظة.');
    void (async () => {
      try {
        const accounts = await activeAccounts();
        const { data: assignment } = await admin.from('review_assignments').select('assigned_to').eq('ticket_number', ticketNumber).maybeSingle();
        const recipients = [...new Set([
          ...(assignment?.assigned_to ? [assignment.assigned_to as string] : []),
          ...recipientsForRoles(accounts, ['quality_manager', 'system_admin']),
        ])].filter((id) => id !== auth.userId);
        if (recipients.length) {
          await deliverNotifications([{
            type: 'note_added', title: 'ملاحظة داخلية جديدة على تذكرة', severity: 'info',
            message: `${auth.profile.fullName} أضاف ملاحظة على تذكرة ${ticketNumber}: ${parsed.data.body.slice(0, 160)}`,
            ticketNumber, recipients, dedupeKey: `note:${note.note_id}`,
          }]);
        }
      } catch { /* best effort */ }
    })();
    await addAudit({ actorUserId: auth.userId, eventType: 'note_added', subjectType: 'review', ticketNumber, outcome: 'info' });
    return res.json({ note: { ...note, author_name: auth.profile.fullName } });
  } catch {
    return sendError(res, 503, 'note_insert_failed', 'تعذر حفظ الملاحظة.');
  }
});

apiRouter.delete('/notes/:id', requirePerm('act_notes_delete'), async (req, res) => {
  try {
    const auth = authOf(req);
    const admin = getAdminClient();
    const { data: note } = await admin.from('ticket_notes').select('note_id,created_by,ticket_number').eq('note_id', req.params.id).maybeSingle();
    if (!note) return sendError(res, 404, 'note_not_found', 'الملاحظة غير موجودة.');
    if (auth.profile.role !== 'system_admin' && note.created_by !== auth.userId) return sendError(res, 403, 'forbidden', 'يمكنك حذف ملاحظاتك فقط.');
    const { error } = await admin.from('ticket_notes').delete().eq('note_id', note.note_id);
    if (error) return sendError(res, 503, 'note_delete_failed', 'تعذر حذف الملاحظة.');
    await addAudit({ actorUserId: auth.userId, eventType: 'note_deleted', subjectType: 'review', ticketNumber: String((note as { ticket_number?: string }).ticket_number || ''), outcome: 'info' });
    return res.json({ ok: true });
  } catch {
    return sendError(res, 503, 'note_delete_failed', 'تعذر حذف الملاحظة.');
  }
});

apiRouter.post('/reviews/:ticketNumber/priority', requirePerm('act_priority'), async (req, res) => {
  const parsed = z.object({ priority: z.enum(PRIORITIES).nullable() }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_priority', 'الأولوية غير صالحة.');
  if (authOf(req).profile.role === 'viewer') return sendError(res, 403, 'forbidden', 'حساب المشاهد لا يعدّل الأولوية.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    callQueueCache = null;
    const dataset = await readReviewsFromAppsScript();
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة مكرر.');
    await ensureReviewReceipt(ticketNumber, new Date().toISOString());
    if (!parsed.data.priority) {
      await admin.from('ticket_priorities').delete().eq('ticket_number', ticketNumber);
    } else {
      const { error } = await admin.from('ticket_priorities').upsert({
        ticket_number: ticketNumber, priority: parsed.data.priority, set_by: auth.userId, updated_at: new Date().toISOString(),
      }, { onConflict: 'ticket_number' });
      if (error) return sendError(res, 503, 'priority_failed', 'تعذر حفظ الأولوية.');
      if (parsed.data.priority === 'عاجل') {
        const accounts = await activeAccounts();
        const recipients = recipientsForRoles(accounts, ['quality_manager', 'system_admin']).filter((id) => id !== auth.userId);
        void deliverNotifications([{
          type: 'priority_changed', title: 'تذكرة عاجلة', severity: 'danger',
          message: `${auth.profile.fullName} رفع أولوية تذكرة ${ticketNumber} إلى «عاجل».`,
          ticketNumber, recipients, dedupeKey: `priority_urgent:${ticketNumber}:${Date.now()}`,
        }]).catch(() => undefined);
      }
    }
    await addAudit({ actorUserId: auth.userId, eventType: 'priority_changed', subjectType: 'review', ticketNumber, outcome: 'info' });
    return res.json({ ok: true, priority: parsed.data.priority });
  } catch {
    return sendError(res, 503, 'priority_failed', 'تعذر حفظ الأولوية.');
  }
});

apiRouter.post('/reviews/:ticketNumber/merchant-wait', requirePerm('page_calls'), async (req, res) => {
  const parsed = z.object({ waiting: z.boolean(), note: z.string().trim().max(300).optional() }).strict().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_merchant_wait', 'بيانات الحالة غير صالحة.');
  const auth = authOf(req);
  if (auth.profile.role === 'viewer') return sendError(res, 403, 'forbidden', 'حساب المشاهد لا يحدد الحالة.');
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  try {
    const admin = getAdminClient();
    callQueueCache = null;
    const dataset = await readReviewsFromAppsScript();
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    if (!resolution.safe) return sendError(res, 404, 'review_not_found', 'التقييم غير موجود أو رقم التذكرة مكرر.');
    const targetReview = dataset.allRecords.find((row) => row.ticketNumber === ticketNumber);
    if (parsed.data.waiting && targetReview?.followupStatus === 'مغلق') {
      return sendError(res, 409, 'followup_closed', 'التذكرة مغلقة في الشيت؛ لا تُنقل إلى انتظار رد التاجر.');
    }
    await ensureReviewReceipt(ticketNumber, new Date().toISOString());
    if (parsed.data.waiting) {
      const { error } = await admin.from('ticket_merchant_wait').upsert({
        ticket_number: ticketNumber, note: parsed.data.note || null, set_by: auth.userId, updated_at: new Date().toISOString(),
      }, { onConflict: 'ticket_number' });
      if (error) return sendError(res, 503, 'merchant_wait_failed', 'تعذر حفظ حالة انتظار رد التاجر.');
    } else {
      const { error } = await admin.from('ticket_merchant_wait').delete().eq('ticket_number', ticketNumber);
      if (error) return sendError(res, 503, 'merchant_wait_failed', 'تعذر إلغاء حالة الانتظار.');
    }
    await addAudit({ actorUserId: auth.userId, eventType: 'other', subjectType: 'review', ticketNumber, outcome: 'info' });
    return res.json({ ok: true, waiting: parsed.data.waiting });
  } catch {
    return sendError(res, 503, 'merchant_wait_failed', 'تعذر حفظ حالة انتظار رد التاجر.');
  }
});

const loginAlertSchema = z.object({ deviceHint: z.string().max(200).optional() }).strict();

apiRouter.post('/auth/login-alert', requirePerm('page_dashboard'), async (req, res) => {
  if (!loginAlertSchema.safeParse(req.body ?? {}).success) return sendError(res, 400, 'invalid_login_alert', 'بيانات غير صالحة.');
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    const fingerprint = `${req.get('user-agent') || ''}|${req.get('x-forwarded-for') || req.ip || ''}`;
    const hash = createHash('sha256').update(fingerprint).digest('hex').slice(0, 32);
    const { data: known } = await admin.from('login_events').select('device_hash')
      .eq('user_id', auth.userId).eq('device_hash', hash).maybeSingle();
    if (known) return res.json({ ok: true, newDevice: false });
    await admin.from('login_events').insert({ user_id: auth.userId, device_hash: hash }).then(() => undefined, () => undefined);
    const accounts = await activeAccounts();
    const admins = recipientsForRoles(accounts, ['system_admin']).filter((id) => id !== auth.userId);
    const drafts: NotificationDraft[] = [];
    if (admins.length) {
      drafts.push({
        type: 'login_alert', title: 'دخول جديد لحساب', severity: 'warning',
        message: `${auth.profile.fullName} سجّل الدخول من جهاز جديد (${(req.get('user-agent') || '').slice(0, 80)}).`,
        recipients: admins, dedupeKey: `login:${auth.userId}:${hash}`,
      });
    }
    if (auth.profile.role !== 'system_admin') {
      drafts.push({
        type: 'login_alert', title: 'دخول من جهاز جديد على حسابك', severity: 'info',
        message: 'إذا لم تكن أنت، غيّر كلمة المرور فوراً واستخدم «تسجيل الخروج من كل الأجهزة».',
        recipients: [auth.userId], dedupeKey: `login_self:${auth.userId}:${hash}`,
      });
    }
    if (drafts.length) await deliverNotifications(drafts).catch(() => undefined);
    return res.json({ ok: true, newDevice: true });
  } catch {
    return res.json({ ok: true, newDevice: false });
  }
});

apiRouter.post('/auth/signout-all', requirePerm('page_dashboard'), async (req, res) => {
  const parsed = z.object({ userId: z.string().uuid().optional() }).strict().safeParse(req.body ?? {});
  if (!parsed.success) return sendError(res, 400, 'invalid_request', 'بيانات غير صالحة.');
  const auth = authOf(req);
  const target = parsed.data.userId || auth.userId;
  if (target !== auth.userId && auth.profile.role !== 'system_admin') return sendError(res, 403, 'forbidden', 'مدير النظام فقط يمكنه تسجيل الخروج لحسابات أخرى.');
  try {
    if (target === auth.userId) {
      const { error } = await getAuthClient().auth.admin.signOut(auth.accessToken, 'global');
      if (error) return sendError(res, 503, 'signout_failed', 'تعذر إنهاء الجلسات حالياً.');
    } else {
      const response = await fetch(`${SUPABASE_URL}/auth/v1/admin/users/${encodeURIComponent(target)}/logout?scope=global`, {
        method: 'POST',
        headers: { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!response.ok) return sendError(res, 503, 'signout_failed', 'الخادم لا يدعم إنهاء جلسات حساب آخر؛ اطلب من صاحب الحساب استخدام الزر في الإعدادات.');
    }
    if (target === auth.userId) invalidateAllAuth(); else invalidateAuthUser(target);
    await addAudit({ actorUserId: auth.userId, eventType: 'other', subjectType: 'user', subjectUserId: target, outcome: 'info' });
    return res.json({ ok: true, message: 'تم إنهاء جميع الجلسات. ستحتاج لتسجيل الدخول من جديد.' });
  } catch {
    return sendError(res, 503, 'signout_failed', 'تعذر إنهاء الجلسات حالياً.');
  }
});

apiRouter.get('/performance', requirePerm('page_performance'), async (req, res) => {
  try {
    const auth = authOf(req);
    const dataset = await readReviewsFromAppsScript();
    const attempts = (await readAllRows('call_attempts', 'ticket_number,attempt_number,outcome,attempted_at,performed_by')).map((row) => ({
      ticket_number: String(row.ticket_number),
      attempt_number: Number(row.attempt_number),
      outcome: String(row.outcome),
      attempted_at: String(row.attempted_at),
      performed_by: String(row.performed_by),
    }));
    const assignments = (await readAllRows('review_assignments', 'ticket_number,assigned_to')).map((row) => ({
      ticket_number: String(row.ticket_number), assigned_to: String(row.assigned_to),
    }));
    const { data: users } = await getAdminClient().from('app_users').select('user_id,full_name,role,is_active').is('deleted_at', null).eq('is_active', true).limit(500);
    const closedAtByTicket = new Map(dataset.records.map((review) => [review.ticketNumber, review.closedAt]));
    const openTickets = new Set(dataset.records.filter((review) => review.followupStatus !== 'مغلق').map((review) => review.ticketNumber));
    const overdueTickets = new Set(dataset.records.filter((review) => review.followupStatus !== 'مغلّق' && review.slaState === 'overdue').map((review) => review.ticketNumber));

    const byUser = new Map<string, { attempts: number; answered: number; ticketsTouched: Set<string>; firstResponseMs: number[]; }>();
    for (const attempt of attempts) {
      const entry = byUser.get(attempt.performed_by) || { attempts: 0, answered: 0, ticketsTouched: new Set<string>(), firstResponseMs: [] };
      entry.attempts += 1;
      if (attempt.outcome === 'answered') entry.answered += 1;
      entry.ticketsTouched.add(attempt.ticket_number);
      if (attempt.attempt_number === 1) {
        const closed = closedAtByTicket.get(attempt.ticket_number);
        const closedMs = closed ? Date.parse(closed) : Number.NaN;
        const attemptMs = Date.parse(attempt.attempted_at);
        if (Number.isFinite(closedMs) && Number.isFinite(attemptMs) && attemptMs >= closedMs) entry.firstResponseMs.push(attemptMs - closedMs);
      }
      byUser.set(attempt.performed_by, entry);
    }
    const assignCount = new Map<string, { open: number; overdue: number; total: number }>();
    for (const row of assignments) {
      const entry = assignCount.get(row.assigned_to) || { open: 0, overdue: 0, total: 0 };
      entry.total += 1;
      if (openTickets.has(row.ticket_number)) entry.open += 1;
      if (overdueTickets.has(row.ticket_number)) entry.overdue += 1;
      assignCount.set(row.assigned_to, entry);
    }
    const avg = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) / 360000) / 10 : null);
    let rows = (users || []).map((user) => {
      const entry = byUser.get(user.user_id);
      const assigned = assignCount.get(user.user_id);
      return {
        userId: user.user_id, fullName: user.full_name, role: user.role, isActive: user.is_active,
        attempts: entry?.attempts || 0,
        answered: entry?.answered || 0,
        answeredRate: entry?.attempts ? Math.round(((entry.answered || 0) / entry.attempts) * 100) : null,
        ticketsTouched: entry?.ticketsTouched.size || 0,
        avgFirstResponseHours: avg(entry?.firstResponseMs || []),
        assignedOpen: assigned?.open || 0,
        assignedOverdue: assigned?.overdue || 0,
        assignedTotal: assigned?.total || 0,
      };
    }).filter((row) => row.attempts > 0 || row.assignedTotal > 0 || row.role !== 'viewer');
    if (auth.profile.role === 'review_agent') rows = rows.filter((row) => row.userId === auth.userId);
    rows.sort((a, b) => b.attempts - a.attempts);
    const totalAttempts = rows.reduce((sum, row) => sum + row.attempts, 0);
    const totalAnswered = rows.reduce((sum, row) => sum + row.answered, 0);
    return res.json({
      items: rows,
      summary: {
        totalAttempts,
        totalAnswered,
        answeredRate: totalAttempts ? Math.round((totalAnswered / totalAttempts) * 100) : null,
        activeAgents: rows.filter((row) => row.attempts > 0).length,
        openTickets: openTickets.size,
        overdueTickets: overdueTickets.size,
      },
    });
  } catch {
    return sendError(res, 503, 'performance_unavailable', 'تعذر تحميل أداء الفريق حالياً.');
  }
});

/* ---------------------------------------------------------------- *
 * Activity feed, notification prefs, quality report, archive, telegram
 * ---------------------------------------------------------------- */
apiRouter.get('/reviews/:ticketNumber/activity', requirePerm('widget_activity_log'), async (req, res) => {
  try {
    const ticketNumber = String(req.params.ticketNumber || '').trim();
    if (!ticketNumber || ticketNumber.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
    const admin = getAdminClient();
    const { data, error } = await admin.from('audit_events')
      .select('audit_event_id,event_type,actor_user_id,changed_columns,outcome,created_at')
      .eq('ticket_number', ticketNumber).order('created_at', { ascending: false }).limit(50);
    if (error) return sendError(res, 503, 'activity_unavailable', 'تعذر تحميل سجل النشاط.');
    const actorIds = (data || []).map((row) => row.actor_user_id).filter(Boolean) as string[];
    const names = actorIds.length ? new Map(((await admin.from('app_users').select('user_id,full_name').in('user_id', [...new Set(actorIds)]).limit(500)).data || []).map((row) => [row.user_id as string, row.full_name as string])) : new Map();
    return res.json({ items: (data || []).map((row) => ({
      id: row.audit_event_id, type: row.event_type, actorName: names.get(row.actor_user_id as string) || 'النظام',
      columns: row.changed_columns || [], outcome: row.outcome, at: row.created_at,
    })) });
  } catch {
    return sendError(res, 503, 'activity_unavailable', 'تعذر تحميل سجل النشاط.');
  }
});

apiRouter.get('/me/notification-prefs', requirePerm('page_preferences'), async (req, res) => {
  try {
    const auth = authOf(req);
    const { data } = await getAdminClient().from('user_notification_prefs').select('muted_types,telegram_enabled').eq('user_id', auth.userId).maybeSingle();
    return res.json({
      mutedTypes: (data?.muted_types as string[] | undefined) || [],
      telegramEnabled: data?.telegram_enabled ?? true,
      telegramLinked: Boolean(auth.profile.telegramChatId),
      telegramConfigured: Boolean((envValue('TELEGRAM_BOT_TOKEN') || '').trim()),
    });
  } catch {
    return sendError(res, 503, 'prefs_unavailable', 'تعذر تحميل تفضيلات الإشعارات.');
  }
});

const prefsSchema = z.object({ mutedTypes: z.array(z.string().min(1).max(60)).max(40), telegramEnabled: z.boolean() }).strict();
apiRouter.put('/me/notification-prefs', requirePerm('page_preferences'), async (req, res) => {
  const parsed = prefsSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_prefs', 'التفضيلات غير صالحة.');
  try {
    const auth = authOf(req);
    const { error } = await getAdminClient().from('user_notification_prefs').upsert({
      user_id: auth.userId, muted_types: [...new Set(parsed.data.mutedTypes)], telegram_enabled: parsed.data.telegramEnabled, updated_at: new Date().toISOString(),
    }, { onConflict: 'user_id' });
    if (error) return sendError(res, 503, 'prefs_failed', 'تعذر حفظ التفضيلات.');
    return res.json({ ok: true, message: 'تم حفظ تفضيلات الإشعارات.' });
  } catch {
    return sendError(res, 503, 'prefs_failed', 'تعذر حفظ التفضيلات.');
  }
});

apiRouter.get('/quality', requirePerm('act_view_quality'), async (_req, res) => {
  try {
    const dataset = await readReviewsFromAppsScript();
    const attempts = await readAllRows('call_attempts', 'ticket_number,attempt_number,attempted_at,outcome');
    const firstAttempt = new Map<string, { at: number; answered: boolean }>();
    for (const row of attempts) {
      if (Number(row.attempt_number) !== 1) continue;
      const at = Date.parse(String(row.attempted_at));
      if (Number.isFinite(at)) firstAttempt.set(String(row.ticket_number), { at, answered: row.outcome === 'answered' });
    }
    const stores = new Map<string, { store: string; total: number; open: number; overdue: number; contacted: number; responseMs: number[]; reasons: Map<string, number>; parties: Map<string, number> }>();
    for (const review of dataset.records) {
      const key = review.store || 'غير محدد';
      const entry = stores.get(key) || { store: key, total: 0, open: 0, overdue: 0, contacted: 0, responseMs: [] as number[], reasons: new Map<string, number>(), parties: new Map<string, number>() };
      entry.total += 1;
      if (review.followupStatus !== 'مغلق') { entry.open += 1; if (review.slaState === 'overdue') entry.overdue += 1; }
      const first = firstAttempt.get(review.ticketNumber);
      if (first) { entry.contacted += 1; const closed = review.closedAt ? Date.parse(review.closedAt) : Number.NaN; if (Number.isFinite(closed) && first.at >= closed) entry.responseMs.push(first.at - closed); }
      if (review.dissatisfactionReason) entry.reasons.set(review.dissatisfactionReason, (entry.reasons.get(review.dissatisfactionReason) || 0) + 1);
      if (review.responsibleParty) entry.parties.set(review.responsibleParty, (entry.parties.get(review.responsibleParty) || 0) + 1);
      stores.set(key, entry);
    }
    const top = (map: Map<string, number>) => [...map.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const rows = [...stores.values()].map((entry) => ({
      store: entry.store, total: entry.total, open: entry.open, overdue: entry.overdue,
      contactRate: entry.total ? Math.round((entry.contacted / entry.total) * 100) : null,
      avgFirstResponseHours: entry.responseMs.length ? Math.round((entry.responseMs.reduce((a, b) => a + b, 0) / entry.responseMs.length) / 360000) / 10 : null,
      topReason: top(entry.reasons), topParty: top(entry.parties),
    })).sort((a, b) => b.overdue - a.overdue || b.total - a.total);
    const totalOverdue = rows.reduce((sum, row) => sum + row.overdue, 0);
    return res.json({
      items: rows.slice(0, 60),
      summary: {
        stores: rows.length,
        overdue: totalOverdue,
        avgFirstResponseHours: (() => {
          const all = rows.map((row) => row.avgFirstResponseHours).filter((value): value is number => value !== null);
          return all.length ? Math.round((all.reduce((a, b) => a + b, 0) / all.length) * 10) / 10 : null;
        })(),
      },
    });
  } catch {
    return sendError(res, 503, 'quality_unavailable', 'تعذر تحميل تقرير الجودة.');
  }
});

apiRouter.post('/me/test-telegram', requirePerm('page_preferences'), async (req, res) => {
  const auth = authOf(req);
  if (!(envValue('TELEGRAM_BOT_TOKEN') || '').trim()) return sendError(res, 400, 'telegram_not_configured', 'تيليجرام غير مهيأ على الخادم بعد. أضف رمز البوت أولاً.');
  if (!auth.profile.telegramChatId) return sendError(res, 400, 'telegram_not_linked', 'لم يرتبط حسابك بتيليجرام بعد. اطلب من مدير النظام إضافة معرّف الدردشة.');
  const { sendTelegram } = await import('./telegram');
  const ok = await sendTelegram(auth.profile.telegramChatId, 'اختبار من منظومة النورس: وصلتك الإشعارات بنجاح.');
  if (!ok) return sendError(res, 502, 'telegram_send_failed', 'تعذر إرسال الرسالة. تحقق من رمز البوت ومعرّف الدردشة.');
  return res.json({ ok: true, message: 'تم إرسال رسالة الاختبار إلى تيليجرام.' });
});

let sweepRunning = false;
let sweepRetryPending = 0;

async function readAllRows(table: string, columns: string, pageSize = 1000): Promise<Array<Record<string, unknown>>> {
  const rows: Array<Record<string, unknown>> = [];
  const admin = getAdminClient();
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await admin.from(table).select(columns).range(from, from + pageSize - 1);
    if (error) throw new Error(`${table} read failed`);
    rows.push(...((data || []) as unknown as Array<Record<string, unknown>>));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

apiRouter.get('/backups', requirePerm('page_backups'), async (req, res) => {
  try {
    const admin = getAdminClient();
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const recent = (await readAllRows('sheet_snapshots', 'ticket_number,captured_at')).filter((row) => String(row.captured_at) >= since);
    const byTicket = new Map<string, { changes: number; last: string }>();
    for (const row of recent) {
      const ticket = String(row.ticket_number);
      const entry = byTicket.get(ticket) || { changes: 0, last: '' };
      entry.changes += 1;
      if (String(row.captured_at) > entry.last) entry.last = String(row.captured_at);
      byTicket.set(ticket, entry);
    }
    const dataset = await readReviewsFromAppsScript().catch(() => null);
    const storeByTicket = new Map((dataset?.records || []).map((review) => [review.ticketNumber, review.store]));
    const items = [...byTicket.entries()]
      .map(([ticket, entry]) => ({ ticketNumber: ticket, store: storeByTicket.get(ticket) || '', changes: entry.changes, lastAt: entry.last }))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, 200);
    return res.json({ items });
  } catch {
    return sendError(res, 503, 'backups_unavailable', 'تعذر تحميل سجل النسخ الاحتياطي.');
  }
});

apiRouter.get('/backups/:ticketNumber', requirePerm('page_backups'), async (req, res) => {
  const ticket = String(req.params.ticketNumber || '').trim();
  if (!ticket || ticket.length > 128) return sendError(res, 400, 'invalid_ticket_number', 'رقم التذكرة غير صالح.');
  try {
    const { data, error } = await getAdminClient().from('sheet_snapshots')
      .select('snapshot_id,ticket_number,values,captured_at').eq('ticket_number', ticket).order('captured_at', { ascending: false }).limit(50);
    if (error) return sendError(res, 503, 'backups_unavailable', 'تعذر تحميل النسخ.');
    return res.json({ items: (data || []).map((row) => ({ snapshotId: row.snapshot_id, ticketNumber: row.ticket_number, values: row.values, capturedAt: row.captured_at })) });
  } catch {
    return sendError(res, 503, 'backups_unavailable', 'تعذر تحميل النسخ.');
  }
});

apiRouter.post('/backups/:ticketNumber/restore', requirePerm('act_update_review'), async (req, res) => {
  const ticketNumber = String(req.params.ticketNumber || '').trim();
  const parsed = z.object({ snapshotId: z.number().int().positive() }).safeParse(req.body);
  if (!ticketNumber || !parsed.success) return sendError(res, 400, 'invalid_restore', 'اختر نسخة صالحة للاسترجاع.');
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    const { data: snapshot, error: snapshotError } = await admin.from('sheet_snapshots')
      .select('snapshot_id,ticket_number,values,captured_at').eq('snapshot_id', parsed.data.snapshotId).eq('ticket_number', ticketNumber).maybeSingle();
    if (snapshotError) return sendError(res, 503, 'backups_unavailable', 'تعذر قراءة النسخة.');
    if (!snapshot) return sendError(res, 404, 'snapshot_not_found', 'النسخة غير موجودة.');
    if (!(await sheetsWriteIsEnabled())) return sendError(res, 503, 'sheets_write_disabled', 'الكتابة متوقفة حالياً.');
    const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
    if (dataset.appsScriptWriteEnabled !== true) return sendError(res, 503, 'apps_script_write_disabled', 'بوابة Apps Script مغلقة.');
    const resolution = resolveUniqueTicket(dataset.allRecords, ticketNumber);
    const review = resolution.safe ? dataset.records.find((item) => item.ticketNumber === resolution.record.ticketNumber) : undefined;
    const currentDisplay = dataset.followupDisplayValuesByTicket.get(ticketNumber);
    if (!review || !currentDisplay) return sendError(res, 409, 'write_baseline_unavailable', 'تعذر تحديد الصف الحالي بأمان.');
    const target = normalizeFollowupValues(snapshot.values as Record<string, string>);
    const currentValues = normalizeFollowupValues(currentDisplay);
    const diff = changedColumns(currentValues, target);
    if (!diff.length) return res.json({ status: 'noop', message: 'التذكرة مطابقة لهذه النسخة؛ ما فيش شي للاسترجاع.' });
    const formulaColumns = dataset.formulaColumnsByTicket.get(ticketNumber) || [];
    if (diff.some((column) => formulaColumns.includes(column))) {
      return sendError(res, 409, 'formula_cell_protected', 'إحدى الخلايا المراد استرجاعها تحتوي صيغة؛ أوقفنا الاسترجاع.');
    }
    const access = await writableColumnsForUser(auth.userId, auth.profile.role, formulaColumns);
    if (!access.available || diff.some((column) => !access.columns.includes(column))) {
      return sendError(res, 403, 'column_permission_required', 'حسابك لا يملك صلاحية كتابة كل الأعمدة المطلوبة.');
    }
    const bridgeResult = await writeAppsScriptCells({
      endpointUrl: GOOGLE_APPS_SCRIPT_URL,
      secret: GOOGLE_SHEETS_BRIDGE_HMAC_SECRET,
    }, {
      requestId: crypto.randomUUID(), ticketNumber,
      expectedDisplayValues: Object.fromEntries(diff.map((column) => [column, currentValues[column]])),
      desiredValues: Object.fromEntries(diff.map((column) => [column, target[column] || null])),
    });
    if (!bridgeResult.ok) return sendError(res, 409, 'restore_failed', 'رفض الجسر الاسترجاع؛ لم يتغير أي شي.');
    const verified = await readReviewsFromAppsScript({ forceRefresh: true });
    const verifiedValues = normalizeFollowupValues(verified.followupDisplayValuesByTicket.get(ticketNumber));
    if (diff.some((column) => verifiedValues[column] !== target[column])) {
      return sendError(res, 409, 'restore_verify_mismatch', 'لم تتطابق القيم بعد الاسترجاع؛ راجع التذكرة.');
    }
    callQueueCache = null;
    await addAudit({
      actorUserId: auth.userId, eventType: 'backup_restored', subjectType: 'review', ticketNumber,
      changedColumns: diff, oldValues: Object.fromEntries(diff.map((column) => [column, currentValues[column]])),
      newValues: Object.fromEntries(diff.map((column) => [column, target[column]])), outcome: 'success',
    });
    await runSheetBackupSweep(verified).catch(() => undefined);
    return res.json({ status: 'succeeded', message: `تم استرجاع ${diff.length} حقل وتم التحقق منها في الشيت.` });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة.');
    if (error instanceof SheetsBridgeError) return sendError(res, 503, error.code, 'تعذر الاتصال بجسر Sheets.');
    if (error instanceof ReviewSheetError) return sendSheetReadError(res, error);
    return sendError(res, 503, 'restore_unavailable', 'تعذر إكمال الاسترجاع.');
  }
});

/** Deletes read notifications older than 90 days (keeps the table small and queries fast). Runs at most once per day. */
let archiveRunning = false;
export async function runNotificationArchive(): Promise<number> {
  if (archiveRunning) return 0;
  archiveRunning = true;
  try {
    const admin = getAdminClient();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli' }).format(new Date());
    const { data: state } = await admin.from('sync_state').select('last_success_at').eq('state_key', 'notification_archive').maybeSingle().then((r) => r, () => ({ data: null }));
    const lastDay = state?.last_success_at ? new Date(state.last_success_at as string).toISOString().slice(0, 10) : null;
    if (lastDay === today) return 0;
    const cutoff = new Date(Date.now() - 90 * 24 * 3_600_000).toISOString();
    let deleted = 0;
    for (let pass = 0; pass < 20; pass += 1) {
      const { data, error } = await admin.from('notifications').select('notification_id')
        .not('read_at', 'is', null).lt('created_at', cutoff).limit(500);
      if (error || !data?.length) break;
      const ids = data.map((row) => row.notification_id as string);
      const { error: deleteError } = await admin.from('notifications').delete().in('notification_id', ids);
      if (deleteError) break;
      deleted += ids.length;
      if (ids.length < 500) break;
    }
    await admin.from('sync_state').upsert({ state_key: 'notification_archive', last_success_at: new Date().toISOString(), last_attempt_at: new Date().toISOString(), status: 'success' }, { onConflict: 'state_key' }).then(() => undefined, () => undefined);
    if (deleted) void addAudit({ eventType: 'notifications_archived', subjectType: 'system', outcome: 'info' }).catch(() => undefined);
    return deleted;
  } catch {
    return 0;
  } finally {
    archiveRunning = false;
  }
}

export async function runNotificationSweep(): Promise<void> {
  if (sweepRunning) return;
  sweepRunning = true;
  const admin = getAdminClient();
  let seen = 0;
  let missingCount = 0;
  let created = 0;
  let errorCode: string | null = null;
  try {
    const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
    const records = dataset.records;
    seen = records.length;
    sweepRetryPending = 0;
    // Backups + manual-edit detection run on the same fresh snapshot.
    await runSheetBackupSweep(dataset).catch((error) => console.error('[backups] sweep failed', error instanceof Error ? error.message.slice(0, 60) : 'unknown'));
    if (!records.length) return;
    const { data: previousRun } = await admin.from('sync_state').select('state_key').eq('state_key', 'notification_sweep').maybeSingle();
    const firstRun = !previousRun;
    const known = new Set((await readAllRows('review_receipts', 'ticket_number')).map((row) => String(row.ticket_number)));
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const missing = records.filter((review) => !known.has(review.ticketNumber));
    missingCount = missing.length;
    const seedReceipts = async () => {
      for (let index = 0; index < missing.length; index += 100) {
        const { error } = await admin.from('review_receipts').upsert(missing.slice(index, index + 100).map((review) => ({
          ticket_number: review.ticketNumber, first_seen_at: nowIso, last_seen_at: nowIso,
        })), { onConflict: 'ticket_number', ignoreDuplicates: true });
        if (error) throw new Error(`receipt upsert failed ${error.code || ''}`);
      }
    };
    await seedReceipts().catch((error) => { errorCode = 'RECEIPT_UPSERT'; throw error; });
    if (firstRun) return; // first run: seed receipts silently, never announce existing history
    const recentCutoff = now - 72 * 3_600_000;
    const alertCutoff = now - 7 * 24 * 3_600_000;
    const closedTime = (value: string | null) => (value ? Date.parse(value) : Number.NaN);

    const accounts = await activeAccounts().catch((error) => { errorCode = 'ACCOUNTS_READ'; throw error; });
    const staff = recipientsForRoles(accounts, ['review_agent', 'quality_manager', 'system_admin']);
    const managers = recipientsForRoles(accounts, ['quality_manager', 'system_admin']);
    if (missing.length) {
      const announced = missing.filter((review) => {
        const closed = closedTime(review.closedAt);
        return Number.isFinite(closed) ? closed >= recentCutoff : true;
      });
      created += await deliverNotifications(announced.map((review) => ({
        type: 'new_review', title: 'تقييم سلبي جديد وصل من الشيت', severity: 'warning' as const,
        message: `${review.store || 'متجر'} · تذكرة ${review.ticketNumber}${review.stars ? ` · ${review.stars} نجوم` : ''}. المطلوب: الاتصال بالتاجر قبل ${review.contactBefore ? new Date(review.contactBefore).toLocaleString('ar-LY') : 'الموعد المحدد'}.`,
        ticketNumber: review.ticketNumber, recipients: staff, dedupeKey: `new_review:${review.ticketNumber}`,
      }))).catch((error) => { errorCode = 'NEW_REVIEW_NOTIFY'; throw error; });
    }

    const windowTickets = new Set(records.map((review) => review.ticketNumber));
    const assignments = (await readAllRows('review_assignments', 'ticket_number,assigned_to'))
      .filter((row) => windowTickets.has(String(row.ticket_number)));
    const assignedTo = new Map(assignments.map((row) => [String(row.ticket_number), String(row.assigned_to)]));
    const attempts = (await readAllRows('call_attempts', 'ticket_number,attempt_number,outcome,callback_at'))
      .filter((row) => windowTickets.has(String(row.ticket_number)));
    const latestByTicket = new Map<string, { attempt_number: number; outcome: string; callback_at: string | null }>();
    const answeredTickets = new Set<string>();
    for (const row of attempts) {
      const ticket = String(row.ticket_number);
      const current = latestByTicket.get(ticket);
      if (!current || Number(row.attempt_number) > current.attempt_number) {
        latestByTicket.set(ticket, { attempt_number: Number(row.attempt_number), outcome: String(row.outcome), callback_at: (row.callback_at as string | null) ?? null });
      }
      if (row.outcome === 'answered') answeredTickets.add(ticket);
    }
    const open = records.filter((review) => review.followupStatus !== 'مغلق' && !answeredTickets.has(review.ticketNumber)
      && (Number.isFinite(closedTime(review.closedAt)) ? closedTime(review.closedAt) >= alertCutoff : true));
    const auto: NotificationDraft[] = [];
    for (const review of open) {
      const label = `${review.store || 'متجر'} · تذكرة ${review.ticketNumber}`;
      const owner = assignedTo.get(review.ticketNumber);
      const base = owner ? [owner, ...managers.filter((id) => id !== owner)] : managers;
      const when = (value: string | null) => (value ? new Date(value).toLocaleString('ar-LY') : '—');
      if (review.slaState === 'overdue') {
        auto.push({
          type: 'followup_overdue', title: 'تجاوزت التذكرة مهلة 24 ساعة', severity: 'danger',
          message: `${label}: لم يُسجل اتصال داخل المهلة (الاتصال قبل ${when(review.contactBefore)}).`,
          ticketNumber: review.ticketNumber, recipients: base, dedupeKey: `overdue:${review.ticketNumber}`,
        });
      } else if (review.slaState === 'due_soon') {
        auto.push({
          type: 'call_due', title: 'موعد الاتصال يقترب', severity: 'warning',
          message: `${label}: موعد الاتصال ${when(review.contactBefore)}. سجّل المحاولة قبل انتهاء المهلة.`,
          ticketNumber: review.ticketNumber, recipients: base, dedupeKey: `call_due:${review.ticketNumber}`,
        });
      }
      const dueMs = review.contactBefore ? Date.parse(review.contactBefore) : Number.NaN;
      if (Number.isFinite(dueMs) && dueMs > now && dueMs - now <= 3_600_000) {
        auto.push({
          type: 'call_due', title: 'باقي أقل من ساعة على موعد الاتصال', severity: 'warning',
          message: `${label}: موعد الاتصال ${when(review.contactBefore)}. سجّل المحاولة قبل انتهاء المهلة.`,
          ticketNumber: review.ticketNumber, recipients: base, dedupeKey: `call_due_1h:${review.ticketNumber}`,
        });
      }
      if ((review.traderStatus || '').includes('يفكّر يوقف')) {
        auto.push({
          type: 'merchant_at_risk', title: 'التاجر يفكّر يوقف التعامل', severity: 'danger',
          message: `${label}: وضع التاجر «يفكّر يوقف». راجع التذكرة وحدد خطوة المتابعة.`,
          ticketNumber: review.ticketNumber, recipients: base, dedupeKey: `merchant_at_risk:${review.ticketNumber}`,
        });
      }
      const latest = latestByTicket.get(review.ticketNumber);
      if (latest?.callback_at && Date.parse(latest.callback_at) <= now) {
        auto.push({
          type: 'callback_due', title: 'حان موعد إعادة الاتصال', severity: 'warning',
          message: `${label}: موعد إعادة الاتصال ${when(latest.callback_at)} بعد المحاولة ${latest.attempt_number}.`,
          ticketNumber: review.ticketNumber, recipients: owner ? [owner] : staff, dedupeKey: `callback:${review.ticketNumber}:${latest.attempt_number}`,
        });
      }
    }
    const hourTripoli = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Tripoli', hour: '2-digit', hour12: false }).format(new Date(now)));
    const dateTripoli = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
    if (hourTripoli >= 8) {
      auto.push({
        type: 'daily_digest', title: 'ملخص اليوم', severity: 'info',
        message: `التذاكر المفتوحة: ${open.length} · متأخرة: ${open.filter((review) => review.slaState === 'overdue').length} · تقترب من الموعد: ${open.filter((review) => review.slaState === 'due_soon').length} · بلا أي محاولة: ${open.filter((review) => !latestByTicket.has(review.ticketNumber)).length}.`,
        recipients: managers, dedupeKey: `digest:${dateTripoli}`,
      });
      // Per-agent morning brief: only what the agent herself needs to act on today.
      const weekdayTripoli = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Tripoli', weekday: 'short' }).format(new Date(now));
      const byOwner = new Map<string, Review[]>();
      for (const review of open) {
        const owner = assignedTo.get(review.ticketNumber);
        if (!owner) continue;
        const list = byOwner.get(owner) || [];
        list.push(review);
        byOwner.set(owner, list);
      }
      const todayMs = (value: string | null) => {
        const ms = value ? Date.parse(value) : Number.NaN;
        return Number.isFinite(ms) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms)) : '';
      };
      for (const [owner, list] of byOwner) {
        const noAttempts = list.filter((review) => !latestByTicket.has(review.ticketNumber));
        const dueToday = list.filter((review) => todayMs(review.contactBefore) === dateTripoli && review.slaState !== 'overdue');
        const overdue = list.filter((review) => review.slaState === 'overdue');
        const merchantWait = list.filter((review) => review.operationalStatus === 'بانتظار رد التاجر' || (latestByTicket.get(review.ticketNumber)?.callback_at && Date.parse(latestByTicket.get(review.ticketNumber)!.callback_at!) <= now));
        if (!noAttempts.length && !dueToday.length && !overdue.length && !merchantWait.length) continue;
        const first = [...noAttempts, ...dueToday, ...overdue].find((review) => !merchantWait.includes(review)) || list[0];
        auto.push({
          type: 'daily_brief', title: 'مهامك لليوم', severity: overdue.length ? 'danger' as const : 'info' as const,
          message: `جديدة بلا اتصال: ${noAttempts.length} · موعد اتصالها اليوم: ${dueToday.length} · متأخرة: ${overdue.length} · بانتظار رد التاجر: ${merchantWait.length}.${first ? ` ابدأ بـ ${first.store || 'متجر'} (تذكرة ${first.ticketNumber}).` : ''}`,
          ticketNumber: first ? first.ticketNumber : null, recipients: [owner], dedupeKey: `brief:${owner}:${dateTripoli}`,
        });
      }
      if (weekdayTripoli === 'Sun') {
        const weekly = buildWeeklyReport(records, { startMs: now - 7 * 86_400_000, endMs: now + 60_000 });
        const weekLeaders = weekly.contactedByWeek.slice(0, 3).map((item) => `${item.name} ${item.count}`).join('، ');
        auto.push({
          type: 'weekly_report', title: `التقرير الأسبوعي ${weekKeyTripoli(new Date(now))}`, severity: 'info',
          message: `جديد هذا الأسبوع: ${weekly.newThisWeek} · مغلق: ${weekly.closedThisWeek} · مفتوح: ${weekly.open} (متأخر ${weekly.overdueOpen}) · بانتظار رد التاجر: ${weekly.merchantWait} · تجار يفكّرون يوقفون: ${weekly.merchantAtRisk}.${weekLeaders ? ` أكثر متابعة: ${weekLeaders}.` : ''}${weekly.topReasons[0] ? ` أكثر سبب: ${weekly.topReasons[0].label}.` : ''}`,
          recipients: recipientsForRoles(accounts, ['company_manager', 'quality_manager', 'system_admin']),
          dedupeKey: `weekly:${weekKeyTripoli(new Date(now))}`,
        });
      }
    }
    if (auto.length) {
      created += await deliverNotifications(auto).catch((error) => { errorCode = 'AUTO_NOTIFY'; throw error; });
    }
  } catch (error) {
    console.error('[notifications] sweep failed', error instanceof Error ? error.message.slice(0, 80) : 'unknown');
    if (!errorCode) errorCode = 'SWEEP_FAILED';
    if (sweepRetryPending < 2) {
      sweepRetryPending += 1;
      setTimeout(() => void runNotificationSweep(), 90_000).unref();
    }
  } finally {
    sweepRunning = false;
    await admin.from('sync_state').upsert({
      state_key: 'notification_sweep',
      status: errorCode ? 'failed' : 'succeeded',
      last_attempt_at: new Date().toISOString(),
      last_success_at: errorCode ? undefined : new Date().toISOString(),
      rows_seen: seen, rows_accepted: missingCount, rows_rejected: created,
      error_code: errorCode, updated_at: new Date().toISOString(),
    }, { onConflict: 'state_key' }).then(() => undefined, () => undefined);
  }
}

apiRouter.get('/audit', requirePerm('page_audit'), async (req, res) => {
  try {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const admin = getAdminClient();
    const { data, error } = await admin.from('audit_events')
      .select('audit_event_id,actor_user_id,event_type,subject_type,subject_user_id,ticket_number,changed_columns,old_values,new_values,outcome,created_at')
      .order('created_at', { ascending: false }).limit(limit);
    if (error) return sendError(res, 503, 'audit_unavailable', 'تعذر تحميل سجل التدقيق.');
    const { data: permissionEvents, error: permissionAuditError } = await admin.from('column_permission_events')
      .select('permission_event_id,actor_user_id,subject_user_id,column_code,action,created_at')
      .order('created_at', { ascending: false }).limit(limit);
    const combined = [
      ...(data || []),
      ...(permissionEvents || []).map((event) => ({
        audit_event_id: event.permission_event_id,
        actor_user_id: event.actor_user_id,
        event_type: event.action === 'granted' ? 'column_permission_granted' : 'column_permission_revoked',
        subject_type: 'user' as const,
        subject_user_id: event.subject_user_id,
        ticket_number: null,
        changed_columns: [event.column_code],
        old_values: {},
        new_values: {},
        outcome: 'success',
        created_at: event.created_at,
      })),
    ].sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at)).slice(0, limit);
    const actorIds = [...new Set(combined.flatMap((row) => [row.actor_user_id, row.subject_user_id]).filter((id): id is string => Boolean(id)))];
    const names = new Map<string, string>();
    if (actorIds.length) {
      const { data: users } = await admin.from('app_users').select('user_id,full_name').in('user_id', actorIds);
      for (const user of users || []) names.set(user.user_id, user.full_name);
    }
    return res.json({
      items: combined.map((row) => ({ ...row, actor_name: row.actor_user_id ? names.get(row.actor_user_id) || 'مستخدم' : 'إعداد أولي' })),
      columnPermissionAuditAvailable: !permissionAuditError,
    });
  } catch {
    return sendError(res, 503, 'audit_unavailable', 'قاعدة التدقيق غير متاحة.');
  }
});

apiRouter.get('/users', requirePerm('act_manage_users'), async (req, res) => {
  try {
    const includeDeleted = req.query.includeDeleted === '1';
    let query = getAdminClient().from('app_users')
      .select('user_id,full_name,email,role,is_active,must_change_password,created_at,updated_at,telegram_chat_id,deleted_at');
    if (!includeDeleted) query = query.is('deleted_at', null);
    const { data, error } = await query.order('created_at', { ascending: false }).limit(300);
    if (error) return sendError(res, 503, 'users_unavailable', 'تعذر تحميل الحسابات.');
    const deletedMask = /^deleted-[0-9a-f-]+@deleted\.local$/;
    return res.json({ items: (data || []).map((row) => ({
      userId: row.user_id, fullName: row.full_name, email: deletedMask.test(row.email) ? '' : row.email, role: row.role,
      isActive: row.is_active, mustChangePassword: row.must_change_password,
      createdAt: row.created_at, updatedAt: row.updated_at, telegramChatId: row.telegram_chat_id || null, deletedAt: row.deleted_at || null,
    })), telegramConfigured: Boolean((envValue('TELEGRAM_BOT_TOKEN') || '').trim()) });
  } catch {
    return sendError(res, 503, 'users_unavailable', 'قاعدة الحسابات غير متاحة.');
  }
});

const maskedEmail = (userId: string) => `deleted-${userId.replace(/-/g, '')}@deleted.local`;

apiRouter.delete('/users/:id', requirePerm('act_manage_users'), async (req, res) => {
  const targetId = z.string().uuid().safeParse(req.params.id);
  if (!targetId.success) return sendError(res, 400, 'invalid_user_id', 'معرّف الحساب غير صالح.');
  const actor = authOf(req);
  if (actor.userId === targetId.data) return sendError(res, 409, 'self_delete_blocked', 'لا يمكنك حذف حسابك الذي تستخدمه حالياً.');
  try {
    const admin = getAdminClient();
    const { data: target, error: readError } = await admin.from('app_users')
      .select('user_id,full_name,role,email,deleted_at').eq('user_id', targetId.data).maybeSingle();
    if (readError || !target) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if (target.deleted_at) return sendError(res, 409, 'already_deleted', 'الحساب محذوف مسبقاً.');
    if (target.role === 'system_admin') {
      const { count, error: countError } = await admin.from('app_users')
        .select('user_id', { count: 'exact', head: true })
        .eq('role', 'system_admin').eq('is_active', true).is('deleted_at', null).neq('user_id', targetId.data);
      if (countError) return sendError(res, 503, 'user_delete_failed', 'تعذر التحقق من مديري النظام.');
      if (!count) return sendError(res, 409, 'last_admin_protected', 'لا يمكن حذف آخر مدير نظام؛ أنشئ مديراً آخر أولاً.');
    }
    const { error: authError } = await admin.auth.admin.updateUserById(targetId.data, { email: maskedEmail(targetId.data), email_confirm: true, ban_duration: '876000h' });
    if (authError) return sendError(res, 503, 'user_delete_failed', 'تعذر تعطيل هوية الدخول؛ لم يُحذف الحساب.');
    await admin.auth.admin.signOut(targetId.data, 'global').catch(() => undefined);
    const { error } = await admin.from('app_users').update({
      deleted_at: new Date().toISOString(), is_active: false, email: maskedEmail(targetId.data), telegram_chat_id: null, updated_at: new Date().toISOString(),
    }).eq('user_id', targetId.data);
    if (error) return sendError(res, 503, 'user_delete_failed', 'تعذر إكمال حذف الحساب.');
    await Promise.all([
      admin.from('user_permission_groups').delete().eq('user_id', targetId.data),
      admin.from('user_permission_overrides').delete().eq('user_id', targetId.data),
      admin.from('user_notification_prefs').delete().eq('user_id', targetId.data),
      admin.from('user_column_write_grants').delete().eq('user_id', targetId.data),
      admin.from('review_assignments').delete().eq('assigned_to', targetId.data),
    ]).catch(() => undefined);
    callQueueCache = null;
    await addAudit({
      actorUserId: actor.userId, eventType: 'user_deleted', subjectType: 'user', subjectUserId: targetId.data,
      changedColumns: ['deleted_at', 'email'], oldValues: { deleted_at: false }, newValues: { deleted_at: true, email: 'masked' },
    });
    invalidateAuthUser(targetId.data); bumpAccessVersion();
    return res.json({ ok: true, message: `تم حذف حساب «${target.full_name}»؛ البريد تحرر ويمكن استخدامه لحساب جديد.` });
  } catch {
    return sendError(res, 503, 'user_delete_failed', 'تعذر حذف الحساب حالياً.');
  }
});

apiRouter.post('/users/:id/restore', requirePerm('act_manage_users'), async (req, res) => {
  const parsed = z.object({ email: z.string().trim().email().max(320), password: z.string().min(12).max(128).optional() }).safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_restore', 'أدخل بريداً صحيحاً، وكلمة مرور من 12 حرفاً على الأقل إذا أردت تعيينها.');
  try {
    const admin = getAdminClient();
    const { data: target, error: readError } = await admin.from('app_users').select('user_id,full_name,deleted_at').eq('user_id', req.params.id).maybeSingle();
    if (readError || !target) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if (!target.deleted_at) return sendError(res, 409, 'not_deleted', 'الحساب غير محذوف.');
    const email = parsed.data.email.toLowerCase();
    const { error: authError } = await admin.auth.admin.updateUserById(req.params.id, {
      email, email_confirm: true, ban_duration: 'none', ...(parsed.data.password ? { password: parsed.data.password } : {}),
    });
    if (authError) return sendError(res, 400, 'restore_failed', 'تعذر استعادة الحساب؛ قد يكون البريد مستخدماً في حساب آخر.');
    const { error } = await admin.from('app_users').update({ deleted_at: null, is_active: true, email, must_change_password: true, updated_at: new Date().toISOString() }).eq('user_id', req.params.id);
    if (error) return sendError(res, 503, 'restore_failed', 'تعذر استعادة الحساب.');
    await addAudit({ actorUserId: authOf(req).userId, eventType: 'user_updated', subjectType: 'user', subjectUserId: req.params.id, changedColumns: ['deleted_at', 'email'], oldValues: { deleted_at: true }, newValues: { deleted_at: false, email } });
    invalidateAuthUser(req.params.id); bumpAccessVersion();
    return res.json({ ok: true, message: `تمت استعادة حساب «${target.full_name}»؛ سيغيّر كلمة المرور عند أول دخول.` });
  } catch {
    return sendError(res, 503, 'restore_failed', 'تعذر استعادة الحساب.');
  }
});

apiRouter.get('/users/:id/column-permissions', requirePerm('act_manage_users'), async (req, res) => {
  const targetId = z.string().uuid().safeParse(req.params.id);
  if (!targetId.success) return sendError(res, 400, 'invalid_user_id', 'معرّف الحساب غير صالح.');
  try {
    const admin = getAdminClient();
    const { data: target, error: userError } = await admin.from('app_users')
      .select('user_id,role').eq('user_id', targetId.data).maybeSingle();
    if (userError || !target) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if (target.role === 'system_admin') {
      return res.json({
        implicit: true,
        columns: WRITABLE_SHEET_COLUMNS.map((column) => ({ column, label: SHEET_COLUMN_LABELS[column], granted: true })),
      });
    }
    const { data: grants, error: grantsError } = await admin.from('user_column_write_grants')
      .select('column_code').eq('user_id', targetId.data).limit(20);
    if (grantsError) return sendError(res, 503, 'column_permissions_unavailable', 'تعذر تحميل صلاحيات الأعمدة.');
    const granted = new Set((grants || []).map((item) => item.column_code));
    return res.json({
      implicit: false,
      columns: WRITABLE_SHEET_COLUMNS.map((column) => ({ column, label: SHEET_COLUMN_LABELS[column], granted: granted.has(column) })),
    });
  } catch {
    return sendError(res, 503, 'column_permissions_unavailable', 'تعذر تحميل صلاحيات الأعمدة.');
  }
});

apiRouter.put('/users/:id/column-permissions', requirePerm('act_manage_users'), async (req, res) => {
  const parsed = columnPermissionChangeSchema.safeParse(req.body);
  if (!parsed.success || !WRITABLE_SHEET_COLUMNS.some((column) => column === parsed.data?.column)) {
    return sendError(res, 400, 'invalid_column_permission', 'العمود المطلوب خارج نطاق الأعمدة الآمنة.');
  }
  const targetId = z.string().uuid().safeParse(req.params.id);
  if (!targetId.success) return sendError(res, 400, 'invalid_user_id', 'معرّف الحساب غير صالح.');
  const actor = authOf(req);
  try {
    const admin = getAdminClient();
    const { data: target, error: targetError } = await admin.from('app_users')
      .select('user_id,role').eq('user_id', targetId.data).maybeSingle();
    if (targetError || !target) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if (target.role === 'system_admin') return sendError(res, 403, 'admin_permissions_implicit', 'صلاحيات مدير النظام شاملة تلقائياً ولا تعدّل من هذه الشاشة.');
    const { data: changed, error } = await admin.rpc('set_user_column_write_grant', {
      p_actor_user_id: actor.userId,
      p_subject_user_id: targetId.data,
      p_column_code: parsed.data.column,
      p_granted: parsed.data.granted,
    });
    if (error) {
      if (error.code === '42501') return sendError(res, 403, 'column_permission_forbidden', 'رفضت قاعدة التشغيل تغيير الصلاحية.');
      return sendError(res, 503, 'column_permission_save_failed', 'تعذر حفظ المنحة أو سجل التدقيق معاً.');
    }
    const column = parsed.data.column as keyof typeof SHEET_COLUMN_LABELS;
    return res.json({
      ok: true,
      changed: changed === true,
      granted: parsed.data.granted,
      message: changed === true
        ? `تم ${parsed.data.granted ? 'منح' : 'سحب'} صلاحية «${SHEET_COLUMN_LABELS[column]}» وتسجيلها.`
        : `الصلاحية لعمود «${SHEET_COLUMN_LABELS[column]}» كانت على الحالة المطلوبة بالفعل.`,
    });
  } catch {
    return sendError(res, 503, 'column_permission_save_failed', 'تعذر حفظ صلاحية العمود.');
  }
});

apiRouter.post('/users', requirePerm('act_manage_users'), async (req, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_user', 'أدخل اسماً وبريداً وكلمة مرور من 12 حرفاً على الأقل ودوراً صالحاً.');
  const auth = authOf(req);
  try {
    const admin = getAdminClient();
    const email = parsed.data.email.toLowerCase();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email,
      password: parsed.data.password,
      email_confirm: true,
      user_metadata: { full_name: parsed.data.fullName },
    });
    if (createError || !created.user) return sendError(res, 400, 'user_creation_failed', 'تعذر إنشاء الحساب؛ تحقق من البريد أو من وجود حساب سابق.');

    const { error: profileError } = await admin.from('app_users').insert({
      user_id: created.user.id,
      full_name: parsed.data.fullName,
      email,
      role: parsed.data.role,
      is_active: true,
      must_change_password: true,
      created_by: auth.userId,
    });
    if (profileError) {
      await admin.auth.admin.deleteUser(created.user.id);
      return sendError(res, 500, 'profile_creation_failed', 'تعذر حفظ دور الحساب؛ لم يكتمل الإنشاء.');
    }
    await addAudit({
      actorUserId: auth.userId, eventType: 'user_created', subjectType: 'user', subjectUserId: created.user.id,
      changedColumns: ['role', 'is_active', 'must_change_password', 'full_name'],
      newValues: { role: parsed.data.role, is_active: true, must_change_password: true, full_name: parsed.data.fullName },
    });
    return res.status(201).json({ ok: true, userId: created.user.id, message: 'تم إنشاء الحساب. سيُطلب من المستخدم تغيير كلمة المرور عند أول دخول.' });
  } catch {
    return sendError(res, 503, 'user_creation_failed', 'تعذر إنشاء الحساب حالياً.');
  }
});

apiRouter.patch('/users/:id', requirePerm('act_manage_users'), async (req, res) => {
  invalidateAuthUser(req.params.id);
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_user_update', 'التغيير المطلوب غير صالح. الاسم مطلوب والبريد صحيح وكلمة المرور من 12 حرفاً على الأقل.');
  const actor = authOf(req);
  const isSelf = actor.userId === req.params.id;
  if (isSelf && (parsed.data.role !== undefined || parsed.data.isActive === false)) {
    return sendError(res, 409, 'self_change_blocked', 'لا يمكنك تغيير دورك أو تعطيل حسابك من هذه الشاشة.');
  }
  try {
    const admin = getAdminClient();
    const { data: previous, error: readError } = await admin.from('app_users')
      .select('user_id,full_name,email,role,is_active,must_change_password,deleted_at')
      .eq('user_id', req.params.id).maybeSingle();
    if (readError || !previous) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if ((previous as { deleted_at?: string | null }).deleted_at) return sendError(res, 409, 'account_deleted', 'الحساب محذوف؛ استعده أولاً لتعديله.');
    const protectedAdmin = previous.role === 'system_admin';
    if (protectedAdmin && parsed.data.role !== undefined) return sendError(res, 403, 'admin_role_protected', 'لا يمكن تغيير دور حساب مدير النظام من هذه الشاشة.');
    if (protectedAdmin && parsed.data.isActive === false) return sendError(res, 403, 'admin_role_protected', 'لا يمكن تعطيل حساب مدير النظام الأول من هذه الشاشة.');
    if (protectedAdmin && !isSelf && (parsed.data.email || parsed.data.password)) {
      return sendError(res, 403, 'admin_credentials_protected', 'بريد وكلمة مرور مدير النظام تُدار من حسابه فقط.');
    }

    const nextEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;
    if (nextEmail && nextEmail !== previous.email) {
      const { error: emailError } = await admin.auth.admin.updateUserById(req.params.id, { email: nextEmail, email_confirm: true });
      if (emailError) return sendError(res, 400, 'user_email_failed', 'تعذر تغيير البريد؛ قد يكون مستخدماً في حساب آخر.');
    }
    const resettingPassword = Boolean(parsed.data.password);
    if (resettingPassword) {
      const { error: passwordError } = await admin.auth.admin.updateUserById(req.params.id, { password: parsed.data.password });
      if (passwordError) return sendError(res, 400, 'user_password_failed', 'تعذر تعيين كلمة المرور الجديدة.');
    }

    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.role !== undefined) patch.role = parsed.data.role;
    if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
    if (parsed.data.telegramChatId !== undefined) patch.telegram_chat_id = parsed.data.telegramChatId;
    if (parsed.data.fullName !== undefined) patch.full_name = parsed.data.fullName;
    if (nextEmail) patch.email = nextEmail;
    if (parsed.data.mustChangePassword !== undefined) patch.must_change_password = parsed.data.mustChangePassword;
    else if (resettingPassword) patch.must_change_password = true;
    const { error } = await admin.from('app_users').update(patch).eq('user_id', req.params.id);
    if (error) return sendError(res, 503, 'user_update_failed', 'تعذر حفظ التغيير.');
    if (resettingPassword || parsed.data.isActive === false || nextEmail !== previous.email) {
      await admin.auth.admin.signOut(req.params.id, 'global').catch(() => undefined);
    }
    if (parsed.data.isActive === false && previous.is_active !== false) await releaseAssignmentsOf(req.params.id);
    const changedColumns: string[] = [];
    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};
    const diff = (column: string, before: unknown, after: unknown) => {
      if (after !== undefined && after !== before) { changedColumns.push(column); oldValues[column] = before; newValues[column] = after; }
    };
    diff('role', previous.role, parsed.data.role);
    diff('is_active', previous.is_active, parsed.data.isActive);
    diff('full_name', previous.full_name, parsed.data.fullName);
    diff('email', previous.email, nextEmail || undefined);
    if (resettingPassword) { changedColumns.push('password_reset'); oldValues.password_reset = false; newValues.password_reset = true; }
    if (patch.must_change_password !== undefined) diff('must_change_password', previous.must_change_password, patch.must_change_password);
    const audit = (eventType: string, columns: string[]) => addAudit({
      actorUserId: actor.userId, eventType, subjectType: 'user', subjectUserId: req.params.id,
      changedColumns: columns, oldValues: Object.fromEntries(columns.filter((c) => c in oldValues).map((c) => [c, oldValues[c]])),
      newValues: Object.fromEntries(columns.filter((c) => c in newValues).map((c) => [c, newValues[c]])),
    });
    const groups: Array<[string, string[]]> = [];
    const base = changedColumns.filter((c) => !['password_reset', 'email'].includes(c));
    if (base.length) {
      const type = parsed.data.isActive === false ? 'user_disabled' : parsed.data.role && changedColumns.includes('role') ? 'user_role_changed' : 'user_updated';
      groups.push([type, base]);
    }
    if (changedColumns.includes('email')) groups.push(['user_email_changed', ['email']]);
    if (changedColumns.includes('password_reset')) groups.push(['user_password_reset', ['password_reset']]);
    for (const [type, columns] of groups) await audit(type, columns);
    if (parsed.data.role !== undefined || parsed.data.isActive !== undefined) bumpAccessVersion();
    invalidateAuthUser(req.params.id);
    return res.json({ ok: true, message: 'تم تحديث الحساب.' });
  } catch {
    return sendError(res, 503, 'user_update_failed', 'تعذر تحديث الحساب حالياً.');
  }
});

const groupSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(300).optional(),
  permissions: z.array(z.string().max(60)).max(80),
  isActive: z.boolean().optional(),
});

apiRouter.get('/access/overview', requirePerm('act_manage_permissions'), async (_req, res) => {
  try {
    const admin = getAdminClient();
    const [groups, links, overrides, flags] = await Promise.all([
      admin.from('permission_groups').select('group_id,name,description,permissions,is_active,created_at').order('created_at', { ascending: true }).limit(200),
      admin.from('user_permission_groups').select('user_id,group_id').limit(5000),
      admin.from('user_permission_overrides').select('user_id,permission,granted').limit(5000),
      admin.from('feature_flags').select('feature_key,is_enabled').limit(500),
    ]);
    if (groups.error || links.error || overrides.error || flags.error) return sendError(res, 503, 'access_unavailable', 'تعذر تحميل إعدادات الصلاحيات.');
    const members = new Map<string, string[]>();
    for (const link of links.data || []) members.set(link.user_id, [...(members.get(link.user_id) || []), link.group_id]);
    const overrideMap: Record<string, Record<string, boolean>> = {};
    for (const row of overrides.data || []) { overrideMap[row.user_id] ||= {}; overrideMap[row.user_id][row.permission] = row.granted; }
    const disabled = new Set((flags.data || []).filter((row) => !row.is_enabled).map((row) => row.feature_key));
    return res.json({
      catalog: PERMISSIONS,
      groups: (groups.data || []).map((row) => ({
        groupId: row.group_id, name: row.name, description: row.description, permissions: row.permissions || [], isActive: row.is_active,
        memberCount: (links.data || []).filter((link) => link.group_id === row.group_id).length,
      })),
      memberships: members,
      overrides: overrideMap,
      disabledFeatures: [...disabled],
      accessVersion: currentAccessVersion(),
    });
  } catch {
    return sendError(res, 503, 'access_unavailable', 'تعذر تحميل إعدادات الصلاحيات.');
  }
});

apiRouter.post('/groups', requirePerm('act_manage_permissions'), async (req, res) => {
  const parsed = groupSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_group', 'اسم المجموعة (حرفان على الأقل) وصلاحياتها مطلوبة.');
  const permissions = assertKnownPermissions(parsed.data.permissions);
  try {
    const { data, error } = await getAdminClient().from('permission_groups').insert({
      name: parsed.data.name, description: parsed.data.description || null, permissions, is_active: parsed.data.isActive ?? true,
    }).select('group_id').single();
    if (error) return sendError(res, error.code === '23505' ? 409 : 503, 'group_create_failed', error.code === '23505' ? 'يوجد مجموعة بنفس الاسم.' : 'تعذر إنشاء المجموعة.');
    await addAudit({ actorUserId: authOf(req).userId, eventType: 'permission_group_created', subjectType: 'system', newValues: { features: { group: parsed.data.name } } });
    bumpAccessVersion(); invalidateAllAuth();
    return res.status(201).json({ ok: true, groupId: data.group_id, message: 'تم إنشاء المجموعة.' });
  } catch { return sendError(res, 503, 'group_create_failed', 'تعذر إنشاء المجموعة.'); }
});

apiRouter.patch('/groups/:id', requirePerm('act_manage_permissions'), async (req, res) => {
  const parsed = groupSchema.partial().safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_group', 'بيانات المجموعة غير صالحة.');
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (parsed.data.name !== undefined) patch.name = parsed.data.name;
  if (parsed.data.description !== undefined) patch.description = parsed.data.description || null;
  if (parsed.data.permissions !== undefined) patch.permissions = assertKnownPermissions(parsed.data.permissions);
  if (parsed.data.isActive !== undefined) patch.is_active = parsed.data.isActive;
  try {
    const { data, error } = await getAdminClient().from('permission_groups').update(patch).eq('group_id', req.params.id).select('group_id,name,is_active').maybeSingle();
    if (error || !data) return sendError(res, error?.code === '23505' ? 409 : 404, 'group_update_failed', error?.code === '23505' ? 'يوجد مجموعة بنفس الاسم.' : 'المجموعة غير موجودة.');
    await addAudit({ actorUserId: authOf(req).userId, eventType: 'permission_group_updated', subjectType: 'system', newValues: { features: { group: data.name, enabled: data.is_active } } });
    bumpAccessVersion(); invalidateAllAuth();
    return res.json({ ok: true, message: parsed.data.isActive === false ? 'تم تعطيل المجموعة لكل أعضائها فوراً.' : parsed.data.isActive === true ? 'تم تفعيل المجموعة لأعضائها فوراً.' : 'تم حفظ المجموعة وتطبيقها على أعضائها فوراً.' });
  } catch { return sendError(res, 503, 'group_update_failed', 'تعذر حفظ المجموعة.'); }
});

apiRouter.delete('/groups/:id', requirePerm('act_manage_permissions'), async (req, res) => {
  try {
    const { data, error } = await getAdminClient().from('permission_groups').delete().eq('group_id', req.params.id).select('name').maybeSingle();
    if (error || !data) return sendError(res, 404, 'group_not_found', 'المجموعة غير موجودة.');
    await addAudit({ actorUserId: authOf(req).userId, eventType: 'permission_group_deleted', subjectType: 'system', newValues: { features: { group: data.name } } });
    bumpAccessVersion(); invalidateAllAuth();
    return res.json({ ok: true, message: 'تم حذف المجموعة وسحب صلاحياتها من أعضائها فوراً.' });
  } catch { return sendError(res, 503, 'group_delete_failed', 'تعذر حذف المجموعة.'); }
});

const userAccessSchema = z.object({
  groupIds: z.array(z.string().uuid()).max(50),
  overrides: z.record(z.string().max(60), z.union([z.boolean(), z.null()])),
});

apiRouter.put('/users/:id/access', requirePerm('act_manage_permissions'), async (req, res) => {
  const parsed = userAccessSchema.safeParse(req.body);
  const targetId = z.string().uuid().safeParse(req.params.id);
  if (!parsed.success || !targetId.success) return sendError(res, 400, 'invalid_user_access', 'بيانات صلاحيات الحساب غير صالحة.');
  try {
    const admin = getAdminClient();
    const { data: target, error: targetError } = await admin.from('app_users').select('user_id,role').eq('user_id', targetId.data).maybeSingle();
    if (targetError || !target) return sendError(res, 404, 'user_not_found', 'الحساب غير موجود.');
    if (target.role === 'system_admin') return sendError(res, 403, 'admin_permissions_implicit', 'مدير النظام يملك كل الصلاحيات تلقائياً.');
    const groupIds = [...new Set(parsed.data.groupIds)];
    if (groupIds.length) {
      const { data: existing, error: groupsError } = await admin.from('permission_groups').select('group_id').in('group_id', groupIds).limit(50);
      if (groupsError || (existing || []).length !== groupIds.length) return sendError(res, 400, 'invalid_group', 'إحدى المجموعات المحددة غير موجودة.');
    }
    const { error: clearError } = await admin.from('user_permission_groups').delete().eq('user_id', targetId.data);
    if (clearError) return sendError(res, 503, 'user_access_failed', 'تعذر حفظ المجموعات.');
    if (groupIds.length) {
      const { error } = await admin.from('user_permission_groups').insert(groupIds.map((groupId) => ({ user_id: targetId.data, group_id: groupId })));
      if (error) return sendError(res, 503, 'user_access_failed', 'تعذر حفظ المجموعات.');
    }
    const { error: overrideClearError } = await admin.from('user_permission_overrides').delete().eq('user_id', targetId.data);
    if (overrideClearError) return sendError(res, 503, 'user_access_failed', 'تعذر حفظ الاستثناءات.');
    const overrideRows = Object.entries(parsed.data.overrides)
      .filter(([key, value]) => PERMISSIONS.some((item) => item.key === key) && value !== null)
      .map(([permission, granted]) => ({ user_id: targetId.data, permission, granted: Boolean(granted) }));
    if (overrideRows.length) {
      const { error } = await admin.from('user_permission_overrides').insert(overrideRows);
      if (error) return sendError(res, 503, 'user_access_failed', 'تعذر حفظ الاستثناءات.');
    }
    await addAudit({
      actorUserId: authOf(req).userId, eventType: 'user_permissions_changed', subjectType: 'user', subjectUserId: targetId.data,
      changedColumns: ['permission_groups', 'permissions'],
      newValues: { permission_groups: groupIds.length, permissions: overrideRows.length },
    });
    bumpAccessVersion(); invalidateAuthUser(targetId.data);
    return res.json({ ok: true, message: 'تم حفظ صلاحيات الحساب وتطبيقها فوراً.' });
  } catch { return sendError(res, 503, 'user_access_failed', 'تعذر حفظ صلاحيات الحساب.'); }
});

apiRouter.put('/features/:key', requirePerm('act_manage_permissions'), async (req, res) => {
  const def = PERMISSIONS.find((item) => item.key === req.params.key);
  const parsed = z.object({ enabled: z.boolean() }).safeParse(req.body);
  if (!def || !parsed.success) return sendError(res, 400, 'invalid_feature', 'المكون المطلوب غير موجود.');
  if (def.locked && parsed.data.enabled === false) return sendError(res, 409, 'feature_locked', 'هذه الصفحة أساسية ولا يمكن تعطيلها.');
  try {
    const { error } = await getAdminClient().from('feature_flags').upsert({ feature_key: def.key, is_enabled: parsed.data.enabled, updated_at: new Date().toISOString(), updated_by: authOf(req).userId });
    if (error) return sendError(res, 503, 'feature_save_failed', 'تعذر حفظ حالة المكون.');
    await addAudit({ actorUserId: authOf(req).userId, eventType: 'feature_toggled', subjectType: 'system', changedColumns: ['features'], newValues: { features: { [def.key]: parsed.data.enabled } } });
    bumpAccessVersion(); invalidateAllAuth();
    return res.json({ ok: true, message: parsed.data.enabled ? `تم تفعيل «${def.label}» للجميع.` : `تم تعطيل «${def.label}» للجميع فوراً (مدير النظام يبقى قادراً على إعادته).` });
  } catch { return sendError(res, 503, 'feature_save_failed', 'تعذر حفظ حالة المكون.'); }
});

apiRouter.get('/settings', requirePerm('page_settings'), async (_req, res) => {
  try {
    const { data, error } = await getAdminClient().from('app_settings')
      .select('setting_key,setting_value,updated_at')
      .in('setting_key', ['sheets_write_enabled', 'bootstrap_used']);
    if (error) return sendError(res, 503, 'settings_unavailable', 'تعذر تحميل إعدادات التشغيل.');
    const writeGates = await getSheetsWriteGateStatus({ forceRefresh: true });
    return res.json({
      sheetsReadConfigured: appConfiguration.sheetsReadConfigured,
      ...writeGates,
      bootstrapUsed: Boolean(data?.find((row) => row.setting_key === 'bootstrap_used')?.setting_value),
      settings: data || [],
      note: 'تُعرض بوابتا Supabase وApps Script منفصلتين؛ تكون الكتابة مفعّلة فقط عند نجاح قراءتهما معاً، وأي تعذر في التحقق يغلقها.',
    });
  } catch {
    return sendError(res, 503, 'settings_unavailable', 'تعذر قراءة إعدادات التشغيل من قاعدة البيانات؛ بقيت الكتابة مغلقة.');
  }
});

apiRouter.patch('/settings/sheets-write', requirePerm('page_settings'), async (req, res) => {
  const parsed = settingToggleSchema.safeParse(req.body);
  if (!parsed.success) return sendError(res, 400, 'invalid_setting', 'قيمة تفعيل الكتابة غير صالحة.');
  const actor = authOf(req);
  try {
    const admin = getAdminClient();
    if (parsed.data.enabled) {
      if (!appConfiguration.sheetsReadConfigured || !appConfiguration.supabaseConfigured) {
        return sendError(res, 503, 'sheets_write_not_ready', 'يلزم إعداد اتصال Sheets وقاعدة التشغيل أولاً؛ لم يتم التفعيل.');
      }
      const dataset = await readReviewsFromAppsScript({ forceRefresh: true });
      if (dataset.appsScriptWriteEnabled !== true) {
        return sendError(res, 409, 'apps_script_write_disabled', 'بوابة الكتابة المستقلة في Apps Script مغلقة أو غير مؤكدة؛ لم نفعّل بوابة التطبيق.');
      }
      if (dataset.duplicateTickets.length || dataset.missingTicketCount) {
        return sendError(res, 409, 'sheets_source_not_safe', 'تعذر التفعيل: أصلح أرقام التذاكر المكررة أو الفارغة في المصدر ثم أعد اختبار القراءة. لم تتغير بيانات الشيت.');
      }
    }
    const { data: previous, error: previousError } = await admin.from('app_settings')
      .select('setting_value').eq('setting_key', 'sheets_write_enabled').limit(1).maybeSingle();
    if (previousError || !previous) return sendError(res, 503, 'settings_unavailable', 'إعداد الكتابة غير متاح؛ بقيت الكتابة مغلقة.');
    if (typeof previous.setting_value !== 'boolean') {
      return sendError(res, 503, 'settings_invalid', 'قيمة بوابة الكتابة غير صالحة؛ أبقينا الكتابة مغلقة.');
    }
    const savedAt = new Date().toISOString();
    const { data: saved, error: saveError } = await admin.from('app_settings').upsert({
      setting_key: 'sheets_write_enabled',
      setting_value: parsed.data.enabled,
      updated_by: actor.userId,
      updated_at: savedAt,
    }, { onConflict: 'setting_key' }).select('setting_value,updated_at').maybeSingle();
    if (saveError || !saved || saved.setting_value !== parsed.data.enabled) {
      return sendError(res, 503, 'setting_save_failed', 'تعذر تأكيد حفظ إعداد الكتابة؛ لم نعتبر التغيير ناجحاً.');
    }
    if (previous.setting_value !== parsed.data.enabled) {
      try {
        await addAudit({ actorUserId: actor.userId, eventType: 'setting_changed', subjectType: 'system', outcome: 'success' });
      } catch {
        if (parsed.data.enabled) {
          const { data: rolledBack, error: rollbackError } = await admin.from('app_settings')
            .update({
              setting_value: previous.setting_value,
              updated_by: actor.userId,
              updated_at: new Date().toISOString(),
            })
            .eq('setting_key', 'sheets_write_enabled')
            .eq('setting_value', parsed.data.enabled)
            .eq('updated_at', saved.updated_at)
            .select('setting_key').maybeSingle();
          if (rollbackError || !rolledBack) {
            return sendError(res, 503, 'setting_audit_state_uncertain', 'تعذر تأكيد سجل التدقيق أو التحقق من إعادة بوابة Supabase إلى الإغلاق؛ لا تستخدم الكتابة حتى تعيد تحميل الحالة وتتحقق من البوابتين.');
          }
          return sendError(res, 503, 'setting_audit_failed', 'تعذر تأكيد سجل التدقيق؛ أُعيدت بوابة Supabase إلى حالتها السابقة وتحققنا من ذلك. لم نعتبر التفعيل ناجحاً.');
        }
        return sendError(res, 503, 'setting_audit_failed_after_disable', 'تم إغلاق بوابة Supabase للكتابة، لكن تعذر تأكيد سجل التدقيق. بقيت الكتابة مرفوضة؛ أعد تحميل الحالة وراجع سجل التدقيق.');
      }
    }
    const writeGates = await getSheetsWriteGateStatus({ forceRefresh: true });
    if (parsed.data.enabled && !writeGates.sheetsWriteEnabled) {
      return sendError(res, 503, 'sheets_write_gate_verification_failed', 'حُفظت بوابة التطبيق وسُجل التدقيق، لكن لم نؤكد أن بوابة Apps Script ما زالت مفتوحة؛ الطلبات إلى الشيت تبقى مرفوضة حتى تجتمع البوابتان.');
    }
    return res.json({ ok: true, ...writeGates, message: parsed.data.enabled
      ? 'تم تفعيل بوابة الخلايا المسموحة A وC:U بعد تأكيد فتح البوابتين والتحقق من المصدر.'
      : 'تم إيقاف بوابة التطبيق للكتابة إلى الشيت.' });
  } catch (error) {
    if (error instanceof ServiceConfigurationError) return sendError(res, 503, 'service_not_configured', 'قاعدة التشغيل غير جاهزة؛ بقيت الكتابة مغلقة.');
    if (error instanceof SheetsBridgeError || error instanceof ReviewSheetError) {
      return sendError(res, 503, 'sheets_read_failed', 'فشل التحقق الفعلي من الشيت؛ لم يتم تفعيل الكتابة.');
    }
    return sendError(res, 503, 'setting_save_failed', 'تعذر تحديث إعداد الكتابة؛ لم يتم تأكيد التغيير.');
  }
});

apiRouter.use((req, res) => sendError(res, 404, 'not_found', 'المسار المطلوب غير موجود.'));
