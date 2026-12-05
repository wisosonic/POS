import type { Queryable } from '../../db/adapter';
import { E } from '../../errors';
import { localHour, shopDayStart } from '../../util/time';
import { computeBreakdown } from '../registers/service';
import { AGENT_ONLINE_SECONDS } from './service';
import { AWAY_SECONDS, type TillState, type TillWatch } from './watch';

// Health and activity of the tills (docs/21-till-and-branch-activity.md). Everything here is READ from what the tills already recorded (sales, returns, registers, print jobs)
// plus when each till last answered (`TillWatch`); nothing is stored for this screen. The queries are grouped by till, so asking for forty tills is the same handful of
// queries as asking for one.

/** A register open longer than this is a shift forgotten. */
export const LONG_OPEN_HOURS = 14;
/** A receipt that failed to print within this long is a printer that needs a look. */
export const PRINT_FAIL_WINDOW_MINUTES = 30;

export type TillAlert = 'OFFLINE_WITH_MONEY' | 'REGISTER_OPEN_LONG' | 'PRINT_FAILING' | 'PRINTER_AGENT_OFFLINE';

export type TillActivity = {
  id: number;
  code: string;
  name: string;
  state: TillState;
  /** When the till last answered (since this server started), or null. */
  lastHeardAt: string | null;
  register: null | { sessionId: number; openedAt: string; openedBy: string | null; openMinutes: number };
  today: {
    sales: number;
    totalLbp: number;
    averageBasketLbp: number;
    voids: number;
    returns: number;
    returnedLbp: number;
    customerPayments: number;
    customerPaymentsLbp: number;
    lastSaleAt: string | null;
    lastSaleBy: string | null;
  };
  printing: {
    mode: 'server' | 'agent';
    agentOnline: boolean | null;
    agentSeenAt: string | null;
    failedRecently: number;
    lastError: string | null;
  };
  alerts: TillAlert[];
};

type Row = {
  id: number;
  code: string;
  name: string;
  active: number;
  token_hash: string | null;
  print_mode: 'server' | 'agent';
  agent_token_hash: string | null;
  agent_seen_at: string | null;
};
type ByTerminal<T> = Map<string, T>;
const by = <T extends { terminal_id: string }>(rows: T[]): ByTerminal<T> => new Map(rows.map((r) => [r.terminal_id, r]));

export type ActivitySummary = {
  tills: number;
  online: number;
  away: number;
  offline: number;
  notSetUp: number;
  registersOpen: number;
  salesToday: number;
  totalTodayLbp: number;
  withAlerts: number;
};

