import { assessContactSla } from '../src/domain/sla.ts';
import { WRITABLE_SHEET_COLUMNS } from '../src/domain/sheet-permissions.ts';
import { inspectTicketIdentities, normalizeTicketNumber } from '../src/domain/tickets.ts';
import type { Review } from '../src/types.ts';
import {
  NAWRAS_REVIEW_TAB,
  NAWRAS_SPREADSHEET_ID,
  SHEET_COLUMN_COUNT,
  type AppsScriptReadPayload,
} from './apps-script-bridge.ts';

export const EXPECTED_REVIEW_HEADERS = [
  'تاريخ الإغلاق',
  'رقم التذكرة',
  'كود الطلبية',
  'المتجر',
  'التصنيف',
  'موضوع التذكرة',
  'موظف الدعم اللي قفلها',
  'التقييم (نجوم)',
  'تقييمات سيئة للمتجر خلال 30 يوم',
  'الاتصال قبل',
  'تاريخ ووقت الاتصال',
  'حالة الاتصال',
  'سبب عدم الرضا',
  'الجهة المسؤولة',
  'المشكلة قائمة؟',
  'الإجراء المتخذ',
  'الرضا بعد الاتصال',
  'وضع التاجر',
  'ملاحظات التاجر (بكلامه)',
  'الحالة',
  'الموظف اللي اتصل',
] as const;

/** Read window: only rows whose closed date (column A) is on/after this day are loaded. */
export const REVIEW_WINDOW_START_TEXT = '2026-12-01';
export const REVIEW_WINDOW_START_MS = Date.UTC(2026, 11, 1);

function closedAtInWindow(row: unknown[]): boolean {
  const value = row[0];
  if (value instanceof Date) return !Number.isFinite(value.getTime()) || value.getTime() >= REVIEW_WINDOW_START_MS;
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Sheets serial date (days since 1899-12-30) fallback.
    return (value - 25569) * 86_400_000 >= REVIEW_WINDOW_START_MS;
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim());
    return !Number.isFinite(parsed) || parsed >= REVIEW_WINDOW_START_MS;
  }
  return true;
}

export class ReviewSheetError extends Error {
  constructor(readonly code: 'sheet_layout_mismatch' | 'sheet_payload_invalid') {
    super(code);
    this.name = 'ReviewSheetError';
  }
}

export interface ReviewDataset {
  records: Review[];
  allRecords: Review[];
  duplicateTickets: string[];
  missingTicketCount: number;
  rowsSeen: number;
  rowsAccepted: number;
  rowsRejected: number;
  rowsBeforeWindow: number;
  windowStart: string;
  syncedAt: string;
  appsScriptWriteEnabled: boolean;
  followupDisplayValuesByTicket: Map<string, Record<string, string>>;
  cellDisplayValuesByTicket: Map<string, Record<string, string>>;
  cellEditValuesByTicket: Map<string, Record<string, string | number | boolean | null>>;
  formulaColumnsByTicket: Map<string, string[]>;
  /** Optional read-only merchant phone from an extra column whose header mentions «هاتف» / phone (not part of A:U). */
  storePhoneByTicket: Map<string, string>;
}

