import type { Queryable } from '@pos/core/adapter';
import { AppError, E } from '@pos/core/errors';
import { writeAudit } from '../staff/context';

// Drivers for the online shop (docs/22 §10, P9c). A driver is an HR employee (and so has the self-service sign-in they already have) who an admin marks as a
// driver for ONE sale branch. The branch's manager decides who takes which order when it goes out; the driver only REPORTS what happened to an order that
// is out with him (delivered, with the cash he collected, or failed, with a reason), once. The report goes down to the shop, where the manager counts the
// cash and writes the sale or the failure: a driver's word never moves stock or money by itself.

const nowIso = () => new Date().toISOString();

type DriverRow = { id: number; employee_id: number; name: string; branch_id: number; active: number; created_at: string };

const driverJson = (d: DriverRow & { branch_name?: string; on_the_road?: number; failed_90d?: number }) => ({
  id: d.id,
  employeeId: d.employee_id,
  name: d.name,
  branchId: d.branch_id,
  branchName: d.branch_name ?? null,
  active: d.active === 1,
  onTheRoad: d.on_the_road ?? 0,
});

export async function listDrivers(q: Queryable) {
  const rows = await q.all<DriverRow & { branch_name: string; on_the_road: number }>(
    `SELECT d.*, b.name AS branch_name,
            (SELECT COUNT(*) FROM online_orders o WHERE o.driver_id = d.id AND o.stage = 'out_for_delivery' AND o.status = 'placed') AS on_the_road
       FROM drivers d JOIN branches b ON b.id = d.branch_id ORDER BY d.name`,
  );
  return rows.map(driverJson);
}

/** Tell the shop about a driver (and only that shop): a change log line for that branch. */
async function sendDown(q: Queryable, branchId: number, tbl: string, pk: number): Promise<void> {
  await q.run('INSERT INTO change_log (tbl, pk, op, created_at, branch_id) VALUES (?, ?, ?, ?, ?)', [tbl, pk, 'u', nowIso(), branchId]);
}

export async function makeDriver(q: Queryable, input: { employeeId: number; branchId: number }) {
  const e = await q.one<{ id: number; name: string; active: number }>('SELECT id, name, active FROM employees WHERE id = ?', [
    input.employeeId,
  ]);
  if (!e) throw E.notFound('Employee');
  if (e.active !== 1) throw E.unprocessable('EMPLOYEE_INACTIVE', 'This employee has left');
  const b = await q.one<{ kind: string; active: number }>('SELECT kind, active FROM branches WHERE id = ?', [input.branchId]);
  if (!b || b.active !== 1) throw E.unprocessable('BRANCH_UNKNOWN', 'That branch does not exist or is switched off');
  if (b.kind !== 'sale')
    throw E.unprocessable('NOT_A_SALE_BRANCH', 'A driver works for a shop. A stock branch (warehouse) does not deliver.');
  if (await q.one('SELECT 1 AS x FROM drivers WHERE employee_id = ?', [input.employeeId]))
    throw E.conflict('ALREADY_A_DRIVER', 'This employee is already a driver');
  const row = (await q.one<{ id: number }>(
    'INSERT INTO drivers (employee_id, name, branch_id, active, created_at) VALUES (?, ?, ?, 1, ?) RETURNING id',
    [input.employeeId, e.name, input.branchId, nowIso()],
  ))!;
  await sendDown(q, input.branchId, 'drivers', row.id);
  await writeAudit(q, 'driver.create', 'driver', row.id, { employeeId: input.employeeId, branchId: input.branchId });
  return (await listDrivers(q)).find((d) => d.id === row.id)!;
}

