import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import { ZodError } from 'zod';
import fs from 'node:fs';
import { sql } from 'drizzle-orm';
import { db } from './db/index.js';
import { HttpError } from './lib/errors.js';
import { optionalAuth } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { publicRouter } from './routes/public.js';
import { ordersRouter } from './routes/orders.js';
import { staffRouter } from './routes/staff.js';
import { adminRouter, superRouter } from './routes/admin.js';
import { purchasesRouter } from './routes/purchases.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173', credentials: true }));
  app.use(cookieParser());
  const isRawWebhookPath = (p: string) => {
    const normalized = p.replace(/\/+$/, '');
    return normalized === '/api/payments/upi/webhook' || normalized === '/api/payments/razorpay/webhook';
  };
  app.use((req, res, next) => (isRawWebhookPath(req.path) ? next() : express.json({ limit: '100kb' })(req, res, next)));
  app.use('/uploads', express.static(path.resolve('uploads'), { maxAge: '7d' }));
  app.get('/api/health', async (_req, res) => {
    try { await db.execute(sql`select 1`); res.json({ ok: true, db: true }); }
    catch { res.status(503).json({ ok: false, db: false }); }
  });
  app.use('/api', optionalAuth);
  app.use('/api/auth', authRouter);
  app.use('/api', publicRouter);
  app.use('/api', ordersRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/super', superRouter);
  app.use('/api/purchases', purchasesRouter);
  app.use('/api', staffRouter); // last: applies requireAuth to everything it owns
  // Production: one process serves the built frontend, so the app is same-origin (no CORS, cookies just work).
  const dist = path.resolve(process.env.FRONTEND_DIST || '../frontend/dist');
  if (process.env.NODE_ENV === 'production' && fs.existsSync(dist)) {
    app.use(express.static(dist, { maxAge: '1h', index: false }));
    app.use((req, res, next) => {
      if (req.method === 'GET' && !/^\/(api|uploads|socket\.io)(\/|$)/.test(req.path)) return void res.sendFile(path.join(dist, 'index.html'));
      next();
    });
  }
  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (err instanceof ZodError) return void res.status(400).json({ error: 'Validation failed', code: 'VALIDATION', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof HttpError || err.status) return void res.status(err.status).json({ error: err.message, code: err.code, result: err.collectionResult });
    if (err.type === 'entity.parse.failed') return void res.status(400).json({ error: 'Invalid JSON' });
    console.error(err); res.status(500).json({ error: 'Something went wrong' });
  });
  return app;
}

