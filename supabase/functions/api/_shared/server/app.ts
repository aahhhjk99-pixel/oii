import express, { type Express } from 'express';
import { createHash } from 'node:crypto';
import { apiRouter } from './routes.ts';

/**
 * Builds the shared /api Express application used by both the Node server (server/index.ts)
 * and the Supabase Edge Function (supabase/functions/api). Keep it free of Node server APIs.
 */
export function createApiApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb', strict: true }));
  app.get('/_app/health', (_req, res) => res.status(200).json({ ok: true, service: 'nawras-web' }));
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  /** Tiny in-memory cache for GET reads: instant back/forward navigation; cleared by any write. */
  const READ_FRESH_MS = 8_000;
  const READ_CACHE_MAX_BYTES = 40 * 1024 * 1024;
  const READ_CACHE_MAX_ENTRIES = 500;
  const readCache = new Map<string, { at: number; body: Buffer; type: string }>();
  let readCacheBytes = 0;
  function readCacheSet(key: string, entry: { at: number; body: Buffer; type: string }) {
    const existing = readCache.get(key);
    if (existing) { readCacheBytes -= existing.body.length; readCache.delete(key); }
    readCache.set(key, entry);
    readCacheBytes += entry.body.length;
    // Evict oldest entries until within limits (Map keeps insertion order).
    for (const [oldKey, oldEntry] of readCache) {
      if (readCache.size <= READ_CACHE_MAX_ENTRIES && readCacheBytes <= READ_CACHE_MAX_BYTES) break;
      readCache.delete(oldKey);
      readCacheBytes -= oldEntry.body.length;
    }
  }
  function readCacheClear() {
    if (readCache.size) readCache.clear();
    readCacheBytes = 0;
  }
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET') { readCacheClear(); return next(); }
    const token = (req.headers.authorization || '').slice(7);
    if (!token) return next();
    const key = `${createHash('sha256').update(token).digest('hex').slice(0, 24)}|${req.originalUrl}`;
    const hit = readCache.get(key);
    if (hit && Date.now() - hit.at < READ_FRESH_MS) {
      res.setHeader('X-Cache', 'hit');
      return res.type(hit.type).send(hit.body);
    }
    const originalJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode === 200) {
        const buffer = Buffer.from(JSON.stringify(body));
        if (buffer.length < 4_000_000) {
          readCacheSet(key, { at: Date.now(), body: buffer, type: 'application/json; charset=utf-8' });
        }
      }
      return originalJson(body);
    }) as typeof res.json;
    return next();
  });
  app.use('/api', apiRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'المسار المطلوب غير موجود.' } }));
  return app;
}
