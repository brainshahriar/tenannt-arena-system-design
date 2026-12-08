-- Tenant Arena: core schema.
-- Multi-tenancy model: shared tables. Every tenant-owned row carries store_id.

create table stores (
  id         uuid primary key default gen_random_uuid(),
  slug       text unique not null,             -- e.g. store-0001
  name       text not null,
  plan       text not null default 'basic',    -- basic or pro
  created_at timestamptz not null default now()
);

-- Product details: read constantly, rarely change (easy to cache).
create table products (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references stores(id),
  sku         text not null,
  name        text not null,
  price_cents int  not null,
  unique (store_id, sku)                       -- two stores may both sell SKU-01
);

-- Stock: changes on every sale, must never be stale. Kept apart from products
-- so sales don't invalidate cached product rows or contend with product edits.
create table inventory (
  product_id uuid primary key references products(id),
  store_id   uuid not null references stores(id),
  available  int  not null check (available >= 0),  -- DB refuses negative stock
  version    int  not null default 0
);

create table orders (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references stores(id),
  idempotency_key text,                        -- unique constraint comes in Step 7
  status          text not null,               -- confirmed or failed
  total_cents     int  not null default 0,
  created_at      timestamptz not null default now()
);

create index orders_store_created_idx on orders (store_id, created_at);

create table order_items (
  order_id         uuid not null references orders(id),
  store_id         uuid not null references stores(id),
  product_id       uuid not null references products(id),
  qty              int  not null,
  unit_price_cents int  not null
);
