import type { Queryable } from '@pos/core/adapter';
import { z } from 'zod';
import { branchHealth, type BranchHealth } from './service';

// The owner's live board (docs/21-till-and-branch-activity.md): HQ's own findings about each branch (reachable, caught up, in agreement: monitoring/service.ts) next to the latest
// STATUS REPORT the branch sent (its tills, today's figures, its backup). The report comes with its age, so a branch that has stopped reporting says so instead of showing old
// figures as if they were now.

const int = z.number().int();
const text = z.string().max(200);
const nullableText = text.nullable();

/** What a branch may tell HQ about itself. Unknown fields are dropped (a newer branch may send more than this HQ knows), and every size is limited. */
export const statusReportSchema = z.object({
  at: z.string().max(40),
  version: z.string().max(40),
  protocol: int.min(0).max(1000),
  uptimeSeconds: int.min(0),
  today: z.object({
    sales: int.min(0),
    totalLbp: int,
    voids: int.min(0),
    returns: int.min(0),
    returnedLbp: int.min(0),
    lastSaleAt: nullableText,
    hourlySales: z.array(int.min(0)).length(24),
    hourlyLbp: z.array(int).length(24),
  }),
  tillsSummary: z.object({
    tills: int.min(0),
    online: int.min(0),
    away: int.min(0),
    offline: int.min(0),
    notSetUp: int.min(0),
    registersOpen: int.min(0),
    withAlerts: int.min(0),
  }),
  tills: z
    .array(
      z.object({
        code: text,
        name: text,
        state: z.string().max(20),
        registerOpen: z.boolean(),
        openedBy: nullableText,
        salesToday: int.min(0),
        totalTodayLbp: int,
        lastSaleAt: nullableText,
        alerts: z.array(z.string().max(40)).max(10),
      }),
    )
    .max(200),
  backup: z.object({ configured: z.boolean(), lastBackupAt: nullableText, stale: z.boolean(), lastOk: z.boolean().nullable() }),
  outbox: int.min(0),
  /** Older branches do not send it. */
  staffClashes: z.array(text).max(20).default([]),
});
export type StatusReport = z.infer<typeof statusReportSchema>;

/** A report older than this (four missed reports at 15 seconds) is stale. */
export const REPORT_FRESH_SECONDS = 60;

export type BranchLive = BranchHealth & {
  report: (StatusReport & { reportedAt: string; ageSeconds: number }) | null;
  reportState: 'fresh' | 'stale' | 'none';
  /** `ok`, `attention` (something to look at), `silent` (HQ has not heard from it) or `neverConnected`. */
  status: 'ok' | 'attention' | 'silent' | 'neverConnected';
  /** Why a branch is not `ok`: HQ's own problem codes, plus `TILL_ALERTS`, `REPORT_STALE`, `BRANCH_BACKUP_STALE`, `BRANCH_BACKUP_FAILED` (the branch's own backup, not HQ's). */
  reasons: string[];
};

export type LiveSummary = {
  branches: number;
  ok: number;
  attention: number;
  silent: number;
  neverConnected: number;
  /** The figures below add up only the branches whose report is fresh. */
  reporting: number;
  tillsOnline: number;
  tillsTotal: number;
  registersOpen: number;
  salesToday: number;
  totalTodayLbp: number;
};

export async function liveBoard(
  q: Queryable,
  opts: { staleMinutes?: number; now?: Date; branchId?: number } = {},
): Promise<{ generatedAt: string; summary: LiveSummary; data: BranchLive[] }> {
  const now = opts.now ?? new Date();
  const health = (await branchHealth(q, { staleMinutes: opts.staleMinutes ?? 10, now })).filter(
    (b) => opts.branchId === undefined || b.id === opts.branchId,
  );
  const rows = await q.all<{ branch_id: number; reported_at: string; body: string }>(
    'SELECT branch_id, reported_at, body FROM branch_status',
  );
  const byBranch = new Map(rows.map((r) => [r.branch_id, r]));

  const data: BranchLive[] = health.map((b) => {
    const row = byBranch.get(b.id);
    let report: BranchLive['report'] = null;
    if (row) {
      try {
        report = {
          ...(JSON.parse(row.body) as StatusReport),
          reportedAt: row.reported_at,
          ageSeconds: Math.max(0, Math.round((now.getTime() - Date.parse(row.reported_at)) / 1000)),
        };
      } catch {
        report = null; // a damaged row is no report
      }
    }
    const reportState: BranchLive['reportState'] = report === null ? 'none' : report.ageSeconds <= REPORT_FRESH_SECONDS ? 'fresh' : 'stale';
    const reasons = [...b.problems];
    if (report) {
      if (report.tillsSummary.withAlerts > 0) reasons.push('TILL_ALERTS');
      if (report.backup.configured && report.backup.stale) reasons.push('BRANCH_BACKUP_STALE');
      else if (report.backup.lastOk === false) reasons.push('BRANCH_BACKUP_FAILED');
    }
    // A branch HQ can still hear (pings, pulls) that has stopped sending reports: older software, or a loop that is stuck.
    if (b.connected && !b.problems.includes('SILENT') && report && reportState === 'stale') reasons.push('REPORT_STALE');
    const status: BranchLive['status'] = !b.connected
      ? 'neverConnected'
      : b.problems.includes('SILENT')
        ? 'silent'
        : reasons.length > 0
          ? 'attention'
          : 'ok';
    return { ...b, report, reportState, status, reasons };
  });

  const fresh = data.filter((d) => d.reportState === 'fresh' && d.report);
  const sum = (pick: (r: StatusReport) => number) => fresh.reduce((n, d) => n + pick(d.report!), 0);
  return {
    generatedAt: now.toISOString(),
    summary: {
      branches: data.length,
      ok: data.filter((d) => d.status === 'ok').length,
      attention: data.filter((d) => d.status === 'attention').length,
      silent: data.filter((d) => d.status === 'silent').length,
      neverConnected: data.filter((d) => d.status === 'neverConnected').length,
      reporting: fresh.length,
      tillsOnline: sum((r) => r.tillsSummary.online),
      tillsTotal: sum((r) => r.tillsSummary.tills),
      registersOpen: sum((r) => r.tillsSummary.registersOpen),
      salesToday: sum((r) => r.today.sales),
      totalTodayLbp: sum((r) => r.today.totalLbp),
    },
    data,
  };
}

/** Keep the latest report of a branch (replacing the one before). The branch id comes from the token, never from the report. */
export async function saveStatus(q: Queryable, branchId: number, report: StatusReport, now: Date = new Date()): Promise<void> {
  await q.run(
    `INSERT INTO branch_status (branch_id, reported_at, body) VALUES (?, ?, ?)
     ON CONFLICT (branch_id) DO UPDATE SET reported_at = excluded.reported_at, body = excluded.body`,
    [branchId, now.toISOString(), JSON.stringify(report)],
  );
}
