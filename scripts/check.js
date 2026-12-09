// Counts what actually happened to FLASH-1 in the database.
// Usage: npm run check
import { adminClient, flashStats, FLASH_SKU } from './lib/flash.js';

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
} catch (err) {
  console.error('check failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
