// Puts FLASH-1 back to 100 units (or --stock=N) and deletes its orders,
// so every experiment starts the same. Writes the starting stock to results/.last-reset.
// Usage: npm run reset            npm run reset -- --stock=500
import fs from 'node:fs';
import { adminClient, flashProductId, FLASH_SKU, LAST_RESET_FILE } from './lib/flash.js';

const arg = process.argv.find((a) => a.startsWith('--stock='));
const stock = arg ? Number(arg.split('=')[1]) : 100;
if (!Number.isInteger(stock) || stock < 0) {
  console.error('--stock must be a whole number, 0 or more');
  process.exit(2);
}

const client = adminClient();
try {
  await client.connect();
  const productId = await flashProductId(client);

  await client.query('begin');
  // Delete FLASH-1's order lines, the orders those lines belonged to, and those
  // orders' outbox events and processed_events rows (so nothing refers to a deleted order).
  const { rows: deleted } = await client.query(
    `with items as (
       delete from order_items where product_id = $1 returning order_id
     ),
     events as (
       delete from outbox where aggregate_id in (select order_id from items)
     ),
     processed as (
       delete from processed_events where order_id in (select order_id from items)
     )
     delete from orders where id in (select order_id from items)
     returning id`,
    [productId],
  );
  const ordersDeleted = deleted.length;
  await client.query(
    'update inventory set available = $1, version = 0 where product_id = $2',
    [stock, productId],
  );
  await client.query('commit');

  fs.writeFileSync(LAST_RESET_FILE, JSON.stringify({ stock, at: new Date().toISOString() }) + '\n');
  console.log(`reset ${FLASH_SKU}: stock = ${stock}, deleted ${ordersDeleted} order(s)`);
} catch (err) {
  await client.query('rollback').catch(() => {});
  console.error('reset failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
