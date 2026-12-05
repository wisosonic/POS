import type { Queryable } from './adapter';

export type CounterName = 'sale_ref' | 'return_ref' | 'purchase_ref' | 'service_ref';

/** `nextRef` for code on the database adapter. Same rule: call it inside the document's own transaction. */
export async function nextRefQ(q: Queryable, name: CounterName): Promise<number> {
  // Two statements, not `UPDATE ... RETURNING`: MySQL has no RETURNING on an UPDATE. Inside the document's transaction (one at a time) nobody can step in between.
  const done = await q.run('UPDATE counters SET value = value + 1 WHERE name = ?', [name]);
  if (done.changes === 0) throw new Error(`Unknown counter "${name}". Was the reference data seeded?`);
  return (await q.one<{ value: number }>('SELECT value FROM counters WHERE name = ?', [name]))!.value;
}