export async function listActivity(
  q: Queryable,
  watch: TillWatch,
  now: Date = new Date(),
): Promise<{ generatedAt: string; summary: ActivitySummary; data: TillActivity[] }> {
  const since = shopDayStart(now).toISOString();
  const failedSince = new Date(now.getTime() - PRINT_FAIL_WINDOW_MINUTES * 60_000).toISOString();
  const terminals = await q.all<Row>(
    'SELECT id, code, name, active, token_hash, print_mode, agent_token_hash, agent_seen_at FROM terminals ORDER BY id',
  );

  const sales = by(
    await q.all<{ terminal_id: string; n: number; total: number; last_at: string }>(
      `SELECT r.terminal_id, COUNT(*) AS n, COALESCE(SUM(s.total_lbp), 0) AS total, MAX(s.created_at) AS last_at
         FROM sales s JOIN register_sessions r ON r.id = s.session_id
        WHERE s.created_at >= ? AND s.status <> 'void' GROUP BY r.terminal_id`,
      [since],
    ),
  );
  const voids = by(
    await q.all<{ terminal_id: string; n: number }>(
      `SELECT r.terminal_id, COUNT(*) AS n FROM sales s JOIN register_sessions r ON r.id = s.session_id
        WHERE s.created_at >= ? AND s.status = 'void' GROUP BY r.terminal_id`,
      [since],
    ),
  );
  const returns = by(
    await q.all<{ terminal_id: string; n: number; value: number }>(
      `SELECT r.terminal_id, COUNT(*) AS n, COALESCE(SUM(x.refund_lbp + x.balance_reduced_lbp), 0) AS value
         FROM returns x JOIN register_sessions r ON r.id = x.session_id WHERE x.created_at >= ? GROUP BY r.terminal_id`,
      [since],
    ),
  );
  const payments = by(
    await q.all<{ terminal_id: string; n: number; total: number }>(
      `SELECT r.terminal_id, COUNT(*) AS n, COALESCE(SUM(c.amount_lbp), 0) AS total
         FROM customer_payments c JOIN register_sessions r ON r.id = c.session_id WHERE c.created_at >= ? GROUP BY r.terminal_id`,
      [since],
    ),
  );
  // Who made the latest sale of each till today.
  const lastBy = by(
    await q.all<{ terminal_id: string; name: string | null }>(
      `SELECT r.terminal_id, u.name FROM sales s JOIN register_sessions r ON r.id = s.session_id LEFT JOIN users u ON u.id = s.user_id
        WHERE s.id IN (SELECT MAX(s2.id) FROM sales s2 JOIN register_sessions r2 ON r2.id = s2.session_id WHERE s2.created_at >= ? GROUP BY r2.terminal_id)`,
      [since],
    ),
  );
  const open = by(
    await q.all<{ terminal_id: string; id: number; opened_at: string; name: string | null }>(
      `SELECT r.terminal_id, r.id, r.opened_at, u.name FROM register_sessions r LEFT JOIN users u ON u.id = r.opened_by WHERE r.status = 'open'`,
    ),
  );
  const failed = new Map(
    (
      await q.all<{ terminal_id: number; n: number; error: string | null }>(
        `SELECT terminal_id, COUNT(*) AS n, (SELECT j2.error FROM print_jobs j2 WHERE j2.terminal_id = j.terminal_id AND j2.status = 'failed' ORDER BY j2.id DESC LIMIT 1) AS error
           FROM print_jobs j WHERE j.status = 'failed' AND j.created_at >= ? GROUP BY j.terminal_id`,
        [failedSince],
      )
    ).map((r) => [r.terminal_id, r]),
  );

  const data: TillActivity[] = terminals.map((t) => {
    const heard = watch.lastHeard(t.code);
    const silent = watch.silentSeconds(t.code, now.getTime());
    const stateNow = watch.stateOf(t.code, now.getTime());
    const state: TillState = t.active !== 1 ? 'off' : heard === null && t.token_hash === null ? 'notSetUp' : stateNow;
    const reg = open.get(t.code);
    const s = sales.get(t.code);
    const openMinutes = reg ? Math.max(0, Math.round((now.getTime() - Date.parse(reg.opened_at)) / 60_000)) : 0;
    const f = failed.get(t.id);
    const agentOnline =
      t.print_mode === 'agent'
        ? t.agent_seen_at !== null && Date.parse(t.agent_seen_at) > now.getTime() - AGENT_ONLINE_SECONDS * 1000
        : null;
    const alerts: TillAlert[] = [];
    if (t.active === 1) {
      if (reg && state === 'offline' && silent > AWAY_SECONDS) alerts.push('OFFLINE_WITH_MONEY');
      if (reg && openMinutes > LONG_OPEN_HOURS * 60) alerts.push('REGISTER_OPEN_LONG');
      if (f && f.n > 0) alerts.push('PRINT_FAILING');
      if (reg && t.print_mode === 'agent' && agentOnline === false) alerts.push('PRINTER_AGENT_OFFLINE');
    }
    return {
      id: t.id,
      code: t.code,
      name: t.name,
      state,
      lastHeardAt: heard === null ? null : new Date(heard).toISOString(),
      register: reg ? { sessionId: reg.id, openedAt: reg.opened_at, openedBy: reg.name, openMinutes } : null,
      today: {
        sales: s?.n ?? 0,
        totalLbp: s?.total ?? 0,
        averageBasketLbp: s && s.n > 0 ? Math.round(s.total / s.n) : 0,
        voids: voids.get(t.code)?.n ?? 0,
        returns: returns.get(t.code)?.n ?? 0,
        returnedLbp: returns.get(t.code)?.value ?? 0,
        customerPayments: payments.get(t.code)?.n ?? 0,
        customerPaymentsLbp: payments.get(t.code)?.total ?? 0,
        lastSaleAt: s?.last_at ?? null,
        lastSaleBy: lastBy.get(t.code)?.name ?? null,
      },
      printing: { mode: t.print_mode, agentOnline, agentSeenAt: t.agent_seen_at, failedRecently: f?.n ?? 0, lastError: f?.error ?? null },
      alerts,
    };
  });

  const active = data.filter((d) => d.state !== 'off');
  return {
    generatedAt: now.toISOString(),
    summary: {
      tills: active.length,
      online: active.filter((d) => d.state === 'online').length,
      away: active.filter((d) => d.state === 'away').length,
      offline: active.filter((d) => d.state === 'offline').length,
      notSetUp: active.filter((d) => d.state === 'notSetUp').length,
      registersOpen: active.filter((d) => d.register).length,
      salesToday: active.reduce((n, d) => n + d.today.sales, 0),
      totalTodayLbp: active.reduce((n, d) => n + d.today.totalLbp, 0),
      withAlerts: active.filter((d) => d.alerts.length > 0).length,
    },
    data,
  };
}

