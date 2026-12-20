import type { ApiErrorPayload } from '../types';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(message: string, status: number, code = 'request_failed', details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Where the API lives. Empty on the Node/Manus deployment (same origin); set to the Supabase
 * Edge Function URL (e.g. https://<ref>.supabase.co/functions/v1/api) for static hosting.
 */
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/$/, '');
export function apiUrl(path: string): string {
  if (!path.startsWith('/api')) return path;
  // Accept both ".../functions/v1" and ".../functions/v1/api" as the configured base.
  const base = API_BASE.endsWith('/api') ? API_BASE.slice(0, -4) : API_BASE;
  return `${base}${path}`;
}

export async function apiFetch<T>(
  path: string,
  accessToken?: string | null,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`);

  let response: Response;
  const controller = new AbortController();
  const timeoutMs = Number((init as RequestInit & { timeoutMs?: number }).timeoutMs) || 45_000;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    response = await fetch(apiUrl(path), { ...init, headers, credentials: API_BASE ? 'omit' : 'same-origin', signal: init.signal ?? controller.signal });
  } catch (reason) {
    if (controller.signal.aborted) throw new ApiError('الخادم تأخر في الرد؛ أعد المحاولة بعد ثوانٍ.', 408, 'timeout');
    throw new ApiError('تعذر الاتصال بالخادم حالياً.', 0, 'network_error');
  } finally {
    window.clearTimeout(timer);
  }

  const body = await response.json().catch(() => ({})) as ApiErrorPayload & Record<string, unknown>;
  if (!response.ok) {
    throw new ApiError(
      body.error?.message || 'تعذر إكمال الطلب.',
      response.status,
      body.error?.code || 'request_failed',
      body.error?.details,
    );
  }
  return body as T;
}

export function formatArabicDate(value: string | null | undefined, withTime = false): string {
  if (!value) return '—';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat('ar-LY', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}

export function formatNumber(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : new Intl.NumberFormat('ar-LY').format(value);
}
