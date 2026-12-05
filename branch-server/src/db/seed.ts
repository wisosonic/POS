import type { Database } from '@pos/core/adapter';
import { openDatabase, type Db } from './open';

export const WALK_IN_ID = 1;
export const DEFAULT_RATE_LBP_PER_USD = 90000;

/**
 * Reference data every installation needs: store settings, payment methods, the protected Walk-In customer
 * (id 1), a warehouse, units, the exchange rate and the number counters. Idempotent.
 * Legacy receipt numbers go up to ~25,000, so the ETL raises `sale_ref` above the highest imported reference.
 */
export function seedReference(target: string | Db, store: { name?: string; address?: string; phone?: string } = {}): void {
  const owned = typeof target === 'string';
  const db = owned ? openDatabase(target) : target;
  try {
    db.transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO store_settings (id, name, address, phone) VALUES (1, ?, ?, ?)`).run(
        store.name ?? 'Darwish Market',
        store.address ?? 'lebanon , Beirut',
        store.phone ?? '71479893',
      );

      // Who keeps the money: each till holds its cash, the branch holds its wallets (docs/13-branch-wallets.md).
      const method = db.prepare('INSERT OR IGNORE INTO payment_methods (code, name, sort, holder) VALUES (?, ?, ?, ?)');
      method.run('cash', 'Cash', 1, 'till');
      method.run('whish', 'Whish Money', 2, 'branch');
      method.run('omt', 'OMT', 3, 'branch');

      db.prepare(`INSERT OR IGNORE INTO customers (id, name, is_walk_in) VALUES (?, 'Walk-In', 1)`).run(WALK_IN_ID);

      if (!db.prepare('SELECT 1 FROM warehouses LIMIT 1').get()) db.prepare(`INSERT INTO warehouses (name) VALUES ('Main Stock')`).run();

      if (!db.prepare('SELECT 1 FROM units LIMIT 1').get()) {
        const unit = db.prepare('INSERT INTO units (name, fractional) VALUES (?, ?)');
        unit.run('Piece', 0);
        unit.run('KG', 1);
        unit.run('Box', 0);
      }

      if (!db.prepare('SELECT 1 FROM exchange_rates LIMIT 1').get()) {
        db.prepare(`INSERT INTO exchange_rates (rate_lbp_per_usd, effective_from) VALUES (?, '2000-01-01T00:00:00.000Z')`).run(
          DEFAULT_RATE_LBP_PER_USD,
        );
      }

      const counter = db.prepare('INSERT OR IGNORE INTO counters (name, value) VALUES (?, ?)');
      counter.run('sale_ref', 0);
      counter.run('return_ref', 0);
      counter.run('purchase_ref', 0);
    }).immediate();
  } finally {
    if (owned) db.close();
  }
}

/**
 * `seedReference` through the adapter, so it runs on any engine (docs/25 §3). Same data, same rules, and idempotent.
 * A test (`tests/db/seed-engines.test.ts`) keeps the two the same until the synchronous one is retired.
 */
export async function seedReferenceQ(db: Database, store: { name?: string; address?: string; phone?: string } = {}): Promise<void> {
  await db.tx(async (tx) => {
    await tx.run('INSERT INTO store_settings (id, name, address, phone) VALUES (1, ?, ?, ?) ON CONFLICT (id) DO NOTHING', [
      store.name ?? 'Darwish Market',
      store.address ?? 'lebanon , Beirut',
      store.phone ?? '71479893',
    ]);

    for (const [code, name, sort, holder] of [
      ['cash', 'Cash', 1, 'till'],
      ['whish', 'Whish Money', 2, 'branch'],
      ['omt', 'OMT', 3, 'branch'],
    ] as const)
      await tx.run('INSERT INTO payment_methods (code, name, sort, holder) VALUES (?, ?, ?, ?) ON CONFLICT (code) DO NOTHING', [
        code,
        name,
        sort,
        holder,
      ]);

    await tx.run(`INSERT INTO customers (id, name, is_walk_in) VALUES (?, 'Walk-In', 1) ON CONFLICT (id) DO NOTHING`, [WALK_IN_ID]);
    // A row given its own id does not move PostgreSQL's id counter (SQLite and MySQL move theirs): without this the next customer would get id 1 again.
    if (db.engine === 'postgres')
      await tx.run(`SELECT setval(pg_get_serial_sequence('customers', 'id'), GREATEST((SELECT MAX(id) FROM customers), 1))`);

    if (!(await tx.one('SELECT 1 AS x FROM warehouses LIMIT 1'))) await tx.run(`INSERT INTO warehouses (name) VALUES ('Main Stock')`);

    if (!(await tx.one('SELECT 1 AS x FROM units LIMIT 1')))
      for (const [name, fractional] of [
        ['Piece', 0],
        ['KG', 1],
        ['Box', 0],
      ] as const)
        await tx.run('INSERT INTO units (name, fractional) VALUES (?, ?)', [name, fractional]);

    if (!(await tx.one('SELECT 1 AS x FROM exchange_rates LIMIT 1')))
      await tx.run(`INSERT INTO exchange_rates (rate_lbp_per_usd, effective_from) VALUES (?, '2000-01-01T00:00:00.000Z')`, [
        DEFAULT_RATE_LBP_PER_USD,
      ]);

    for (const name of ['sale_ref', 'return_ref', 'purchase_ref'])
      await tx.run('INSERT INTO counters (name, value) VALUES (?, 0) ON CONFLICT (name) DO NOTHING', [name]);
  });
}
