import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isValidIsoUtcDateTime, WRITABLE_SHEET_COLUMNS } from '../src/domain/sheet-permissions.ts';

export const NAWRAS_SPREADSHEET_ID = '1bxM1mvxoSVPnGprzkQt4nQKJyG9IGg2sHvLzQ0wiEJQ';
export const NAWRAS_REVIEW_TAB = 'التقييمات السيئة';
export const SHEET_COLUMN_COUNT = 21;
const MAX_CLOCK_SKEW_MS = 120_000;
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const MAX_WRITE_BODY_BYTES = 32 * 1024;
const WEB_APP_PATH = /^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const WRITE_COLUMNS = new Set<string>(WRITABLE_SHEET_COLUMNS);

export type SheetsBridgeErrorCode =
  | 'sheets_not_configured'
  | 'sheets_bridge_unavailable'
  | 'sheets_payload_invalid';

export class SheetsBridgeError extends Error {
  constructor(readonly code: SheetsBridgeErrorCode) {
    super(code);
    this.name = 'SheetsBridgeError';
  }
}

export interface AppsScriptReadPayload {
  ok: true;
  spreadsheetId: string;
  tabName: string;
  values: unknown[][];
  displayValues: string[][];
  /** Per-cell formula-presence metadata only; formula expressions are never exposed. */
  formulaFlags: boolean[][];
  rowsSeen: number;
  writeEnabled: boolean;
}

export interface BridgeConfig {
  endpointUrl: string;
  secret: string;
}

export interface AppsScriptWriteRequest {
  requestId: string;
  ticketNumber: string;
  expectedDisplayValues: Record<string, string>;
  desiredValues: Record<string, string | number | boolean | null>;
}

export type AppsScriptWriteErrorCode =
  | 'duplicate_ticket_number'
  | 'ticket_not_found'
  | 'write_conflict'
  | 'writes_disabled'
  | 'invalid_write_request'
  | 'formula_cell'
  | 'write_failed';

export type AppsScriptWriteResult =
  | {
    ok: true;
    requestId: string;
    ticketNumber: string;
    result: 'applied' | 'already_applied';
    changedColumns: string[];
  }
  | {
    ok: false;
    requestId?: string;
    ticketNumber?: string;
    error: { code: AppsScriptWriteErrorCode };
    currentDisplayValues?: Record<string, string>;
  };

export function isValidAppsScriptEndpoint(endpointUrl: string): boolean {
  try {
    const endpoint = new URL(endpointUrl);
    return endpoint.protocol === 'https:'
      && endpoint.hostname === 'script.google.com'
      && !endpoint.username
      && !endpoint.password
      && !endpoint.search
      && !endpoint.hash
      && WEB_APP_PATH.test(endpoint.pathname);
  } catch {
    return false;
  }
}

export function isValidBridgeSecret(secret: string): boolean {
  const hexSecret = /^[a-fA-F0-9]{64,}$/.test(secret) && new Set(secret.toLowerCase()).size >= 12;
  if (hexSecret) return true;
  if (!/^[\x21-\x7E]{64,}$/.test(secret) || new Set(secret).size < 20) return false;
  const characterClasses = [/[a-z]/.test(secret), /[A-Z]/.test(secret), /\d/.test(secret), /[^A-Za-z0-9]/.test(secret)];
  return characterClasses.filter(Boolean).length >= 3;
}

export function isAppsScriptBridgeConfigured(config: BridgeConfig): boolean {
  return isValidAppsScriptEndpoint(config.endpointUrl) && isValidBridgeSecret(config.secret);
}

export function makeBridgeBodyHash(body: string): string {
  return createHash('sha256').update(body, 'utf8').digest('hex');
}

export function makeBridgeSignature(
  secret: string,
  method: 'GET' | 'POST',
  action: 'reviews' | 'write',
  timestamp: string,
  nonce: string,
  bodyHash?: string,
): string {
  const canonicalParts = ['v1', method, action, timestamp, nonce];
  if (method === 'POST' && action === 'write') {
    if (!bodyHash || !/^[a-f0-9]{64}$/.test(bodyHash)) throw new SheetsBridgeError('sheets_payload_invalid');
    canonicalParts.push(bodyHash);
  }
  const canonical = canonicalParts.join('\n');
  return createHmac('sha256', secret).update(canonical, 'utf8').digest('hex');
}

export function buildSignedReadUrl(
  config: BridgeConfig,
  options: { timestamp?: number; nonce?: string } = {},
): URL {
  if (!isAppsScriptBridgeConfigured(config)) throw new SheetsBridgeError('sheets_not_configured');
  const timestamp = String(options.timestamp ?? Date.now());
  const nonce = options.nonce ?? randomBytes(16).toString('hex');
  if (!/^\d{13}$/.test(timestamp) || !/^[a-f0-9]{32}$/i.test(nonce)) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }

  const endpoint = new URL(config.endpointUrl);
  endpoint.searchParams.set('action', 'reviews');
  endpoint.searchParams.set('ts', timestamp);
  endpoint.searchParams.set('nonce', nonce.toLowerCase());
  endpoint.searchParams.set('sig', makeBridgeSignature(config.secret, 'GET', 'reviews', timestamp, nonce.toLowerCase()));
  return endpoint;
}

