import { Router } from 'express';
import { pool } from '../db.js';

export const productsRouter = Router();

// GET /stores/:slug/products -> the store's products with current stock.
productsRouter.get('/stores/:slug/products', async (req, res) => {
  const { rows: stores } = await pool.query(
    'select id, slug, name from stores where slug = $1',
    [req.params.slug],
  );
  if (stores.length === 0) {
    return res.status(404).json({ error: 'store not found' });
  }
  const store = stores[0];

  const { rows: products } = await pool.query(
    `select p.id, p.sku, p.name, p.price_cents, i.available
       from products p
       join inventory i on i.product_id = p.id
      where p.store_id = $1
      order by p.sku`,
    [store.id],
  );

  res.json({ store: { slug: store.slug, name: store.name }, products });
});