// ------------------------------------------------------------------ one till, live

export type TillEvent = {
  kind: 'sale' | 'return' | 'customerPayment' | 'cashMovement' | 'expense' | 'registerOpened' | 'registerClosed' | 'printFailed';
  at: string;
  id: number;
  user?: string | null;
  /** sale */
  ref?: number;
  totalLbp?: number;
  restLbp?: number;
  items?: number;
  methods?: string[];
  customer?: string | null;
  voided?: boolean;
  /** return */
  saleRef?: number;
  valueLbp?: number;
  /** customer payment, cash movement, expense */
  amount?: number;
  currency?: string;
  /** cash movement */
  type?: 'in' | 'out' | 'transfer';
  reason?: string;
  /** expense */
  title?: string;
  /** print failure */
  error?: string | null;
  saleId?: number | null;
};

export type TillDetail = {
  generatedAt: string;
  till: TillActivity;
  /** The register's expected figures per bucket (a manager sees them; a cashier's blind count is about the closing screen, not this one). */
  balances: { method: string; currency: string; opening: number; expected: number }[];
  /** Sales and their value in each hour of the shop's day (0 to 23). */
  hourly: { hour: number; sales: number; totalLbp: number }[];
  events: TillEvent[];
};

export async function tillDetail(q: Queryable, watch: TillWatch, id: number, limit = 40, now: Date = new Date()): Promise<TillDetail> {
  const { data } = await listActivity(q, watch, now);
  const till = data.find((d) => d.id === id);
  if (!till) throw E.notFound('Till');
  const since = shopDayStart(now).toISOString();

  const balances = till.register
    ? (await computeBreakdown(q, till.register.sessionId)).map((b) => ({
        method: b.method,
        currency: b.currency,
        opening: b.opening,
        expected: b.expected,
      }))
    : [];

  const todays = await q.all<{ created_at: string; total_lbp: number }>(
    `SELECT s.created_at, s.total_lbp FROM sales s JOIN register_sessions r ON r.id = s.session_id
      WHERE r.terminal_id = ? AND s.created_at >= ? AND s.status <> 'void'`,
    [till.code, since],
  );
  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, sales: 0, totalLbp: 0 }));
  for (const s of todays) {
    const h = hourly[localHour(s.created_at)];
    if (h) {
      h.sales++;
      h.totalLbp += s.total_lbp;
    }
  }

  const n = Math.max(1, Math.min(100, limit));
  const events: TillEvent[] = [];
  const sales = await q.all<{
    id: number;
    ref: number;
    total_lbp: number;
    rest_lbp: number;
    status: string;
    created_at: string;
    user_name: string | null;
    customer_name: string | null;
    is_walk_in: number | null;
    items: number;
  }>(
    `SELECT s.id, s.ref, s.total_lbp, s.rest_lbp, s.status, s.created_at, u.name AS user_name, c.name AS customer_name, c.is_walk_in,
            (SELECT COUNT(*) FROM sale_items i WHERE i.sale_id = s.id) AS items
       FROM sales s JOIN register_sessions r ON r.id = s.session_id LEFT JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
      WHERE r.terminal_id = ? ORDER BY s.id DESC LIMIT ?`,
    [till.code, n],
  );
  // The payment methods of those sales (read apart: GROUP_CONCAT does not exist on every engine).
  const methodsOf = new Map<number, string[]>();
  if (sales.length > 0) {
    const ids = sales.map((s) => s.id);
    for (const m of await q.all<{ sale_id: number; method: string }>(
      `SELECT DISTINCT sale_id, method FROM payments WHERE sale_id IN (${ids.map(() => '?').join(',')}) ORDER BY sale_id, method`,
      ids,
    ))
      methodsOf.set(m.sale_id, [...(methodsOf.get(m.sale_id) ?? []), m.method]);
  }
  for (const s of sales)
    events.push({
      kind: 'sale',
      id: s.id,
      at: s.created_at,
      ref: s.ref,
      totalLbp: s.total_lbp,
      restLbp: s.rest_lbp,
      items: s.items,
      methods: methodsOf.get(s.id) ?? [],
      customer: s.is_walk_in === 1 ? null : s.customer_name,
      user: s.user_name,
      voided: s.status === 'void',
    });
  for (const r of await q.all<{ id: number; ref: number; sale_ref: number; value: number; created_at: string; user_name: string | null }>(
    `SELECT x.id, x.ref, sa.ref AS sale_ref, x.refund_lbp + x.balance_reduced_lbp AS value, x.created_at, u.name AS user_name
       FROM returns x JOIN register_sessions r ON r.id = x.session_id JOIN sales sa ON sa.id = x.sale_id LEFT JOIN users u ON u.id = x.user_id
      WHERE r.terminal_id = ? ORDER BY x.id DESC LIMIT ?`,
    [till.code, n],
  ))
    events.push({ kind: 'return', id: r.id, at: r.created_at, ref: r.ref, saleRef: r.sale_ref, valueLbp: r.value, user: r.user_name });
  for (const p of await q.all<{ id: number; amount_lbp: number; created_at: string; customer_name: string; user_name: string | null }>(
    `SELECT c.id, c.amount_lbp, c.created_at, cu.name AS customer_name, u.name AS user_name
       FROM customer_payments c JOIN register_sessions r ON r.id = c.session_id JOIN customers cu ON cu.id = c.customer_id LEFT JOIN users u ON u.id = c.user_id
      WHERE r.terminal_id = ? ORDER BY c.id DESC LIMIT ?`,
    [till.code, n],
  ))
    events.push({
      kind: 'customerPayment',
      id: p.id,
      at: p.created_at,
      amount: p.amount_lbp,
      currency: 'LBP',
      customer: p.customer_name,
      user: p.user_name,
    });
  for (const m of await q.all<{
    id: number;
    type: 'in' | 'out' | 'transfer';
    amount: number;
    currency: string | null;
    reason: string;
    created_at: string;
    user_name: string | null;
  }>(
    `SELECT m.id, m.type, m.amount, COALESCE(m.from_currency, m.to_currency) AS currency, m.reason, m.created_at, u.name AS user_name
       FROM register_movements m JOIN register_sessions r ON r.id = m.session_id LEFT JOIN users u ON u.id = m.user_id
      WHERE r.terminal_id = ?
        -- an expense paid from the register records the cash going out AND the expense: the feed shows the expense (it has the title), not both
        AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.session_id = m.session_id AND m.type = 'out' AND m.reason = 'Expense: ' || e.title
                                                  AND m.amount = e.amount_minor AND m.from_currency = e.currency)
      ORDER BY m.id DESC LIMIT ?`,
    [till.code, n],
  ))
    events.push({
      kind: 'cashMovement',
      id: m.id,
      at: m.created_at,
      type: m.type,
      amount: m.amount,
      currency: m.currency ?? 'LBP',
      reason: m.reason,
      user: m.user_name,
    });
  for (const e of await q.all<{ id: number; title: string; amount_minor: number; currency: string; created_at: string }>(
    `SELECT e.id, e.title, e.amount_minor, e.currency, e.created_at FROM expenses e JOIN register_sessions r ON r.id = e.session_id
      WHERE r.terminal_id = ? ORDER BY e.id DESC LIMIT ?`,
    [till.code, n],
  ))
    events.push({ kind: 'expense', id: e.id, at: e.created_at, title: e.title, amount: e.amount_minor, currency: e.currency });
  for (const s of await q.all<{ id: number; opened_at: string; closed_at: string | null; opener: string | null; closer: string | null }>(
    `SELECT r.id, r.opened_at, r.closed_at, uo.name AS opener, uc.name AS closer FROM register_sessions r
       LEFT JOIN users uo ON uo.id = r.opened_by LEFT JOIN users uc ON uc.id = r.closed_by WHERE r.terminal_id = ? ORDER BY r.id DESC LIMIT 5`,
    [till.code],
  )) {
    events.push({ kind: 'registerOpened', id: s.id, at: s.opened_at, user: s.opener });
    if (s.closed_at) events.push({ kind: 'registerClosed', id: s.id, at: s.closed_at, user: s.closer });
  }
  for (const j of await q.all<{ id: number; sale_id: number | null; error: string | null; created_at: string }>(
    `SELECT id, sale_id, error, created_at FROM print_jobs WHERE terminal_id = ? AND status = 'failed' ORDER BY id DESC LIMIT 10`,
    [till.id],
  ))
    events.push({ kind: 'printFailed', id: j.id, at: j.created_at, saleId: j.sale_id, error: j.error });

  events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : b.id - a.id));
  return { generatedAt: now.toISOString(), till, balances, hourly, events: events.slice(0, n) };
}
