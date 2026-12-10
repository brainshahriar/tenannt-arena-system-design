// After a crash test: did every confirmed order get processed by the worker?
// Usage: node scripts/check-durability.js      (after scripts/chaos.sh and the Postman run)
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { Redis } from 'ioredis';

const START_FILE = path.join(import.meta.dirname, '..', 'results', '.chaos-start');
const MAX_WAIT_MS = 60_000;

let start;
try {
  start = fs.readFileSync(START_FILE, 'utf8').trim();
  if (Number.isNaN(Date.parse(start))) throw new Error('bad timestamp');
} catch {
  console.error('results/.chaos-start not found or invalid: run bash scripts/chaos.sh first');
  process.exit(2);
}

const db = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
const redis = new Redis(process.env.REDIS_URL);

// Everything still in flight: unpublished outbox rows, queued events, events a worker holds.
async function inFlight() {
  const { rows } = await db.query('select count(*)::int as n from outbox where published_at is null');
  const processingKeys = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', 'events:processing:*', 'COUNT', 100);
    cursor = next;
    processingKeys.push(...keys);
  } while (cursor !== '0');
  let processing = 0;
  for (const key of processingKeys) processing += await redis.llen(key);
  return { outbox: rows[0].n, queued: await redis.llen('events:all'), processing };
}

let exitCode = 0;
try {
  await db.connect();
  console.log(`crash test started at ${start}`);

  // 1. Wait for the pipeline to drain. A big backlog can take a while, so we give up
  //    only after 60 s WITHOUT PROGRESS: a slow drain is "late", not "lost".
  const total = (x) => x.outbox + x.queued + x.processing;
  let f = await inFlight();
  let best = total(f);
  let lastProgress = Date.now();
  while (total(f) > 0 && Date.now() - lastProgress < MAX_WAIT_MS) {
    console.log(`  waiting: ${f.outbox} unpublished in outbox, ${f.queued} queued in Redis, ${f.processing} being processed`);
    await new Promise((r) => setTimeout(r, 2000));
    f = await inFlight();
    if (total(f) < best) {
      best = total(f);
      lastProgress = Date.now();
    }
  }
  console.log(total(f) === 0
    ? '  pipeline drained'
    : `  no progress for 60 s, still in flight: ${f.outbox} outbox, ${f.queued} queued, ${f.processing} processing (are the publisher and worker running?)`);

  // 2. Every confirmed order since the start should have a processed_events row.
  const { rows } = await db.query(
    `select count(*)::int as orders,
            count(p.order_id)::int as processed
       from orders o
       left join processed_events p on p.order_id = o.id
      where o.status = 'confirmed' and o.created_at >= $1::timestamptz`,
    [start],
  );
  const { orders, processed } = rows[0];
  const gap = orders - processed;

  console.log('');
  console.log(`  confirmed orders since start : ${orders}`);
  console.log(`  processed by the worker      : ${processed}`);
  console.log(`  gap                          : ${gap}`);
  console.log('');
  if (orders === 0) {
    console.log('NO ORDERS since the start time - did the Postman run happen after chaos.sh started?');
    exitCode = 1;
  } else if (gap === 0) {
    console.log('OK - nothing lost');
  } else {
    console.log(`LOST ${gap} orders`);
    exitCode = 1;
  }
} catch (err) {
  console.error('check failed:', err.message);
  exitCode = 1;
} finally {
  await db.end();
  redis.disconnect();
}
process.exit(exitCode);
