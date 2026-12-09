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

  // One transaction, on one connection: the order and the stock change commit together,
  // or neither does.
  const client = await pool.connect();
  try {
    await client.query('begin');

    // 1. Write the order and its line first. These rows are new, so no other buyer
    //    is waiting on them.
    const { rows: order } = await client.query(
      `insert into orders (store_id, status, total_cents)
       values ($1, 'confirmed', $2)
       returning id`,
      [product.store_id, product.price_cents * item.qty],
    );
    await client.query(
      `insert into order_items (order_id, store_id, product_id, qty, unit_price_cents)
       values ($1, $2, $3, $4, $5)`,
      [order[0].id, product.store_id, product.id, item.qty, product.price_cents],
    );

    // 2. Touch the hot inventory row LAST. Every buyer in a flash sale wants this same
    //    row, and once we lock it, everyone else waits until we COMMIT. Doing it last
    //    means the lock is held only from this UPDATE until the COMMIT right after it,
    //    not while we also insert the order.
    const result = await reserve(client, product.id, item.qty);

    if (!result.ok) {
      await client.query('rollback'); // the order rows above disappear too
      return res.status(409).json({ error: result.reason ?? 'sold_out' });
    }

    await client.query('commit');
    res.status(201).json({ orderId: order[0].id, remaining: result.remaining });
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err; // to the error-handling middleware
  } finally {
    client.release();
  }
});
