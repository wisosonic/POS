import { toReceiptName } from '@pos/shared';
import { hashPassword } from '../auth/password';
import type { Database } from '@pos/core/adapter';
import { createSqliteDatabase } from './drivers/sqlite';
import { openDatabase, type Db } from './open';
import { seedReferenceQ } from './seed';

// Deterministic data for integration and e2e tests. Contract documented in tests/helpers/app.ts.
// Never run against a real database: it creates users with well-known passwords.

export type Role = 'cashier' | 'manager' | 'admin';
export type SeedProduct = { id: number; costLbp: number };
export type Seed = {
  users: Record<Role, { id: number; username: string; password: string }>;
  customers: { walkIn: { id: number }; registered: { id: number } };
  suppliers: { main: { id: number } };
  units: { piece: { id: number }; kg: { id: number } };
  products: { towel: SeedProduct; choc: SeedProduct; usd: SeedProduct; rare: SeedProduct; kg: SeedProduct };
};

const PASSWORDS: Record<Role, string> = {
  cashier: 'test-cashier-pass',
  manager: 'test-manager-pass',
  admin: 'test-admin-pass',
};

/**
 * Seed the test data into a SQLite file (a path), a SQLite handle, or any adapter `Database` (PostgreSQL and MySQL too: docs/25).
 * The reference data and the users' password hashes are made first; the rows go in one transaction.
 */
export async function seedTestData(target: string | Db | Database): Promise<Seed> {
  if (typeof target === 'string') {
    const handle = openDatabase(target);
    try {
      return await seedTestDataQ(createSqliteDatabase(handle));
    } finally {
      handle.close();
    }
  }
  return seedTestDataQ('engine' in target ? target : createSqliteDatabase(target));
}

export async function seedTestDataQ(db: Database): Promise<Seed> {
  await seedReferenceQ(db);

  // Hash before the transaction: hashing is slow and nothing slow may run inside one.
  const hashes = {
    cashier: await hashPassword(PASSWORDS.cashier),
    manager: await hashPassword(PASSWORDS.manager),
    admin: await hashPassword(PASSWORDS.admin),
  };

  return db.tx(async (tx): Promise<Seed> => {
    const id = async (sql: string, params: (string | number | null)[] = []) => (await tx.one<{ id: number }>(sql, params))!.id;

    const users = {} as Seed['users'];
    for (const role of ['cashier', 'manager', 'admin'] as const) {
      const uid = await id('INSERT INTO users (username, name, role, password_hash) VALUES (?, ?, ?, ?) RETURNING id', [
        role,
        `Test ${role}`,
        role,
        hashes[role],
      ]);
      users[role] = { id: uid, username: role, password: PASSWORDS[role] };
    }

    const registered = await id(`INSERT INTO customers (name, phone) VALUES ('Test Customer', '03000000') RETURNING id`);
    const supplier = await id(`INSERT INTO suppliers (name) VALUES ('Test Supplier') RETURNING id`);
    const unit = (name: string) => id('SELECT id FROM units WHERE name = ?', [name]);
    const category = (name: string) => id('INSERT INTO categories (name) VALUES (?) RETURNING id', [name]);
    const household = await category('Household');
    const snacks = await category('Snacks');
    const drinks = await category('Drinks');
    const piece = await unit('Piece');
    const kg = await unit('KG');
    const warehouse = await id('SELECT id FROM warehouses ORDER BY id LIMIT 1');

    const product = async (p: {
      name: string;
      barcode: string;
      cost: number;
      price: number;
      currency: 'USD' | 'LBP';
      unitId: number;
      stockMilli: number;
      categoryId?: number;
    }) => {
      const pid = await id(
        `INSERT INTO products (name, receipt_name, barcode, cost_minor, price_minor, currency, unit_id, supplier_id, category_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        [p.name, toReceiptName({ name: p.name }), p.barcode, p.cost, p.price, p.currency, p.unitId, supplier, p.categoryId ?? null],
      );
      await tx.run('INSERT INTO stock_levels (product_id, warehouse_id, qty_milli) VALUES (?, ?, ?)', [pid, warehouse, p.stockMilli]);
      await tx.run(
        `INSERT INTO stock_movements (product_id, warehouse_id, qty_milli_delta, reason, ref_type, note)
         VALUES (?, ?, ?, 'adjustment', 'seed', 'test seed opening stock')`,
        [pid, warehouse, p.stockMilli],
      );
      return { id: pid, costLbp: p.currency === 'LBP' ? p.cost : 0 };
    };

    return {
      users,
      customers: { walkIn: { id: 1 }, registered: { id: registered } },
      suppliers: { main: { id: supplier } },
      units: { piece: { id: piece }, kg: { id: kg } },
      products: {
        towel: await product({
          name: 'Cedars silver towel',
          barcode: '5287000107945',
          cost: 67000,
          price: 75000,
          currency: 'LBP',
          unitId: piece,
          stockMilli: 10_000,
          categoryId: household,
        }),
        choc: await product({
          name: 'Crispy chocolate',
          barcode: '9342390005250',
          cost: 40000,
          price: 50000,
          currency: 'LBP',
          unitId: piece,
          stockMilli: 100_000,
          categoryId: snacks,
        }),
        usd: await product({
          name: 'Starbucks Caffe Latte 220ml',
          barcode: '5711953005251',
          cost: 213,
          price: 250,
          currency: 'USD',
          unitId: piece,
          stockMilli: 10_000,
          categoryId: drinks,
        }),
        rare: await product({
          name: 'Rare item',
          barcode: '1111111111116',
          cost: 6000,
          price: 10000,
          currency: 'LBP',
          unitId: piece,
          stockMilli: 1_000,
        }),
        kg: await product({
          name: 'Loose cheese',
          barcode: '2000000000008',
          cost: 300000,
          price: 400000,
          currency: 'LBP',
          unitId: kg,
          stockMilli: 5_000,
        }),
      },
    };
  });
}
