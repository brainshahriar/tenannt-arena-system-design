// Seeds 500 stores x 20 products (1000 units each), plus the flash-sale product
// FLASH-1 (100 units) in store-0001. Empties all tables first, so it is safe to re-run.
// Usage: npm run db:seed
import 'dotenv/config';
import pg from 'pg';

const STORES = 500;
const PRODUCTS_PER_STORE = 20;
const UNITS_PER_PRODUCT = 1000;
const FLASH = { sku: 'FLASH-1', name: 'Flash Sale Item', price_cents: 999, units: 100 };
const BATCH = 2000; // rows per insert statement

const pad = (n, width) => String(n).padStart(width, '0');
const randomPrice = () => 199 + Math.floor(Math.random() * 9800); // $1.99 .. $99.98

const client = new pg.Client({ connectionString: process.env.DATABASE_URL_ADMIN });
const started = Date.now();

try {
  await client.connect();
  await client.query('begin');

  // 1. Empty every app table (schema_migrations excluded), whatever tables exist now.
  const { rows: tables } = await client.query(`
    select tablename from pg_tables
    where schemaname = 'public' and tablename <> 'schema_migrations'`);
  if (tables.length) {
    const list = tables.map((t) => `"${t.tablename}"`).join(', ');
    await client.query(`truncate ${list} restart identity cascade`);
  }

  // 2. Stores: one multi-row insert. unnest() turns arrays into rows,
  //    so the statement has 2 parameters no matter how many rows.
  const slugs = [];
  const names = [];
  for (let i = 1; i <= STORES; i++) {
    slugs.push(`store-${pad(i, 4)}`);
    names.push(`Store ${pad(i, 4)}`);
  }
  const { rows: stores } = await client.query(
    `insert into stores (slug, name, plan)
     select slug, name, 'basic' from unnest($1::text[], $2::text[]) as t(slug, name)
     returning id, slug`,
    [slugs, names],
  );

  // 3. Products: 20 per store, plus FLASH-1 in store-0001.
  const products = [];
  for (const store of stores) {
    for (let p = 1; p <= PRODUCTS_PER_STORE; p++) {
      products.push([store.id, `SKU-${pad(p, 2)}`, `Product ${pad(p, 2)}`, randomPrice()]);
    }
  }
  const flashStore = stores.find((s) => s.slug === 'store-0001');
  products.push([flashStore.id, FLASH.sku, FLASH.name, FLASH.price_cents]);

  for (let i = 0; i < products.length; i += BATCH) {
    const batch = products.slice(i, i + BATCH);
    await client.query(
      `insert into products (store_id, sku, name, price_cents)
       select * from unnest($1::uuid[], $2::text[], $3::text[], $4::int[])`,
      [0, 1, 2, 3].map((col) => batch.map((row) => row[col])),
    );
  }

  // 4. Inventory: one row per product, built inside the database.
  await client.query(
    `insert into inventory (product_id, store_id, available)
     select id, store_id, case when sku = $1 then $2::int else $3::int end
     from products`,
    [FLASH.sku, FLASH.units, UNITS_PER_PRODUCT],
  );

  await client.query('commit');
  console.log(
    `seeded ${stores.length} stores, ${products.length} products ` +
      `(incl. ${FLASH.sku} x${FLASH.units} in store-0001) in ${Date.now() - started} ms`,
  );
} catch (err) {
  await client.query('rollback').catch(() => {});
  console.error('seed failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
