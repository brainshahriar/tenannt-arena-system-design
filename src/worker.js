// Worker: a separate long-running process that handles OrderPlaced events.
// Reliable-queue pattern: an event is MOVED into this worker's own processing list,
// and removed from there only after its work is done.
// Start/stop with: bash scripts/proc.sh start worker      (WORKER_ID=w2 for a second one)
import 'dotenv/config';
import pg from 'pg';
import { Redis } from 'ioredis';

const WORKER_ID = process.env.WORKER_ID || 'w1';
const QUEUE = 'events:all';
const PROCESSING = `events:processing:${WORKER_ID}`;
const DEAD = 'events:dead';
const BLOCK_SECONDS = 5;   // how long BLMOVE waits for an event before looping
const BATCH_SIZE = 100;    // events taken per round
const WORK_MS = 50;        // simulated work per event (payment call, email, ...)

const db = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
const redis = new Redis(process.env.REDIS_URL);

let stopping = false;
let waitingForEvents = false;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();

// Handles a batch of raw events that are ALREADY in our processing list.
async function handle(rawEvents) {
  const orderIds = [];
  for (const raw of rawEvents) {
    let orderId;
    try {
      const event = JSON.parse(raw);
      orderId = event.payload?.orderId ?? event.aggregateId;
    } catch {
      orderId = undefined;
    }
    if (!orderId) {
      // A broken message can never succeed. Park it in a dead-letter list for a
      // human to inspect, instead of retrying it forever.
      console.error(`${now()} unreadable event moved to ${DEAD}: ${raw.slice(0, 200)}`);
      await redis.multi().rpush(DEAD, raw).lrem(PROCESSING, 1, raw).exec();
      continue;
    }
    orderIds.push({ raw, orderId });
  }
  if (orderIds.length === 0) return;

  // Simulated work. The events in a batch are independent, so their work runs in
  // parallel: the whole batch takes about WORK_MS, not WORK_MS per event.
  await Promise.all(orderIds.map(() => sleep(WORK_MS)));

  // Record each order as processed. ON CONFLICT DO NOTHING is what makes a repeat
  // delivery harmless: the outbox publisher can send the same event twice
  // (at-least-once), and this worker re-handles its processing list after a crash.
  // The second time, order_id already exists, so nothing happens: the receiver is
  // idempotent, the same idea as the Idempotency-Key in Step 7.
  const { rowCount } = await db.query(
    `insert into processed_events (order_id)
     select unnest($1::uuid[])
     on conflict (order_id) do nothing`,
    [orderIds.map((e) => e.orderId)],
  );

  // Only now, with the work done and recorded, remove the events from our list.
  const pipeline = redis.pipeline();
  for (const { raw } of orderIds) pipeline.lrem(PROCESSING, 1, raw);
  await pipeline.exec();

  const repeats = orderIds.length - rowCount;
  console.log(
    `${now()} processed ${orderIds.length}` + (repeats ? ` (${repeats} repeat deliveries ignored)` : ''),
  );
}

// Takes the next batch from events:all into our processing list.
//
// BLMOVE, not BLPOP: BLPOP REMOVES the event from Redis and hands it to us. If we then
// crash mid-work, the event exists nowhere any more: lost, the same dual-write loss the
// outbox fixed, just one step later. BLMOVE atomically MOVES it into our own processing
// list instead. It stays in Redis until we LREM it after the work is done, so after a
// crash it is still there, and recover() finishes it on restart.
async function takeBatch() {
  waitingForEvents = true;
  const first = await redis.blmove(QUEUE, PROCESSING, 'LEFT', 'RIGHT', BLOCK_SECONDS);
  waitingForEvents = false;
  if (first === null) return [];
  const batch = [first];
  while (batch.length < BATCH_SIZE) {
    const next = await redis.lmove(QUEUE, PROCESSING, 'LEFT', 'RIGHT'); // non-blocking
    if (next === null) break;
    batch.push(next);
  }
  return batch;
}

// Finishes whatever is left in our processing list: events we took but didn't finish
// before a crash (or before an error).
async function recover() {
  const leftover = await redis.lrange(PROCESSING, 0, -1);
  if (leftover.length === 0) return;
  console.log(`${now()} recovering ${leftover.length} unfinished event(s) from ${PROCESSING}`);
  for (let i = 0; i < leftover.length; i += BATCH_SIZE) {
    await handle(leftover.slice(i, i + BATCH_SIZE));
  }
}

async function loop() {
  await recover();
  while (!stopping) {
    try {
      const batch = await takeBatch();
      if (batch.length > 0) await handle(batch);
    } catch (err) {
      if (stopping) break;
      // Anything we took is still in our processing list. Wait, then finish it.
      console.error(`${now()} error, will retry: ${err.message}`);
      await sleep(1000);
      await recover().catch((e) => console.error(`${now()} recover failed: ${e.message}`));
    }
  }
}

db.on('error', (err) => {
  // Nothing is lost: unfinished events stay in our processing list until restart.
  console.error(`${now()} database connection lost: ${err.message}`);
  process.exit(1);
});

// proc.sh stop sends SIGTERM. Finish the current batch, then exit. If we are only
// waiting inside BLMOVE, drop the connection so we don't wait up to 5 s: nothing is
// in our hands at that moment, so nothing can be lost.
process.on('SIGTERM', () => {
  console.log(`${now()} SIGTERM received, stopping`);
  stopping = true;
  if (waitingForEvents) redis.disconnect();
});

await db.connect();
console.log(`${now()} worker ${WORKER_ID} started (pid ${process.pid}), ${QUEUE} -> ${PROCESSING}`);
await loop();
await db.end();
redis.disconnect();
console.log(`${now()} worker ${WORKER_ID} stopped`);
