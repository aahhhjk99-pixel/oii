import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiRouter, runNotificationSweep } from './routes';

const app = express();
const httpServer = createHttpServer(app);
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb', strict: true }));
app.get('/_app/health', (_req, res) => res.status(200).json({ ok: true, service: 'nawras-web' }));
app.get('/manus-routes.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(projectRoot, isProduction ? 'dist/client' : 'public', 'manus-routes.json'));
});
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', apiRouter);
app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'not_found', message: 'المسار المطلوب غير موجود.' } }));

if (isProduction) {
  const clientRoot = path.join(projectRoot, 'dist/client');
  app.use(express.static(clientRoot, { index: false, maxAge: '1h' }));
  app.get(/.*/, (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(clientRoot, 'index.html'));
  });
} else {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({
    configFile: path.join(projectRoot, 'vite.config.ts'),
    server: { middlewareMode: true, hmr: { server: httpServer } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Nawras web listening on 0.0.0.0:${port}`);
});

// Automatic notifications: new tickets from the Sheet, 24h SLA, callbacks, merchant risk.
const NOTIFY_SWEEP_MS = 10 * 60_000;
setTimeout(() => void runNotificationSweep(), 20_000).unref();
setInterval(() => void runNotificationSweep(), NOTIFY_SWEEP_MS).unref();