export function buildSignedWriteRequest(
  config: BridgeConfig,
  body: AppsScriptWriteRequest,
  options: { timestamp?: number; nonce?: string } = {},
): { url: URL; bodyText: string; signature: string } {
  if (!isAppsScriptBridgeConfigured(config)) throw new SheetsBridgeError('sheets_not_configured');
  validateWriteRequest(body);
  const timestamp = String(options.timestamp ?? Date.now());
  const nonce = options.nonce ?? randomBytes(16).toString('hex');
  if (!/^\d{13}$/.test(timestamp) || !/^[a-f0-9]{32}$/i.test(nonce)) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }

  const bodyText = JSON.stringify(body);
  if (Buffer.byteLength(bodyText, 'utf8') > MAX_WRITE_BODY_BYTES) throw new SheetsBridgeError('sheets_payload_invalid');
  const bodyHash = makeBridgeBodyHash(bodyText);
  const normalizedNonce = nonce.toLowerCase();
  const url = new URL(config.endpointUrl);
  url.searchParams.set('action', 'write');
  url.searchParams.set('ts', timestamp);
  url.searchParams.set('nonce', normalizedNonce);
  const signature = makeBridgeSignature(config.secret, 'POST', 'write', timestamp, normalizedNonce, bodyHash);
  url.searchParams.set('sig', signature);
  return { url, bodyText, signature };
}

export async function readAppsScriptReviewPayload(
  config: BridgeConfig,
  fetcher: typeof fetch = fetch,
  options: { now?: number; nonce?: string; timeoutMs?: number } = {},
): Promise<AppsScriptReadPayload> {
  const signedUrl = buildSignedReadUrl(config, {
    timestamp: options.now ?? Date.now(),
    nonce: options.nonce,
  });

  try {
    const requestInit: RequestInit = {
      method: 'GET',
      redirect: 'manual',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    };

    let response = await fetcher(signedUrl, requestInit);
    if (response.status >= 300 && response.status < 400) {
      const redirectUrl = getGoogleusercontentRedirect(response, signedUrl);
      response = await fetcher(redirectUrl, requestInit);
      if (response.status >= 300 && response.status < 400) throw new SheetsBridgeError('sheets_bridge_unavailable');
    }

    if (!response.ok) throw new SheetsBridgeError('sheets_bridge_unavailable');
    const text = await readTextWithLimit(response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SheetsBridgeError('sheets_payload_invalid');
    }
    if (!isReadPayload(parsed)) throw new SheetsBridgeError('sheets_payload_invalid');
    return parsed;
  } catch (error) {
    if (error instanceof SheetsBridgeError) throw error;
    throw new SheetsBridgeError('sheets_bridge_unavailable');
  }
}

export async function writeAppsScriptCells(
  config: BridgeConfig,
  request: AppsScriptWriteRequest,
  fetcher: typeof fetch = fetch,
  options: { now?: number; nonce?: string; timeoutMs?: number } = {},
): Promise<AppsScriptWriteResult> {
  const signed = buildSignedWriteRequest(config, request, {
    timestamp: options.now ?? Date.now(),
    nonce: options.nonce,
  });

  try {
    const requestInit: RequestInit = {
      method: 'POST',
      redirect: 'manual',
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
      body: signed.bodyText,
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    };
    let response = await fetcher(signed.url, requestInit);
    if (response.status >= 300 && response.status < 400) {
      const redirectUrl = getGoogleusercontentRedirect(response, signed.url);
      // Apps Script may redirect the completed ContentService response. The POST has already
      // been sent once; retrieve only that response by GET to avoid replaying the mutation.
      response = await fetcher(redirectUrl, {
        method: 'GET', redirect: 'manual', cache: 'no-store',
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
      if (response.status >= 300 && response.status < 400) throw new SheetsBridgeError('sheets_bridge_unavailable');
    }
    if (!response.ok) throw new SheetsBridgeError('sheets_bridge_unavailable');
    const text = await readTextWithLimit(response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new SheetsBridgeError('sheets_payload_invalid');
    }
    if (!isWriteResult(parsed, request)) throw new SheetsBridgeError('sheets_payload_invalid');
    return parsed;
  } catch (error) {
    if (error instanceof SheetsBridgeError) throw error;
    throw new SheetsBridgeError('sheets_bridge_unavailable');
  }
}

function validateWriteRequest(request: AppsScriptWriteRequest): void {
  if (!request || typeof request !== 'object'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.requestId)
    || typeof request.ticketNumber !== 'string'
    || !request.ticketNumber.trim()
    || request.ticketNumber.trim().length > 128
    || !isStringValueMap(request.expectedDisplayValues)
    || !isWriteValueMap(request.desiredValues)) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }
  const expectedKeys = Object.keys(request.expectedDisplayValues).sort();
  const desiredKeys = Object.keys(request.desiredValues).sort();
  if (expectedKeys.length === 0 || expectedKeys.length !== desiredKeys.length
    || expectedKeys.some((key, index) => !WRITE_COLUMNS.has(key) || key !== desiredKeys[index])) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }
  if (Object.values(request.expectedDisplayValues).some((value) => value.length > 3000)) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }
  if (Object.entries(request.desiredValues).some(([column, value]) => {
    if (typeof value === 'string' && value.length > 3000) return true;
    if (typeof value === 'string' && /^\s*=/.test(value)) return true;
    if (column === 'K' && value !== null && value !== ''
      && (typeof value !== 'string' || !isValidIsoUtcDateTime(value))) return true;
    if ((column === 'A' || column === 'J') && value !== null
      && (typeof value !== 'string' || !isValidIsoUtcDateTime(value))) return true;
    if (column === 'H' && value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 5)) return true;
    if (column === 'I' && value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1_000_000_000)) return true;
    if (!['H', 'I'].includes(column) && value !== null && typeof value !== 'string') return true;
    return false;
  })) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }
}

