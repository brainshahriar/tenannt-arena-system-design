import { Router } from 'express';
import { pool } from '../db.js';

export const ordersRouter = Router();

// Request body: {"items":[{"sku":"FLASH-1","qty":1}]}  (one item per order for now)
function parseItem(body) {
  const items = body?.items;
  if (!Array.isArray(items) || items.length !== 1) return null;
  const { sku, qty } = items[0] ?? {};
  if (typeof sku !== 'string' || !Number.isInteger(qty) || qty < 1) return null;
  return { sku, qty };
}

// INTENTIONALLY BROKEN - lost update race, fixed in Step 6
//
// Read stock -> decide in JavaScript -> write the computed number back.
// No transaction, no locking. Two buyers who both read "5" both write "4":
// two orders are recorded but stock only drops by one (a lost update).
ordersRouter.post('/stores/:slug/orders', async (req, res) => {
  const item = parseItem(req.body);
  if (!item) {
    return res.status(400).json({
      error: 'body must be {"items":[{"sku":"...","qty":<positive integer>}]} with exactly one item',
    });
  }

  // 1. Look up the product by (store slug, sku).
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

  // 2. Read the current stock.
  const { rows: stock } = await pool.query(
    'select available from inventory where product_id = $1',
    [product.id],
  );
  const available = stock[0].available;

  // 3. Not enough left?
  if (available < item.qty) {
    return res.status(409).json({ error: 'sold_out' });
  }

  // 4. Compute the new stock IN JAVASCRIPT (the value read in step 2 may already be stale).
  const newAvailable = available - item.qty;

  // 5. Write the computed number back, overwriting whatever is there now.
  await pool.query(
    'update inventory set available = $1 where product_id = $2',
    [newAvailable, product.id],
  );

  // 6. Record the order and its line item.
  const { rows: order } = await pool.query(
    `insert into orders (store_id, status, total_cents)
     values ($1, 'confirmed', $2)
     returning id`,
    [product.store_id, product.price_cents * item.qty],
  );
  await pool.query(
    `insert into order_items (order_id, store_id, product_id, qty, unit_price_cents)
     values ($1, $2, $3, $4, $5)`,
    [order[0].id, product.store_id, product.id, item.qty, product.price_cents],
  );

  // 7. Done.
  res.status(201).json({ orderId: order[0].id });
});
