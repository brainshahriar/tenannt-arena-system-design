-- Step 9: the worker's record of what it has already handled.
-- order_id is the primary key, so recording the same order twice is impossible:
-- a repeat delivery of the same event (at-least-once) changes nothing.
create table processed_events (
  order_id     uuid primary key,
  processed_at timestamptz not null default now()
);
