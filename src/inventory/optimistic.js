// C - Optimistic locking: "assume no conflict, retry if wrong".
// Read available + version without a lock, then update only if the version is unchanged.
// If someone else got there first (zero rows), re-read and try again, at most 5 retries.
// Great when conflicts are rare. In a flash sale they are constant, so retries pile up.

const MAX_RETRIES = 5;

// In-memory counters since the process started (reported by GET /debug/metrics).
export const stats = { retries: 0, gaveUp: 0 };

export async function reserve(client, productId, qty) {
  for (let attempt = 0; ; attempt++) {
    // Under READ COMMITTED each statement sees the latest committed data,
    // so re-reading inside the same transaction picks up other buyers' changes.
    const { rows } = await client.query(
      'select available, version from inventory where product_id = $1',
      [productId],
    );
    const { available, version } = rows[0];
    if (available < qty) {
      return { ok: false, remaining: available };
    }

    const { rows: updated } = await client.query(
      `update inventory set available = available - $2, version = version + 1
        where product_id = $1 and version = $3 and available >= $2
        returning available`,
      [productId, qty, version],
    );
    if (updated.length === 1) {
      return { ok: true, remaining: updated[0].available };
    }

    // Someone changed the row between our read and our update.
    if (attempt === MAX_RETRIES) {
      stats.gaveUp++;
      // Stock may still be left: this buyer lost too many races, they aren't sold out.
      return { ok: false, remaining: available, reason: 'too_many_conflicts' };
    }
    stats.retries++;
  }
}
