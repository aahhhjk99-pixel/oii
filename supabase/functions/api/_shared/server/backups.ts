import type { ReviewDataset } from './review-reader.ts';
import { getAdminClient } from './db.ts';
import { activeAccounts, deliverNotifications, recipientsForRoles } from './notifications.ts';

export const FOLLOWUP_COLUMNS = ['K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U'] as const;
export type FollowupColumn = (typeof FOLLOWUP_COLUMNS)[number];

export function normalizeFollowupValues(display: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(FOLLOWUP_COLUMNS.map((column) => [column, (display?.[column] ?? '').toString()]));
}

/** Stable key for "the same row content"; any manual edit in K:U changes it. */
export function fingerprintOf(values: Record<string, string>): string {
  let hash = 0x811c9dc5;
  const text = FOLLOWUP_COLUMNS.map((column) => values[column] ?? '').join('\u0001');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, '0')}-${text.length.toString(16)}`;
}

/** Columns whose value differs between two snapshots. */
export function changedColumns(before: Record<string, string>, after: Record<string, string>): FollowupColumn[] {
  return FOLLOWUP_COLUMNS.filter((column) => (before[column] ?? '') !== (after[column] ?? ''));
}

const CHUNK = 100;
function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += CHUNK) out.push(items.slice(index, index + CHUNK));
  return out;
}

async function readAllPages(table: string, columns: string, pageSize = 1000): Promise<Array<Record<string, any>>> {
  const admin = getAdminClient();
  const rows: Array<Record<string, any>> = [];
  for (let from = 0; from < 50000; from += pageSize) {
    const { data, error } = await admin.from(table).select(columns).range(from, from + pageSize - 1);
    if (error) throw new Error(`${table} read failed`);
    rows.push(...((data || []) as Array<Record<string, any>>));
    if (!data || data.length < pageSize) break;
  }
  return rows;
}

let backupRunning = false;
/**
 * Stores a snapshot whenever K:U of a ticket changes, and alerts managers when the change
 * did not come from the system (someone edited the sheet by hand).
 * The first run seeds state silently so existing history is not reported as an edit.
 */
export async function runSheetBackupSweep(dataset: ReviewDataset): Promise<{ snapshots: number; external: number }> {
  if (backupRunning) return { snapshots: 0, external: 0 };
  backupRunning = true;
  try {
    const admin = getAdminClient();
    const nowIso = new Date().toISOString();
    const current = new Map<string, Record<string, string>>();
    for (const [ticket, display] of dataset.followupDisplayValuesByTicket) current.set(ticket, normalizeFollowupValues(display));
    const state = new Map((await readAllPages('sheet_row_state', 'ticket_number,fingerprint,captured_at,values'))
      .map((row) => [String(row.ticket_number), { fingerprint: String(row.fingerprint), capturedAt: String(row.captured_at), values: (row.values || {}) as Record<string, string> }]));
    const seeding = state.size === 0;

    const changed: Array<{ ticket: string; values: Record<string, string>; fingerprint: string; previous: { fingerprint: string; capturedAt: string; values: Record<string, string> } | null }> = [];
    for (const [ticket, values] of current) {
      const fingerprint = fingerprintOf(values);
      const previous = state.get(ticket) || null;
      if (previous && previous.fingerprint === fingerprint) continue;
      changed.push({ ticket, values, fingerprint, previous });
    }
    if (!changed.length) return { snapshots: 0, external: 0 };

    for (const batch of chunks(changed.map((row) => ({ ticket_number: row.ticket, fingerprint: row.fingerprint, values: row.values, captured_at: nowIso })))) {
      const { error } = await admin.from('sheet_snapshots').upsert(batch, { onConflict: 'ticket_number,fingerprint', ignoreDuplicates: true });
      if (error) throw new Error('snapshot insert failed');
    }
    for (const batch of chunks(changed.map((row) => ({ ticket_number: row.ticket, fingerprint: row.fingerprint, captured_at: nowIso, values: row.values })))) {
      const { error } = await admin.from('sheet_row_state').upsert(batch, { onConflict: 'ticket_number' });
      if (error) throw new Error('state upsert failed');
    }
    if (seeding) return { snapshots: changed.length, external: 0 };

    const candidates = changed.filter((row) => row.previous);
    const ours = new Set<string>();
    if (candidates.length) {
      const earliest = Math.min(...candidates.map((row) => Date.parse(row.previous!.capturedAt)));
      for (const batch of chunks(candidates.map((row) => row.ticket))) {
        const { data } = await admin.from('pending_sheet_writes').select('ticket_number')
          .in('ticket_number', batch).eq('status', 'succeeded').gte('updated_at', new Date(earliest - 120_000).toISOString()).limit(1000);
        for (const row of data || []) ours.add(String(row.ticket_number));
      }
    }
    const external = candidates.filter((row) => !ours.has(row.ticket));
    if (external.length) {
      const accounts = await activeAccounts().catch(() => new Map());
      const managers = recipientsForRoles(accounts, ['system_admin', 'quality_manager', 'company_manager']);
      const storeByTicket = new Map(dataset.records.map((review) => [review.ticketNumber, review.store]));
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Tripoli' }).format(new Date());
      await deliverNotifications(external.slice(0, 50).map((row) => {
        const columns = changedColumns(normalizeFollowupValues(row.previous!.values), row.values);
        return {
          type: 'sheet_edit_detected',
          title: 'تعديل يدوي في الشيت',
          severity: 'warning' as const,
          message: `${storeByTicket.get(row.ticket) || 'متجر'} · تذكرة ${row.ticket}: تغيّرت حقول المتابعة من خارج المنظومة (${columns.join('، ') || 'قيم K:U'}). راجعها في «النسخ الاحتياطي».`,
          ticketNumber: row.ticket,
          recipients: managers,
          dedupeKey: `sheet_edit:${row.ticket}:${row.fingerprint}:${date}`,
        };
      })).catch(() => 0);
    }
    return { snapshots: changed.length, external: external.length };
  } finally {
    backupRunning = false;
  }
}