export async function setDriverActive(q: Queryable, id: number, active: boolean) {
  const d = await q.one<DriverRow>('SELECT * FROM drivers WHERE id = ?', [id]);
  if (!d) throw E.notFound('Driver');
  await q.run('UPDATE drivers SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
  await sendDown(q, d.branch_id, 'drivers', id);
  await writeAudit(q, active ? 'driver.on' : 'driver.off', 'driver', id);
  return (await listDrivers(q)).find((x) => x.id === id)!;
}

// ------------------------------------------------------------------ the driver's own page

/** The driver behind a signed-in account (the employee account it is linked to). Anyone else is refused. */
async function driverOfUser(q: Queryable, userId: number | null): Promise<DriverRow> {
  const d =
    userId === null
      ? undefined
      : await q.one<DriverRow>(
          `SELECT d.* FROM drivers d JOIN employee_accounts a ON a.employee_id = d.employee_id WHERE a.user_id = ? AND d.active = 1`,
          [userId],
        );
  if (!d) throw new AppError(403, 'NOT_A_DRIVER', 'This account is not a delivery driver');
  return d;
}

export async function isDriverUser(q: Queryable, userId: number | null): Promise<boolean> {
  try {
    await driverOfUser(q, userId);
    return true;
  } catch {
    return false;
  }
}

type DriverOrder = {
  id: number;
  customer_name: string;
  phone: string;
  zone_name: string;
  address: string;
  note: string | null;
  stage: string;
  final_total_lbp: number | null;
  total_lbp: number;
  outcome: string | null;
  report_cash: number | null;
  report_reason: string | null;
};

/** What is out with this driver now, and what he reported in the last two days. Nothing of any other driver's. */
export async function ordersOfDriver(q: Queryable, userId: number | null) {
  const d = await driverOfUser(q, userId);
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const rows = await q.all<DriverOrder>(
    `SELECT o.id, o.customer_name, o.phone, o.zone_name, o.address, o.note, o.stage, o.final_total_lbp, o.total_lbp,
            r.outcome, r.cash_lbp AS report_cash, r.reason AS report_reason
       FROM online_orders o LEFT JOIN driver_reports r ON r.order_id = o.id
      WHERE o.driver_id = ? AND o.status = 'placed' AND (o.stage = 'out_for_delivery' OR r.created_at >= ?)
      ORDER BY (r.outcome IS NOT NULL), o.id`,
    [d.id, since],
  );
  return {
    driver: { id: d.id, name: d.name },
    data: rows.map((o) => ({
      id: o.id,
      customerName: o.customer_name,
      phone: o.phone,
      zone: o.zone_name,
      address: o.address,
      note: o.note,
      toCollectLbp: o.final_total_lbp ?? o.total_lbp,
      report: o.outcome ? { outcome: o.outcome, cashLbp: o.report_cash, reason: o.report_reason } : null,
    })),
  };
}

export type ReportInput = { outcome: 'delivered' | 'failed'; cashLbp?: number; reason?: string };

/** A driver says how an order ended. Once; only for an order that is out with him; the shop settles it. */
export async function reportOrder(q: Queryable, userId: number | null, orderId: number, input: ReportInput) {
  const d = await driverOfUser(q, userId);
  const o = await q.one<{ id: number; branch_id: number; stage: string; status: string; driver_id: number | null }>(
    'SELECT id, branch_id, stage, status, driver_id FROM online_orders WHERE id = ?',
    [orderId],
  );
  if (!o || o.driver_id !== d.id) throw E.notFound('Order'); // another driver's order is simply not found
  if (o.status !== 'placed' || o.stage !== 'out_for_delivery')
    throw E.conflict('ORDER_NOT_OUT', 'This order is not out for delivery with you (or the shop has already settled it)');
  if (await q.one('SELECT 1 AS x FROM driver_reports WHERE order_id = ?', [orderId]))
    throw E.conflict('ALREADY_REPORTED', 'You have already reported this order. The shop settles it.');
  if (input.outcome === 'failed' && (input.reason ?? '').trim().length < 3) throw E.validation('Say why it could not be delivered');
  const cash = input.outcome === 'delivered' ? (input.cashLbp ?? -1) : 0;
  if (!Number.isSafeInteger(cash) || cash < 0) throw E.validation('Type the cash you collected, in whole lira (0 if none)');
  const row = (await q.one<{ id: number }>(
    'INSERT INTO driver_reports (order_id, driver_id, outcome, cash_lbp, reason, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
    [orderId, d.id, input.outcome, cash, input.outcome === 'failed' ? (input.reason ?? '').trim() : null, nowIso()],
  ))!;
  await sendDown(q, o.branch_id, 'driver_reports', row.id);
  // The audit says what and who, never the customer's address or phone.
  await writeAudit(q, 'driver.report', 'online-order', orderId, { driverId: d.id, outcome: input.outcome });
  return { ok: true };
}
