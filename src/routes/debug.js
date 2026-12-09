import { Router } from 'express';
import { strategy, optimisticStats } from '../inventory/index.js';

export const debugRouter = Router();

// Counters since this API process started. record.js saves them with each run.
debugRouter.get('/debug/metrics', (req, res) => {
  res.json({
    strategy,
    optimisticRetries: optimisticStats.retries,
    optimisticGaveUp: optimisticStats.gaveUp,
  });
});