export function parseReviewSheetPayload(payload: AppsScriptReadPayload, now: string | Date = new Date()): ReviewDataset {
  if (payload.spreadsheetId !== NAWRAS_SPREADSHEET_ID
    || payload.tabName !== NAWRAS_REVIEW_TAB
    || typeof payload.writeEnabled !== 'boolean'
    || !Array.isArray(payload.values)
    || !Array.isArray(payload.displayValues)
    || !Array.isArray(payload.formulaFlags)
    || payload.values.length !== payload.displayValues.length
    || payload.values.length !== payload.formulaFlags.length
    || !payloadHasUniformWidth(payload.values)
    || !payloadHasUniformWidth(payload.displayValues)
    || !payloadHasUniformWidth(payload.formulaFlags)
    || payload.values[0].length < SHEET_COLUMN_COUNT
    || payload.formulaFlags.some((row) => row.some((flag) => typeof flag !== 'boolean'))) {
    throw new ReviewSheetError('sheet_payload_invalid');
  }

  const actualHeaders = payload.displayValues[0]?.map((cell) => String(cell ?? '').trim()) ?? [];
  if (actualHeaders.length < EXPECTED_REVIEW_HEADERS.length
    || EXPECTED_REVIEW_HEADERS.some((header, index) => actualHeaders[index] !== header)) {
    throw new ReviewSheetError('sheet_layout_mismatch');
  }

  const nonEmptyRows = payload.values.slice(1)
    .map((row, index) => ({ row, display: payload.displayValues[index + 1], formulaFlags: payload.formulaFlags[index + 1] }))
    .filter(({ display }) => display.some((cell) => String(cell ?? '').trim() !== ''));
  const sourceRows = nonEmptyRows.filter(({ row }) => closedAtInWindow(row));
  const rowsBeforeWindow = nonEmptyRows.length - sourceRows.length;
  const allRecords = sourceRows.map(({ row, display }) => mapReviewRow(row, display, now));

  const identityReport = inspectTicketIdentities(allRecords.map((record) => ({ ticketNumber: record.ticketNumber })));
  const duplicates = new Set(identityReport.duplicateTicketNumbers);
  const records = allRecords.filter((record) => {
    const ticket = normalizeTicketNumber(record.ticketNumber);
    return ticket !== null && !duplicates.has(ticket);
  });
  const followupDisplayValuesByTicket = new Map<string, Record<string, string>>();
  const cellDisplayValuesByTicket = new Map<string, Record<string, string>>();
  const cellEditValuesByTicket = new Map<string, Record<string, string | number | boolean | null>>();
  const formulaColumnsByTicket = new Map<string, string[]>();
  for (const { row, display, formulaFlags } of sourceRows) {
    const ticket = normalizeTicketNumber(display[1] ?? '');
    if (!ticket || duplicates.has(ticket)) continue;
    followupDisplayValuesByTicket.set(ticket, Object.fromEntries(
      display.slice(10, 21).map((value, index) => [String.fromCharCode(75 + index), String(value ?? '')]),
    ));
    cellDisplayValuesByTicket.set(ticket, Object.fromEntries(WRITABLE_SHEET_COLUMNS.map((column) => [
      column, String(display[column.charCodeAt(0) - 65] ?? ''),
    ])));
    cellEditValuesByTicket.set(ticket, Object.fromEntries(WRITABLE_SHEET_COLUMNS.map((column) => {
      const value = row[column.charCodeAt(0) - 65];
      const safeValue = value instanceof Date && Number.isFinite(value.getTime()) ? value.toISOString()
        : typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : null;
      return [column, safeValue];
    })));
    formulaColumnsByTicket.set(ticket, WRITABLE_SHEET_COLUMNS.filter((column) =>
      formulaFlags?.[column.charCodeAt(0) - 65] === true));
  }

  const rowsSeen = allRecords.length;
  const phoneColumn = findPhoneColumn(actualHeaders);
  const storePhoneByTicket = new Map<string, string>();
  if (phoneColumn >= 0) {
    payload.displayValues.slice(1).forEach((display) => {
      const ticket = String(display[1] ?? '').trim();
      const phone = String(display[phoneColumn] ?? '').trim();
      if (ticket && phone) storePhoneByTicket.set(ticket, phone);
    });
  }

  return {
    records,
    allRecords,
    duplicateTickets: identityReport.duplicateTicketNumbers,
    missingTicketCount: identityReport.missingTicketCount,
    rowsSeen,
    rowsAccepted: records.length,
    rowsRejected: rowsSeen - records.length,
    rowsBeforeWindow,
    windowStart: REVIEW_WINDOW_START_TEXT,
    syncedAt: now instanceof Date ? now.toISOString() : new Date(now).toISOString(),
    appsScriptWriteEnabled: payload.writeEnabled,
    followupDisplayValuesByTicket,
    cellDisplayValuesByTicket,
    cellEditValuesByTicket,
    formulaColumnsByTicket,
    storePhoneByTicket,
  };
}

function payloadHasUniformWidth(rows: unknown[][]): boolean {
  const width = rows[0]?.length ?? 0;
  return rows.every((row) => Array.isArray(row) && row.length === width);
}

/** Index of the optional merchant-phone column: first extra column (after U) whose header mentions «هاتف» or phone. */
function findPhoneColumn(headers: readonly string[]): number {
  for (let index = SHEET_COLUMN_COUNT; index < headers.length; index += 1) {
    const header = String(headers[index] || '').toLowerCase();
    if (header.includes('هاتف') || header.includes('جوال') || header.includes('phone')) return index;
  }
  return -1;
}

function mapReviewRow(row: unknown[], display: string[], now: string | Date): Review {
  const closedAt = toDateText(row[0], display[0]);
  const ticketNumber = display[1].trim();
  const orderCode = display[2].trim();
  const contactBefore = toDateText(row[9], display[9]);
  const contactedAt = toDateText(row[10], display[10]);
  const followupStatus = text(display[19]) || 'جديد';
  const sla = assessContactSla({ legacyContactBefore: contactBefore, now });

  return {
    ticketNumber,
    orderCode,
    store: text(display[3]),
    category: text(display[4]),
    ticketSubject: text(display[5]),
    supportEmployee: text(display[6]),
    stars: toNumber(row[7], display[7]),
    badReviews30Days: toNumber(row[8], display[8]),
    closedAt,
    contactBefore,
    contactedAt,
    connectionStatus: nullableText(display[11]),
    dissatisfactionReason: nullableText(display[12]),
    responsibleParty: nullableText(display[13]),
    issueOngoing: nullableText(display[14]),
    actionTaken: nullableText(display[15]),
    satisfaction: nullableText(display[16]),
    traderStatus: nullableText(display[17]),
    traderNotes: nullableText(display[18]),
    followupStatus,
    contactedBy: nullableText(display[20]),
    firstSeenAt: null,
    arrivalTimeKnown: false,
    slaState: sla.state,
    // Operational status is derived later from the merchant-wait table (set by staff), not the sheet.
    operationalStatus: followupStatus,
  };
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim();
}

function nullableText(value: unknown): string | null {
  const normalized = text(value);
  return normalized || null;
}

function toDateText(value: unknown, display: string): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return display.trim() || String(value);
  return display.trim() || null;
}

function toNumber(value: unknown, display: string): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const normalized = text(value) || normalizeNumerals(display).replace(/[٬,\s]/g, '').replace('٫', '.');
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeNumerals(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
}
