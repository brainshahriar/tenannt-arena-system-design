-- Step 7: idempotent checkout.
-- response_body: the exact JSON the first request got, replayed to every retry.
alter table orders add column response_body jsonb;

-- One idempotency key = at most one order, per store. The database enforces it,
-- so two simultaneous requests with the same key can't both insert.
-- (Rows with a NULL key don't conflict: NULLs are distinct in a unique index.)
create unique index orders_store_idempotency on orders (store_id, idempotency_key);
