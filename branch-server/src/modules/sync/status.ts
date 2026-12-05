import { SYNC_PROTOCOL } from '@pos/core/sync';
import type { Database } from '../../db/adapter';
import { localHour, shopDayStart } from '../../util/time';
import { APP_VERSION } from '../../version';
import type { BackupService } from '../../backup/service';
import { listActivity } from '../terminals/activity';
import type { TillWatch } from '../terminals/watch';
import { hqHeaders } from './hqClient';
import type { Link } from './service';

// The branch's status report to HQ (docs/21-till-and-branch-activity.md §1): a small snapshot of what is going on here, sent every few seconds while the branch is online.
// HQ keeps only the latest, so the owner's board shows what is happening now (with the report's age), never old figures as if they were current. It is built from what
// the tills already recorded; plain reads, no transaction, never a reason for a sale to wait, and a failure to send is a note, never an error.

export const STATUS_EVERY_MS = 15_000;

export type StatusReport = {
  at: string;
  version: string;
  protocol: number;
  uptimeSeconds: number;
  /** Today in the shop's day. */
  today: {
    sales: number;
    totalLbp: number;
    voids: number;
    returns: number;
    returnedLbp: number;
    lastSaleAt: string | null;
    hourlySales: number[];
    hourlyLbp: number[];
  };
  tillsSummary: {
    tills: number;
    online: number;
    away: number;
    offline: number;
    notSetUp: number;
    registersOpen: number;
    withAlerts: number;
  };
  tills: {
    code: string;
    name: string;
    state: string;
    registerOpen: boolean;
    openedBy: string | null;
    salesToday: number;
    totalTodayLbp: number;
    lastSaleAt: string | null;
    alerts: string[];
  }[];
  backup: { configured: boolean; lastBackupAt: string | null; stale: boolean; lastOk: boolean | null };
  /** Records recorded here and not yet confirmed by HQ. */
  outbox: number;
  /** Names of accounts HQ made that could not be added here because an account made here has the same name (docs/12 §37). Names only. */
  staffClashes: string[];
};

export type StatusDeps = { db: Database; watch: TillWatch; backups: BackupService; startedAt: number };

/** The HQ accounts that were skipped for a name already used here and are still not here (resolved once the local account is renamed and HQ sends it again). */
async function staffClashes(db: Database): Promise<string[]> {
  const rows = await db.all<{ after_json: string | null }>(
    "SELECT after_json FROM audit_log WHERE action = 'staff.name-taken' ORDER BY id DESC LIMIT 200",
  );
  const have = new Set((await db.all<{ hq_id: number }>('SELECT hq_id FROM users WHERE hq_id IS NOT NULL')).map((r) => r.hq_id));
  const names = new Set<string>();
  for (const r of rows) {
    try {
      const a = JSON.parse(r.after_json ?? '{}') as { username?: unknown; hqId?: unknown };
      if (typeof a.username === 'string' && typeof a.hqId === 'number' && !have.has(a.hqId)) names.add(a.username.slice(0, 40));
    } catch {
      // a damaged audit row says nothing
    }
  }
  return [...names].slice(0, 20);
}

export async function buildStatusReport(deps: StatusDeps, now: Date = new Date()): Promise<StatusReport> {
  const { db } = deps;
  const activity = await listActivity(db, deps.watch, now);
  const since = shopDayStart(now).toISOString();
  const sales = await db.all<{ created_at: string; total_lbp: number; status: string }>(
    'SELECT created_at, total_lbp, status FROM sales WHERE created_at >= ?',
    [since],
  );
  const hourlySales = Array.from({ length: 24 }, () => 0);
  const hourlyLbp = Array.from({ length: 24 }, () => 0);
  let lastSaleAt: string | null = null;
  let count = 0;
  let total = 0;
  for (const s of sales) {
    if (s.status === 'void') continue;
    const h = localHour(s.created_at);
    hourlySales[h] = (hourlySales[h] ?? 0) + 1;
    hourlyLbp[h] = (hourlyLbp[h] ?? 0) + s.total_lbp;
    count++;
    total += s.total_lbp;
    if (!lastSaleAt || s.created_at > lastSaleAt) lastSaleAt = s.created_at;
  }
  const sum = (pick: (t: (typeof activity.data)[number]) => number) =>
    activity.data.filter((t) => t.state !== 'off').reduce((n, t) => n + pick(t), 0);
  const backup = await deps.backups.status();
  const pending = (await db.one<{ n: number }>('SELECT COUNT(*) AS n FROM sync_outbox'))?.n ?? 0;
  const s = activity.summary;
  return {
    at: now.toISOString(),
    version: APP_VERSION,
    protocol: SYNC_PROTOCOL,
    uptimeSeconds: Math.round((now.getTime() - deps.startedAt) / 1000),
    today: {
      sales: count,
      totalLbp: total,
      voids: sum((t) => t.today.voids),
      returns: sum((t) => t.today.returns),
      returnedLbp: sum((t) => t.today.returnedLbp),
      lastSaleAt,
      hourlySales,
      hourlyLbp,
    },
    tillsSummary: {
      tills: s.tills,
      online: s.online,
      away: s.away,
      offline: s.offline,
      notSetUp: s.notSetUp,
      registersOpen: s.registersOpen,
      withAlerts: s.withAlerts,
    },
    tills: activity.data
      .filter((t) => t.state !== 'off')
      .map((t) => ({
        code: t.code,
        name: t.name,
        state: t.state,
        registerOpen: t.register !== null,
        openedBy: t.register?.openedBy ?? null,
        salesToday: t.today.sales,
        totalTodayLbp: t.today.totalLbp,
        lastSaleAt: t.today.lastSaleAt,
        alerts: t.alerts,
      })),
    backup: {
      configured: backup.configured,
      lastBackupAt: backup.lastBackupAt,
      stale: backup.stale,
      lastOk: backup.lastRun ? backup.lastRun.ok : null,
    },
    outbox: pending,
    staffClashes: await staffClashes(db),
  };
}

export type StatusOutcome = { sent: true } | { error: string; refused?: boolean };

/** Tell HQ. Never throws: whatever goes wrong is the answer. */
export async function sendStatus(
  link: Link,
  report: StatusReport,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<StatusOutcome> {
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${link.hqUrl}/api/v1/sync/status`, {
      method: 'POST',
      headers: hqHeaders(link.token, { 'Content-Type': 'application/json' }, link.instanceId),
      body: JSON.stringify(report),
      signal: AbortSignal.any([...(opts.signal ? [opts.signal] : []), AbortSignal.timeout(15_000)]),
    });
    if (res.status === 401) return { error: 'HQ no longer accepts this branch', refused: true };
    if (!res.ok) return { error: `HQ answered ${res.status}` };
    return { sent: true };
  } catch {
    return { error: 'Cannot reach HQ' };
  }
}
