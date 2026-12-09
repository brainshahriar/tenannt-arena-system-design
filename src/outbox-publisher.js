// Outbox publisher: a separate long-running process.
// Moves unpublished outbox rows to the Redis list events:all, then marks them published.
// Start/stop with: bash scripts/proc.sh start publisher
import 'dotenv/config';
import pg from 'pg';
import { Redis } from 'ioredis';

const INTERVAL_MS = 200;
const BATCH_SIZE = 100;
const QUEUE = 'events:all';

// Admin connection: the publisher legitimately works across every store's events.
const db = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
const redis = new Redis(process.env.REDIS_URL);

let stopping = false;

// Publishes one batch. Returns how many events were published.
async function publishBatch() {
  await db.query('begin');
  try {
    // FOR UPDATE locks the rows we picked; SKIP LOCKED makes other publishers skip
    // those rows instead of waiting for them. So several publishers can run at once:
    // each grabs a different batch, nobody blocks, and no row goes to two publishers.
    // It turns a plain table into a safe work queue.
    const { rows } = await db.query(
      `select id, store_id, aggregate_id, type, payload, created_at
         from outbox
        where published_at is null
        order by id
        for update skip locked
        limit $1`,
      [BATCH_SIZE],
    );
    if (rows.length === 0) {
      await db.query('commit');
      return 0;
    }

    // One RPUSH for the whole batch. The outbox id travels with the event as eventId,
    // so receivers can recognise an event they have already handled.
    const events = rows.map((r) =>
      JSON.stringify({
        eventId: Number(r.id),
        type: r.type,
        storeId: r.store_id,
        aggregateId: r.aggregate_id,
        createdAt: r.created_at,
        payload: r.payload,
      }),
    );
    await redis.rpush(QUEUE, ...events);

    // If the process crashes HERE (after RPUSH, before COMMIT), the events are already
    // in Redis but the rows are still unpublished: the transaction never committed.
    // On restart they are pushed again. So delivery is AT-LEAST-ONCE, never "lost",
    // but sometimes twice. Receivers must be safe to run twice (Step 9).
    await db.query('update outbox set published_at = now() where id = any($1)', [
      rows.map((r) => r.id),
    ]);
    await db.query('commit');
    return rows.length;
  } catch (err) {
    await db.query('rollback').catch(() => {});
    throw err;
  }
}

async function loop() {
  while (!stopping) {
    let published = 0;
    try {
      published = await publishBatch();
      if (published > 0) console.log(`${new Date().toISOString()} published ${published}`);
    } catch (err) {
      console.error(`${new Date().toISOString()} publish failed, will retry: ${err.message}`);
    }
    // A full batch means more may be waiting: go again at once to drain a backlog.
    // Otherwise wait 200 ms before polling again.
    if (published < BATCH_SIZE && !stopping) {
      await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    }
  }
}

// A broken database connection can't be reused. Exit loudly; nothing is lost because
// unpublished rows stay in the outbox until the publisher is started again.
db.on('error', (err) => {
  console.error(`database connection lost: ${err.message}`);
  process.exit(1);
});

await db.connect();
console.log(`outbox publisher started (pid ${process.pid}), polling every ${INTERVAL_MS} ms -> Redis ${QUEUE}`);

// proc.sh stop sends SIGTERM: finish the current batch, then exit cleanly.
process.on('SIGTERM', () => {
  console.log('SIGTERM received, finishing current batch');
  stopping = true;
});

await loop();
await db.end();
redis.disconnect();
console.log('outbox publisher stopped');
