import Database from 'better-sqlite3';

// Does the money still add up in a generated shop? The same questions the load test asks after its run (tests/load/run.ts "Did the money still add up"),
// plus the ones that only a year of history can answer. Read only.
export type ShopCheck = { name: string; ok: boolean; detail: string };

export function checkShop(file: string): ShopCheck[] {
  const db = new Database(file, { readonly: true });
  const out: ShopCheck[] = [];
  const check = (name: string, ok: boolean, detail: string) => out.push({ name, ok, detail });
  const n = (sql: string, ...params: unknown[]) => Number((db.prepare(sql).get(...params) as { n: number }).n);
  try {
    check('database integrity', db.pragma('integrity_check', { simple: true }) === 'ok', 'PRAGMA integrity_check');
    check('no broken references', (db.pragma('foreign_key_check') as unknown[]).length === 0, 'PRAGMA foreign_key_check');

    const dupRefs = n('SELECT count(*) - count(DISTINCT ref) AS n FROM sales');
    check('no two sales share a receipt number', dupRefs === 0, `${dupRefs} duplicates`);

    const badBalances = n(
      `SELECT count(*) AS n FROM customers c WHERE c.balance_lbp <> COALESCE((SELECT SUM(s.rest_lbp) FROM sales s WHERE s.customer_id = c.id AND s.status <> 'void'), 0)`,
    );
    check('every customer’s balance equals what their open sales add up to', badBalances === 0, `${badBalances} customers differ`);

    const badStock = n(
      `SELECT count(*) AS n FROM products p WHERE COALESCE((SELECT SUM(l.qty_milli) FROM stock_levels l WHERE l.product_id = p.id), 0)
                                               <> COALESCE((SELECT SUM(m.qty_milli_delta) FROM stock_movements m WHERE m.product_id = p.id), 0)`,
    );
    check('every product’s stock equals the sum of its movements', badStock === 0, `${badStock} products differ`);

    const badPaid = n(`SELECT count(*) AS n FROM sales WHERE status <> 'void' AND paid_lbp + rest_lbp <> total_lbp`);
    check('every sale: paid + still owed = total', badPaid === 0, `${badPaid} sales differ`);

    const open = n(`SELECT count(*) AS n FROM register_sessions WHERE status = 'open'`);
    check('every register session was closed', open === 0, `${open} still open`);

    const uncounted = n(
      `SELECT count(*) AS n FROM register_balances b JOIN register_sessions s ON s.id = b.session_id WHERE s.status = 'closed' AND b.counted IS NULL`,
    );
    check('every closed register was counted', uncounted === 0, `${uncounted} balances without a count`);

    // The history must really be spread over time (the shift pass worked): sales on many different days, in time order of their numbers.
    const days = n(`SELECT count(DISTINCT substr(created_at, 1, 10)) AS n FROM sales`);
    const sales = n('SELECT count(*) AS n FROM sales');
    check('the sales are spread over many days', sales === 0 || days >= 2, `${sales} sales on ${days} different days`);
    const outOfOrder = n(`SELECT count(*) AS n FROM sales a JOIN sales b ON b.id = a.id + 1 WHERE b.created_at < a.created_at`);
    check('sale times follow sale numbers', outOfOrder === 0, `${outOfOrder} sales are older than the one before`);
    const outside = n(
      `SELECT count(*) AS n FROM sales s JOIN register_sessions r ON r.id = s.session_id
       WHERE s.created_at < r.opened_at OR (r.closed_at IS NOT NULL AND s.created_at > r.closed_at)`,
    );
    check('every sale was made while its register was open', outside === 0, `${outside} sales outside their register's hours`);
    const future = n(`SELECT count(*) AS n FROM sales WHERE created_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`);
    check('no sale is in the future', future === 0, `${future} sales`);

    // The shift pass takes every trigger off and puts it back: the ones that make history append-only must be there (rule 4).
    const guards = [
      'stock_movements_no_update',
      'stock_movements_no_delete',
      'audit_log_no_update',
      'audit_log_no_delete',
      'payments_no_update',
    ];
    const missing = guards.filter((g) => n(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name = ?`, g) === 0);
    check(
      'the append-only protection is back on',
      missing.length === 0,
      missing.length ? `missing: ${missing.join(', ')}` : `${guards.length} guards present`,
    );
  } finally {
    db.close();
  }
  return out;
}
