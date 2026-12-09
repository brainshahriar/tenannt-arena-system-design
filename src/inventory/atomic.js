// B - Atomic conditional update: "check and decrement in one statement".
// The database checks available >= qty and subtracts in the same step, using the row's
// latest committed value. Zero rows updated means we were too late: sold out.
// The right default for a flash sale.

export async function reserve(client, productId, qty) {
  const { rows } = await client.query(
    `update inventory set available = available - $2
      where product_id = $1 and available >= $2
      returning available`,
    [productId, qty],
  );
  if (rows.length === 1) {
    return { ok: true, remaining: rows[0].available };
  }
  // Sold out. A plain read (no lock) only to report what is left.
  const { rows: current } = await client.query(
    'select available from inventory where product_id = $1',
    [productId],
  );
  return { ok: false, remaining: current[0].available };
}
