import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { pool } from '../db.js';
import { reserve } from '../inventory/index.js';

export const ordersRouter = Router();

// Request body: {"items":[{"sku":"FLASH-1","qty":1}]}  (one item per order for now)
function parseItem(body) {
  const items = body?.items;
  if (!Array.isArray(items) || items.length !== 1) return null;
  const { sku, qty } = items[0] ?? {};
  if (typeof sku !== 'string' || !Number.isInteger(qty) || qty < 1) return null;
  return { sku, qty };
}

ordersRouter.post('/stores/:slug/orders', async (req, res) => {
  // The client generates one key per purchase and sends the SAME key on every retry.
  const idempotencyKey = req.get('Idempotency-Key')?.trim();
  if (!idempotencyKey) {
    return res.status(400).json({ error: 'idempotency_key_required' });
  }
  if (idempotencyKey.length > 255) {
    return res.status(400).json({ error: 'idempotency_key_too_long' });
  }

  const item = parseItem(req.body);
  if (!item) {
    return res.status(400).json({
      error: 'body must be {"items":[{"sku":"...","qty":<positive integer>}]} with exactly one item',
    });
  }

  // Look up the product before opening the transaction, to keep the transaction short.
  const { rows: found } = await pool.query(
    `select p.id, p.store_id, p.price_cents
       from products p
       join stores s on s.id = p.store_id
      where s.slug = $1 and p.sku = $2`,
    [req.params.slug, item.sku],
  );
  if (found.length === 0) {
    return res.status(404).json({ error: 'product not found' });
  }
  const product = found[0];

  // The order id is generated here, so the response body is known before the insert
  // and is saved by the INSERT itself. No extra UPDATE is needed after the stock is
  // reserved, so the hot-row lock is held no longer than in Step 6.
  const orderId = randomUUID();
  const responseBody = { orderId };

  // One transaction, on one connection: the order and the stock change commit together,
  // or neither does.
  const client = await pool.connect();
  try {
    await client.query('begin');

    // 1. Claim the idempotency key by inserting the order.
    //
    //    There is deliberately NO "SELECT ... WHERE idempotency_key = $1" first.
    //    SELECT-then-INSERT is itself a race: two requests with the same key can both
    //    see "not found" and both insert, making a duplicate order. The unique index
    //    orders_store_idempotency is what makes this safe: the database lets only
    //    one row per (store_id, idempotency_key) exist, no matter the timing.
    //
    //    If a concurrent request with the same key has already inserted but not yet
    //    committed, this INSERT WAITS on the unique index until that transaction ends:
    //      - it commits     -> conflict, DO NOTHING, zero rows: we replay its response
    //      - it rolls back  -> (e.g. sold out) the key is free again, our insert succeeds
    const { rows: inserted } = await client.query(
      `insert into orders (id, store_id, idempotency_key, status, total_cents, response_body)
       values ($1, $2, $3, 'confirmed', $4, $5)
       on conflict (store_id, idempotency_key) do nothing
       returning id`,
      [orderId, product.store_id, idempotencyKey, product.price_cents * item.qty, responseBody],
    );

    if (inserted.length === 0) {
      // 2a. This key already produced an order: return exactly what that request got.
      await client.query('rollback');
      const { rows: existing } = await client.query(
        'select response_body from orders where store_id = $1 and idempotency_key = $2',
        [product.store_id, idempotencyKey],
      );
      if (existing.length === 0) {
        // Only possible if the order was deleted in between (e.g. npm run reset).
        return res.status(409).json({ error: 'idempotency_conflict_retry' });
      }
      res.set('Idempotent-Replay', 'true');
      return res.status(200).json(existing[0].response_body);
    }

    // 2b. First time we see this key: add the order line.
    await client.query(
      `insert into order_items (order_id, store_id, product_id, qty, unit_price_cents)
       values ($1, $2, $3, $4, $5)`,
      [orderId, product.store_id, product.id, item.qty, product.price_cents],
    );

    // 3. Record the "OrderPlaced" event in the outbox, in THIS transaction.
    //    The order and its event are saved together or not at all: no order without
    //    an event, no event for an order that was rolled back (e.g. sold out).
    //    This handler never publishes to Redis itself. Writing to Postgres and Redis
    //    can't be atomic (the dual-write problem): a crash between the two would leave
    //    an order whose event was never sent. src/outbox-publisher.js moves outbox rows
    //    to Redis afterwards. Replays (2a above) return before this, so they add no event.
    await client.query(
      `insert into outbox (store_id, aggregate_id, type, payload)
       values ($1, $2, 'OrderPlaced', $3)`,
      [
        product.store_id,
        orderId,
        {
          orderId,
          storeSlug: req.params.slug,
          items: [{ sku: item.sku, qty: item.qty, unitPriceCents: product.price_cents }],
        },
      ],
    );

    // 4. Touch the hot inventory row LAST. Every buyer in a flash sale wants this same
    //    row, and once we lock it, everyone else waits until we COMMIT. Doing it last
    //    means the lock is held only from this UPDATE until the COMMIT right after it,
    //    not while we also insert the order.
    const result = await reserve(client, product.id, item.qty);

    if (!result.ok) {
      // Sold out is NOT stored: the rollback removes the order and frees the key,
      // so a retry with the same key checks the stock again.
      await client.query('rollback');
      return res.status(409).json({ error: result.reason ?? 'sold_out' });
    }

    await client.query('commit');
    res.status(201).json(responseBody);
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err; // to the error-handling middleware
  } finally {
    client.release();
  }
});
