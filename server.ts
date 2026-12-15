import 'dotenv/config';
import http from 'http';
import path from 'path';
import fs from 'fs';
import express from 'express';
import rateLimit from 'express-rate-limit';
import { checkDbHealth, initDatabase } from './src/db/index.ts';
import { ensureEnvAdminSeeded } from './src/server/auth.ts';
import { initSocketServer } from './src/server/socket.ts';
import { playerRouter } from './src/server/routes/playerRoutes.ts';
import { adminRouter } from './src/server/routes/adminRoutes.ts';

async function startServer() {
  await initDatabase();
  await ensureEnvAdminSeeded();

  const app = express();
  app.set('trust proxy', 1);

  app.use(express.json({ limit: '5mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
  });

  const authLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.get('/api/health', async (_req, res) => {
    const db = await checkDbHealth();
    res.status(db.ok ? 200 : 503).json({
      status: db.ok ? 'ok' : 'degraded',
      database: db.driver,
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authLimiter);
  app.use('/api/admin/auth', authLimiter);
  app.use('/api', apiLimiter);

  app.use('/api', playerRouter);
  app.use('/api/admin', adminRouter);

  const httpServer = http.createServer(app);
  initSocketServer(httpServer);

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
        next();
        return;
      }
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Frontend build not found.');
      }
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`EthioLudo Arena server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup failure:', err);
  process.exit(1);
});
