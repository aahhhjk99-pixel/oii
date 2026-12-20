// Supabase Edge Function entrypoint for the Nawras API.
// Mirrors server/app.ts (the Node server) so both deployments share one codebase.
// Built from ../_shared by `node scripts/sync-edge.mjs`.
import { Buffer as NodeBuffer } from 'node:buffer';
// Express and other npm modules expect the Node Buffer global, which the Edge runtime does not define.
(globalThis as Record<string, unknown>).Buffer ||= NodeBuffer;
import { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import type { RUNTIME_ENV as RuntimeEnvType } from './_shared/server/config.ts';

const SUPABASE_URL = (Deno.env.get('SUPABASE_URL') || 'https://oqveornzaibizvsxhkqb.supabase.co').replace(/\/$/, '');
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';

const RUNTIME_SECRET_NAMES = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'NAWRAS_BOOTSTRAP_TOKEN', 'GOOGLE_APPS_SCRIPT_URL', 'NAWRAS_CRON_SECRET'];
(globalThis as Record<string, unknown>).__NAWRAS_RUNTIME_ENV = {};
const runtimeEnv = (globalThis as Record<string, unknown>).__NAWRAS_RUNTIME_ENV as typeof RuntimeEnvType;
/** Runtime secrets (Sheets HMAC, bootstrap token, ...) kept in a service-role-only table. */
let secretsLoaded = 0;
async function loadRuntimeSecrets(force = false) {
  if (!force && Date.now() - secretsLoaded < 5 * 60_000) return;
  secretsLoaded = Date.now();
  if (!SERVICE_KEY) return;
  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/server_secrets?select=name,value`, {
      headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    });
    if (!response.ok) return;
    for (const row of await response.json() as Array<{ name: string; value: string }>) {
      if (row?.name && typeof row.value === 'string') runtimeEnv[row.name] = row.value;
    }
    for (const name of RUNTIME_SECRET_NAMES) {
      const value = Deno.env.get(name);
      if (value && !runtimeEnv[name]) runtimeEnv[name] = value;
    }
  } catch { /* keep previous values */ }
}
await loadRuntimeSecrets();

// The app modules read config at import time, so they are imported only after secrets load.
const { RUNTIME_ENV } = await import('./_shared/server/config.ts');
for (const [name, value] of Object.entries(runtimeEnv)) RUNTIME_ENV[name] = value;
const { createApiApp } = await import('./_shared/server/app.ts');
const { readReviewsFromAppsScript, runNotificationArchive, runNotificationSweep, startReviewCacheWarmup } = await import('./_shared/server/routes.ts');

const app = createApiApp();
// Instance-local warm cache; the shared Postgres snapshot covers cold starts.
startReviewCacheWarmup();

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const ALLOWED_ORIGINS = new Set([
  'https://aahhhjk99-pixel.github.io',
  'http://localhost:3000',
  'http://localhost:5173',
  ...(Deno.env.get('ALLOWED_ORIGINS') || '').split(',').map((value) => value.trim()).filter(Boolean),
]);
function corsHeaders(origin: string | null): Record<string, string> {
  const allow = origin && (ALLOWED_ORIGINS.has(origin) || origin.endsWith('.manus.space')) ? origin : null;
  return {
    'Access-Control-Allow-Origin': allow || 'https://aahhhjk99-pixel.github.io',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'authorization,content-type,accept,x-cron-secret',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

type NodeRes = ServerResponse & { __chunks: Buffer[]; __done: Promise<void> };

/** Runs the Express app for one web-standard request without a listening socket. */
async function handleExpress(req: Request, innerPath: string, cors: Record<string, string>): Promise<Response> {
  const socket = new PassThrough();
  const incoming = new IncomingMessage(socket as never);
  incoming.method = req.method;
  incoming.url = innerPath;
  const headers: Record<string, string> = {};
  req.headers.forEach((value, key) => { headers[key] = value; });
  incoming.headers = headers;
  incoming.rawHeaders = Object.entries(headers).flat();

  const res = new ServerResponse(incoming) as NodeRes;
  (res as unknown as { socket: unknown }).socket = socket;
  (res as unknown as { connection: unknown }).connection = socket;
  res.__chunks = [];
  let finish: () => void = () => {};
  res.__done = new Promise<void>((resolve) => { finish = resolve; });
  const write = (chunk: unknown) => { if (chunk && typeof chunk !== 'function') res.__chunks.push(Buffer.from(chunk as never)); return true; };
  const end = (chunk?: unknown, encoding?: unknown, callback?: unknown) => {
    const done = [chunk, encoding, callback].find((value) => typeof value === 'function') as (() => void) | undefined;
    write(chunk);
    done?.();
    finish();
    return res;
  };
  (res as unknown as { write: typeof write }).write = write;
  (res as unknown as { end: typeof end }).end = end;

  app(incoming as never, res as never);
  const body = req.method === 'GET' || req.method === 'HEAD' ? null : Buffer.from(await req.arrayBuffer());
  incoming.push(body as never);
  incoming.push(null as never);

  let timer: number | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 140_000); });
  try {
    await Promise.race([res.__done, timeout]);
  } finally { clearTimeout(timer); }

  const outHeaders = new Headers(cors);
  for (const [key, value] of Object.entries(res.getHeaders())) {
    if (key.toLowerCase().startsWith('access-control-')) continue;
    outHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value ?? ''));
  }
  const status = res.statusCode;
  return new Response(status === 204 || status === 304 ? null : Buffer.concat(res.__chunks), { status, headers: outHeaders });
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  const cors = corsHeaders(origin);
  const url = new URL(req.url);

  // Scheduled job: automatic notifications + archive (replaces the Node setInterval loops).
  if (url.pathname.endsWith('/_cron')) {
    await loadRuntimeSecrets();
    const cronSecret = RUNTIME_ENV.NAWRAS_CRON_SECRET || SERVICE_KEY;
    if (req.method !== 'POST' || !safeEqual(req.headers.get('x-cron-secret') || '', cronSecret)) {
      return new Response(JSON.stringify({ error: 'forbidden' }), { status: 403, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
    try {
      // Refresh the shared Sheets snapshot so cold instances answer instantly.
      await readReviewsFromAppsScript({ forceRefresh: true }).catch(() => undefined);
      const archived = await runNotificationArchive();
      await runNotificationSweep();
      return new Response(JSON.stringify({ ok: true, archived }), { headers: { ...cors, 'Content-Type': 'application/json' } });
    } catch (error) {
      return new Response(JSON.stringify({ ok: false, error: String((error as Error)?.message || error) }), { status: 500, headers: { ...cors, 'Content-Type': 'application/json' } });
    }
  }

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  await loadRuntimeSecrets();

  const match = url.pathname.match(/^\/(?:functions\/v1\/)?api(?:\/(.*))?$/);
  const inner = match ? `/api${match[1] ? `/${match[1]}` : ''}` : url.pathname;
  try {
    return await handleExpress(req, inner + url.search, cors);
  } catch (error) {
    return new Response(JSON.stringify({ error: { code: 'edge_failure', message: 'تعذر تنفيذ الطلب حالياً.' } }), {
      status: 503, headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }
});
