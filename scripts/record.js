// Saves one load-test run to results/<experiment>.csv: the numbers you type in
// from Postman's results, plus the database numbers from check.
// Usage: node scripts/record.js <experiment> <variant>     e.g. oversell broken
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { adminClient, flashStats } from './lib/flash.js';

const [experiment, variant] = process.argv.slice(2);
const safeName = /^[A-Za-z0-9_-]+$/;
if (!experiment || !variant || !safeName.test(experiment) || !safeName.test(variant)) {
  console.error('usage: node scripts/record.js <experiment> <variant>   (letters, digits, - and _ only)');
  process.exit(2);
}

const POSTMAN_FIELDS = [
  ['total_requests', 'Total requests'],
  ['requests_per_sec', 'Requests/sec'],
  ['avg_ms', 'Avg response time (ms)'],
  ['p95_ms', 'p95 (ms)'],
  ['p99_ms', 'p99 (ms)'],
  ['error_pct', 'Error %'],
];
const DB_FIELDS = ['start_stock', 'stock_left', 'orders', 'units_sold', 'oversold', 'lost_updates'];
const API_FIELDS = ['strategy', 'optimistic_retries', 'optimistic_gave_up'];
// New columns are only ever added at the END, so older CSV files can be upgraded in place.
const HEADER = ['recorded_at', 'experiment', 'variant', ...POSTMAN_FIELDS.map(([k]) => k), ...DB_FIELDS, ...API_FIELDS];

// 1. Ask for Postman's numbers. Lines are read through readline's async iterator,
//    which buffers them, so pasted or piped input isn't lost between questions.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const lines = rl[Symbol.asyncIterator]();
async function ask(prompt) {
  process.stdout.write(prompt);
  const { value, done } = await lines.next();
  if (done) {
    console.error('\ninput ended before all numbers were typed; nothing recorded');
    process.exit(1);
  }
  return value;
}

const postman = {};
console.log(`Recording ${experiment} / ${variant}. Type the numbers from Postman's results:`);
for (const [key, label] of POSTMAN_FIELDS) {
  for (;;) {
    const answer = (await ask(`  ${label}: `)).trim().replace(/[,%]/g, '');
    if (answer !== '' && Number.isFinite(Number(answer))) {
      postman[key] = Number(answer);
      break;
    }
    console.log('    please type a number');
  }
}
rl.close();

// 2. Add the database numbers.
const client = adminClient();
let s;
try {
  await client.connect();
  s = await flashStats(client);
} catch (err) {
  console.error('could not read database numbers:', err.message);
  process.exit(1);
} finally {
  await client.end();
}

// 3. Add the API's own counters (since the API last started; the guide restarts it per run).
const apiUrl = `http://localhost:${process.env.PORT || 3100}/debug/metrics`;
let metrics = { strategy: '', optimisticRetries: '', optimisticGaveUp: '' };
try {
  const r = await fetch(apiUrl, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  metrics = { ...metrics, ...(await r.json()) };
} catch (err) {
  console.warn(`warning: could not read ${apiUrl} (${err.message}); strategy columns left empty`);
}

// 4. Append one row (header first if the file is new).
const row = [
  new Date().toISOString(), experiment, variant,
  ...POSTMAN_FIELDS.map(([k]) => postman[k]),
  s.startStock, s.stockLeft, s.orders, s.unitsSold, s.oversold, s.lostUpdates,
  metrics.strategy, metrics.optimisticRetries, metrics.optimisticGaveUp ?? '',
];
const file = path.join(import.meta.dirname, '..', 'results', `${experiment}.csv`);
const isNew = !fs.existsSync(file);
if (!isNew) upgradeHeader(file);
fs.appendFileSync(file, (isNew ? HEADER.join(',') + '\n' : '') + row.join(',') + '\n');

console.log(`\n${isNew ? 'created' : 'appended to'} results/${experiment}.csv`);
console.log(`  db: stock ${s.stockLeft}, orders ${s.orders}, units sold ${s.unitsSold}, oversold ${s.oversold}`);
console.log(`  api: strategy ${metrics.strategy || '?'}, optimistic retries ${metrics.optimisticRetries}`);

// A file written by an older record.js has fewer columns. Give it the current header
// and pad its old rows with empty cells, so every row lines up with the header.
function upgradeHeader(csvFile) {
  const lines = fs.readFileSync(csvFile, 'utf8').split('\n').filter((l) => l !== '');
  const oldHeader = lines[0].split(',');
  if (oldHeader.join(',') === HEADER.join(',')) return;
  if (oldHeader.some((col, i) => HEADER[i] !== col)) {
    console.error(`${csvFile} has columns this script doesn't recognise; move it aside and run again`);
    process.exit(1);
  }
  const pad = ','.repeat(HEADER.length - oldHeader.length);
  fs.writeFileSync(csvFile, [HEADER.join(','), ...lines.slice(1).map((l) => l + pad)].join('\n') + '\n');
  console.log(`upgraded ${path.basename(csvFile)} to the current columns`);
}
