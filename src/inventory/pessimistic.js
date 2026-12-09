// A - Pessimistic locking: "lock first, then decide".
// SELECT ... FOR UPDATE takes the row lock, so other buyers queue behind us until COMMIT.
// Correct, but the lock is held across two round trips plus the check in JavaScript.

export async function reserve(client, productId, qty) {
  const { rows } = await client.query(
    'select available from inventory where product_id = $1 for update',
    [productId],
  );
  const available = rows[0].available;
  if (available < qty) {
    return { ok: false, remaining: available };
  }
  // Still subtract in SQL. Safe either way while we hold the lock, but never
  // write back a number computed from an earlier read (the Step 4 bug).
  const { rows: updated } = await client.query(
    'update inventory set available = available - $2 where product_id = $1 returning available',
    [productId, qty],
  );
  return { ok: true, remaining: updated[0].available };
}
