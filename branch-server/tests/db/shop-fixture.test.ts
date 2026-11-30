import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildShop, type ShopSummary } from '../fixtures/shop/build';
import { checkShop } from '../fixtures/shop/invariants';

// The generated shop (tests/fixtures/shop, docs/09 §7): a small one is built through the REAL server code, and everything a real shop's database
// promises must hold, including the time of every row (the history is made "now" and moved back in time, which must leave nothing behind).
let dir: string;
let file: string;
let summary: ShopSummary;
const DAYS = 8;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pos-shop-'));
  file = join(dir, 'shop.db');
  summary = await buildShop({ out: file, products: 400, customers: 50, days: DAYS, salesPerDay: 40, seed: 42 }); // enough sales that the rarest payment kind (OMT, 4%) is there whatever weekday the 8 days start on
}, 120_000);
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const query = <T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] => {
  const db = new Database(file, { readonly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
};

describe('US-test-data: a generated shop', () => {
  it('is one self-contained file, and every money rule holds in it', () => {
    expect(existsSync(`${file}-wal`)).toBe(false);
    expect(existsSync(`${file}-shm`)).toBe(false);
    const failed = checkShop(file).filter((c) => !c.ok);
    expect(failed, failed.map((c) => `${c.name}: ${c.detail}`).join('\n')).toEqual([]);
  });

  it('holds what was asked for, and the history has every kind of event', () => {
    expect(summary).toMatchObject({ products: 400, customers: 50, days: DAYS });
    expect(summary.sales).toBeGreaterThan(DAYS * 20);
    for (const k of ['customerPayments', 'expenses', 'stockDeliveries'] as const) expect(summary[k], k).toBeGreaterThan(0);
    expect(query<{ n: number }>('SELECT COUNT(*) AS n FROM sales')[0]!.n).toBe(summary.sales);
    expect(query<{ n: number }>('SELECT COUNT(*) AS n FROM products')[0]!.n).toBe(400);
    // the payment kinds the till knows: cash in both currencies and both wallets, and sales on account
    const kinds = query<{ k: string }>(`SELECT DISTINCT method || '/' || currency AS k FROM payments`).map((r) => r.k);
    expect(kinds).toEqual(expect.arrayContaining(['cash/LBP', 'cash/USD', 'whish/LBP', 'omt/LBP']));
    expect(query<{ n: number }>('SELECT COUNT(*) AS n FROM sales WHERE rest_lbp > 0')[0]!.n).toBeGreaterThan(0);
  });

  it('is a history ending yesterday: one register a day, opened in the morning and counted in the evening, the days in order', () => {
    const sessions = query<{ opened_at: string; closed_at: string; status: string }>(
      'SELECT opened_at, closed_at, status FROM register_sessions ORDER BY id',
    );
    expect(sessions).toHaveLength(DAYS);
    expect(sessions.every((s) => s.status === 'closed')).toBe(true);
    const opened = sessions.map((s) => s.opened_at);
    expect([...opened].sort()).toEqual(opened);
    expect(new Set(opened.map((o) => o.slice(0, 10))).size).toBe(DAYS);
    for (const s of sessions) {
      const hours = (Date.parse(s.closed_at) - Date.parse(s.opened_at)) / 3_600_000;
      expect(hours).toBeGreaterThan(12); // opened about 07:50, closed about 22:20 shop time
      expect(hours).toBeLessThan(16);
    }
    const last = sessions[DAYS - 1]!.closed_at;
    expect(Date.parse(last)).toBeLessThan(Date.now());
    expect(Date.now() - Date.parse(last)).toBeLessThan(2 * 86_400_000); // the last day is yesterday
  });

  it('spreads sales over the shop hours, not all at one moment', () => {
    const hours = query<{ h: string; n: number }>(`SELECT substr(created_at, 12, 2) AS h, COUNT(*) AS n FROM sales GROUP BY h`);
    expect(hours.length).toBeGreaterThan(6);
    // shop hours in Beirut are 08:00-21:59, which is 05:00-19:59 UTC in winter and 06:00-18:59 in summer
    for (const h of hours) expect(Number(h.h)).toBeGreaterThanOrEqual(5);
    for (const h of hours) expect(Number(h.h)).toBeLessThanOrEqual(19);
  });

  it('every row that belongs to a sale carries the sale’s own time (payments, stock movements), and the setup is older than the history', () => {
    expect(
      query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM payments p JOIN sales s ON s.id = p.sale_id WHERE substr(p.created_at, 1, 10) <> substr(s.created_at, 1, 10)`,
      )[0]!.n,
    ).toBe(0);
    expect(
      query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM stock_movements m JOIN sales s ON m.ref_type = 'sale' AND s.id = m.ref_id WHERE substr(m.created_at, 1, 10) <> substr(s.created_at, 1, 10)`,
      )[0]!.n,
    ).toBe(0);
    const firstSale = query<{ t: string }>('SELECT MIN(created_at) AS t FROM sales')[0]!.t;
    expect(query<{ n: number }>('SELECT COUNT(*) AS n FROM products WHERE created_at >= ?', firstSale)[0]!.n).toBe(0);
    expect(query<{ n: number }>('SELECT COUNT(*) AS n FROM customers WHERE created_at >= ?', firstSale)[0]!.n).toBe(0);
  });

  it('keeps the rules of history: it can still be searched, and appending is the only thing the database allows', () => {
    const db = new Database(file); // a normal connection: the protections are triggers inside the file
    try {
      expect(() => db.prepare('UPDATE payments SET amount = amount + 1').run()).toThrow(/append-only/);
      expect(() => db.prepare('DELETE FROM stock_movements').run()).toThrow(/append-only/);
      expect(() => db.prepare('UPDATE audit_log SET action = action').run()).toThrow(/append-only/);
      const hit = db.prepare(`SELECT COUNT(*) AS n FROM products_fts WHERE products_fts MATCH '"Almarai"'`).get() as { n: number };
      expect(hit.n).toBeGreaterThanOrEqual(0); // the search index is intact and answers
    } finally {
      db.close();
    }
  });

  it('the checker is not asleep: damage a copy in four different ways and each one is named', () => {
    const damage = (name: string, sql: string) => {
      const copy = join(dir, `${name}.db`);
      copyFileSync(file, copy);
      const db = new Database(copy);
      try {
        // the damage itself needs the protections off, exactly as a bug (or a bad hand-edit) would get round them
        for (const t of db.prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger'`).all() as { name: string }[])
          db.exec(`DROP TRIGGER "${t.name}"`);
        db.exec(sql);
      } finally {
        db.close();
      }
      return checkShop(copy)
        .filter((c) => !c.ok)
        .map((c) => c.name);
    };
    expect(
      damage(
        'balance',
        'UPDATE customers SET balance_lbp = balance_lbp + 1000 WHERE id = (SELECT MIN(id) FROM customers WHERE is_walk_in = 0)',
      ),
    ).toContain('every customer’s balance equals what their open sales add up to');
    expect(
      damage('stock', 'UPDATE stock_levels SET qty_milli = qty_milli + 1 WHERE product_id = (SELECT MIN(product_id) FROM stock_levels)'),
    ).toContain('every product’s stock equals the sum of its movements');
    expect(damage('open', `UPDATE register_sessions SET status = 'open', closed_at = NULL WHERE id = 1`)).toContain(
      'every register session was closed',
    );
    expect(damage('time', `UPDATE sales SET created_at = '2001-01-01T00:00:00.000Z' WHERE id = (SELECT MAX(id) FROM sales)`)).toContain(
      'sale times follow sale numbers',
    );
  });
});
