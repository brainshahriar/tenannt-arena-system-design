// Picks the stock-reservation strategy from INVENTORY_STRATEGY (default: atomic).
// Every strategy exports reserve(client, productId, qty) -> { ok, remaining }
// and runs inside a transaction the route has already opened.
import 'dotenv/config';
import * as pessimistic from './pessimistic.js';
import * as atomic from './atomic.js';
import * as optimistic from './optimistic.js';

const strategies = { pessimistic, atomic, optimistic };

export const strategy = process.env.INVENTORY_STRATEGY || 'atomic';
if (!strategies[strategy]) {
  throw new Error(
    `INVENTORY_STRATEGY must be one of ${Object.keys(strategies).join(', ')}; got "${strategy}"`,
  );
}

export const reserve = strategies[strategy].reserve;
export const optimisticStats = optimistic.stats;
