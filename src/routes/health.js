import { Router } from 'express';

export const healthRouter = Router();

// Liveness check: answers as soon as the process is serving HTTP.
healthRouter.get('/health', (req, res) => {
  res.json({ ok: true });
});
