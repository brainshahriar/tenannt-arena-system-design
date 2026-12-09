// Shared by reset.js, check.js and record.js: the flash-sale product and its numbers.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';

export const FLASH_STORE = 'store-0001';
export const FLASH_SKU = 'FLASH-1';
export const LAST_RESET_FILE = path.join(import.meta.dirname, '..', '..', 'results', '.last-reset');

export function adminClient() {
  return new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
}

export async function flashProductId(client) {
  const { rows } = await client.query(
    `select p.id from products p join stores s on s.id = p.store_id
      where s.slug = $1 and p.sku = $2`,
    [FLASH_STORE, FLASH_SKU],
  );
  if (rows.length === 0) throw new Error(`${FLASH_SKU} not found in ${FLASH_STORE}; run npm run db:seed`);
  return rows[0].id;
}

// Starting stock written by reset.js. Falls back to 100 (the seed value).
export function readStartingStock() {
  try {
    return { stock: JSON.parse(fs.readFileSync(LAST_RESET_FILE, 'utf8')).stock, fromFile: true };
  } catch {
    return { stock: 100, fromFile: false };
  }
}

// What actually happened in the database for FLASH-1.
export async function flashStats(client) {
  const productId = await flashProductId(client);
  const { rows } = await client.query(
    `select
       (select available from inventory where product_id = $1)            as stock_left,
       (select count(distinct order_id) from order_items where product_id = $1) as orders,
       (select coalesce(sum(qty), 0) from order_items where product_id = $1)    as units_sold`,
    [productId],
  );
  const start = readStartingStock();
  const stockLeft = Number(rows[0].stock_left);
  const orders = Number(rows[0].orders);
  const unitsSold = Number(rows[0].units_sold);
  return {
    startStock: start.stock,
    startFromFile: start.fromFile,
    stockLeft,
    orders,
    unitsSold,
    oversold: Math.max(0, unitsSold - start.stock),
    // Every sale should take exactly one unit out of stock, so this should be 0.
    // When it isn't, that many decrements were overwritten: lost updates.
    lostUpdates: stockLeft - (start.stock - unitsSold),
  };
}
