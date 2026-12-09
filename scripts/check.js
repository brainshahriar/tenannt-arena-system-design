// Counts what actually happened to FLASH-1 in the database.
// Usage: npm run check
//        node scripts/check.js --key=dup-test-1   (also: orders made with that idempotency key)
import { adminClient, flashStats, FLASH_SKU, FLASH_STORE } from './lib/flash.js';

const keyArg = process.argv.find((a) => a.startsWith('--key='));
const key = keyArg?.slice('--key='.length);
if (keyArg && !key) {
  console.error('usage: node scripts/check.js --key=<idempotency key>');
  process.exit(2);
}

const client = adminClient();
try {
  await client.connect();
  const s = await flashStats(client);

  console.log(`${FLASH_SKU} results`);
  console.log(`  starting stock : ${s.startStock}${s.startFromFile ? '' : '  (no results/.last-reset, assuming 100: run npm run reset first)'}`);
  console.log(`  current stock  : ${s.stockLeft}`);
  console.log(`  orders         : ${s.orders}`);
  console.log(`  units sold     : ${s.unitsSold}`);
  console.log(`  lost updates   : ${s.lostUpdates}   (stock should be ${s.startStock} - ${s.unitsSold} = ${s.startStock - s.unitsSold})`);
  console.log(`  oversold       : ${s.oversold}`);
  console.log('');
  console.log(s.oversold > 0 ? `OVERSOLD by ${s.oversold}` : 'OK - no oversell');

  if (key) {
    // Orders made with this key in the flash store. Keys are unique per store, so the
    // same key used in another store is a different purchase and isn't counted.
    const { rows } = await client.query(
      `select count(distinct o.id) as orders, coalesce(sum(i.qty), 0) as units
         from orders o
         join stores s on s.id = o.store_id
         left join order_items i on i.order_id = o.id
        where s.slug = $1 and o.idempotency_key = $2`,
      [FLASH_STORE, key],
    );
    const orders = Number(rows[0].orders);
    const units = Number(rows[0].units);
    console.log('');
    console.log(`Idempotency key "${key}" in ${FLASH_STORE}`);
    console.log(`  orders with this key : ${orders}   (must be 1)`);
    console.log(`  units they sold      : ${units}   (must be 1)`);
    console.log('');
    if (orders === 1 && units === 1) console.log('OK - exactly one order for this key');
    else if (orders === 0) console.log('NO ORDER for this key (wrong key, already reset, or sold out)');
    else console.log(`DUPLICATED - ${orders} orders, ${units} units for one key`);
  }
} catch (err) {
  console.error('check failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
