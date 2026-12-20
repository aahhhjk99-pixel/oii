import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiApp } from './app';
import { runNotificationArchive, runNotificationSweep, startReviewCacheWarmup } from './routes';

const app = createApiApp();
const httpServer = createHttpServer(app);
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

app.get('/manus-routes.json', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.sendFile(path.join(projectRoot, isProduction ? 'dist/client' : 'public', 'manus-routes.json'));
});

if (isProduction) {
  const clientRoot = path.join(projectRoot, 'dist/client');
  app.use(express.static(clientRoot, {
    index: false,
    setHeaders: (res, filePath) => {
      if (/[.-][a-z0-9]{8,}\.[a-z0-9]+$/i.test(filePath.split(/[\\/]/).pop() || '')) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'public, max-age=86400');
      }
    },
  }));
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

startReviewCacheWarmup();
httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Nawras web listening on 0.0.0.0:${port}`);
});

// Automatic notifications: new tickets from the Sheet, 24h SLA, callbacks, merchant risk.
const NOTIFY_SWEEP_MS = 10 * 60_000;
setTimeout(() => void runNotificationSweep(), 20_000).unref();
setTimeout(() => void runNotificationArchive(), 60_000).unref();
setInterval(() => void runNotificationArchive(), 6 * 3_600_000).unref();
setInterval(() => void runNotificationSweep(), NOTIFY_SWEEP_MS).unref();