function isStringValueMap(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === 'string');
}

function isWriteValueMap(value: unknown): value is Record<string, string | number | boolean | null> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((item) => item === null || ['string', 'number', 'boolean'].includes(typeof item)
    && (typeof item !== 'number' || Number.isFinite(item)));
}

function getGoogleusercontentRedirect(response: Response, base: URL): URL {
  const location = response.headers.get('location');
  if (!location) throw new SheetsBridgeError('sheets_bridge_unavailable');
  const redirectUrl = new URL(location, base);
  if (redirectUrl.protocol !== 'https:' || redirectUrl.hostname !== 'script.googleusercontent.com'
    || redirectUrl.username || redirectUrl.password) {
    throw new SheetsBridgeError('sheets_bridge_unavailable');
  }
  return redirectUrl;
}

function isReadPayload(value: unknown): value is AppsScriptReadPayload {
  if (!value || typeof value !== 'object') return false;
  const payload = value as Partial<AppsScriptReadPayload>;
  if (payload.ok !== true
    || payload.spreadsheetId !== NAWRAS_SPREADSHEET_ID
    || payload.tabName !== NAWRAS_REVIEW_TAB
    || typeof payload.writeEnabled !== 'boolean'
    || !Array.isArray(payload.values)
    || !Array.isArray(payload.displayValues)
    || !Array.isArray(payload.formulaFlags)
    || payload.values.length !== payload.displayValues.length
    || payload.values.length !== payload.formulaFlags.length
    || !Number.isInteger(payload.rowsSeen)
    || (payload.rowsSeen ?? -1) < 0) return false;

  return payload.values.every((row, index) => Array.isArray(row)
    && row.length === SHEET_COLUMN_COUNT
    && Array.isArray(payload.displayValues?.[index])
    && payload.displayValues[index]?.length === SHEET_COLUMN_COUNT
    && Array.isArray(payload.formulaFlags?.[index])
    && payload.formulaFlags[index]?.length === SHEET_COLUMN_COUNT
    && payload.formulaFlags[index]?.every((flag) => typeof flag === 'boolean'));
}

function isWriteResult(value: unknown, request: AppsScriptWriteRequest): value is AppsScriptWriteResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<AppsScriptWriteResult>;
  if (result.ok === true) {
    const success = result as Extract<AppsScriptWriteResult, { ok: true }>;
    return success.requestId === request.requestId
      && success.ticketNumber === request.ticketNumber
      && (success.result === 'applied' || success.result === 'already_applied')
      && Array.isArray(success.changedColumns)
      && success.changedColumns.every((column) => WRITE_COLUMNS.has(column)
        && Object.hasOwn(request.desiredValues, column));
  }
  if (result.ok !== false || !result.error || typeof result.error !== 'object') return false;
  const failure = result as Extract<AppsScriptWriteResult, { ok: false }>;
  const knownCodes: AppsScriptWriteErrorCode[] = [
    'duplicate_ticket_number', 'ticket_not_found', 'write_conflict', 'writes_disabled', 'invalid_write_request', 'formula_cell', 'write_failed',
  ];
  return (failure.requestId === undefined || failure.requestId === request.requestId)
    && (failure.ticketNumber === undefined || failure.ticketNumber === request.ticketNumber)
    && knownCodes.includes(failure.error.code)
    && (failure.currentDisplayValues === undefined || (
      !!failure.currentDisplayValues
      && Object.entries(failure.currentDisplayValues).every(([column, current]) =>
        WRITE_COLUMNS.has(column) && Object.hasOwn(request.desiredValues, column) && typeof current === 'string')
    ));
}

async function readTextWithLimit(response: Response): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    throw new SheetsBridgeError('sheets_payload_invalid');
  }
  if (!response.body) return response.text();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new SheetsBridgeError('sheets_payload_invalid');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
