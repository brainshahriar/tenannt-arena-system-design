-- Step 8: transactional outbox.
-- An event is written to this table in the SAME transaction as its order, so either both
-- are saved or neither is. A separate publisher process moves rows to Redis afterwards.
create table outbox (
  id           bigserial primary key,          -- also gives events a stable order
  store_id     uuid not null,
  aggregate_id uuid not null,                  -- the order id
  type         text not null,                  -- e.g. OrderPlaced
  payload      jsonb not null,
  created_at   timestamptz not null default now(),
  published_at timestamptz                     -- NULL = not sent to Redis yet
);

-- The publisher only ever looks for unpublished rows. A partial index holds just those,
-- so it stays tiny however many millions of published rows pile up.
create index outbox_unpublished_idx on outbox (id) where published_at is null;
