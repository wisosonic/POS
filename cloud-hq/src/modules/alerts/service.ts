import type { Database, Queryable } from '@pos/core/adapter';
import { backupProblem, branchHealth } from '../monitoring/service';

// Telling the owner (docs/17 §5a, QUESTIONS #33 option B). A watcher reads the chain's health every minute, keeps one row per problem going on
// (`alerts`), and sends ONE message per minute at most to a web address the operator chose (`ALERT_WEBHOOK_URL`: Slack, Discord, Mattermost, ntfy,
// or anything that takes a POST). It sends a problem only after it has lasted a grace period, repeats it while it lasts, and says when it is over.
// A message holds branch names and plain words, never a customer, an amount, a person's name or a secret. The address itself is a secret: it never
// reaches a log line, an audit row or an answer. A failed send is retried next minute and never throws out of the loop.

/** The problems worth a message. The rest (a branch still being set up, an upgrade due, a restore under way) stay on the screen only. */
export const ALERT_CODES = [
  'RESTORE_NEEDED',
  'SILENT',
  'NOT_PULLING',
  'MISMATCH',
  'VERSION_TOO_OLD',
  'BACKUP_STALE',
  'BACKUP_FAILED',
] as const;

export type AlertsOptions = {
  /** Where messages go. Without it nothing is sent, but alerts are still kept and shown. */
  webhookUrl?: string;
  /** `json` (default: `{ text, content, alerts }`, for Slack, Discord, Mattermost) or `text` (the message as the body, for ntfy). */
  format?: 'json' | 'text';
  /** How long a problem must last before it is an alert (default 5 minutes). */
  graceMinutes?: number;
  /** How long between reminders while it lasts (default 12 hours). */
  remindHours?: number;
  /** A branch is silent after this many minutes without a word (default 10, like the Overview page). */
  staleMinutes?: number;
  /** How often the watcher looks (default 60 s). Tests turn the timer off and call `tick`. */
  everyMs?: number;
  schedule?: boolean;
  fetchImpl?: typeof fetch;
  clock?: () => Date;
};

type Log = { info: (o: object, m: string) => void; error: (o: object, m: string) => void };
type Current = { key: string; code: string; branchId: number | null; label: string };
type Row = {
  id: number;
  key: string;
  code: string;
  branch_id: number | null;
  label: string;
  first_seen_at: string;
  opened_at: string | null;
  sent_at: string | null;
  resolved_at: string | null;
  resolved_sent_at: string | null;
};

export type AlertView = {
  id: number;
  code: string;
  branchId: number | null;
  label: string;
  since: string;
  openedAt: string | null;
  lastSentAt: string | null;
  resolvedAt: string | null;
};

type Attempt = { at: string; ok: boolean; error?: string };

const MIN = 60_000;

/** What each code says, in the words of the message (English: what HQ's server says is English, docs/18). */
export function describe(code: string, name: string): string {
  switch (code) {
    case 'RESTORE_NEEDED':
      return `${name}: its database is not the one HQ knew, so HQ refuses its sales until an admin replaces the server`;
    case 'SILENT':
      return `${name}: has not been heard from`;
    case 'NOT_PULLING':
      return `${name}: is not picking up HQ's changes`;
    case 'MISMATCH':
      return `${name}: its figures and HQ's disagree on a recent day`;
    case 'VERSION_TOO_OLD':
      return `${name}: runs software too old for HQ, nothing is exchanged until it is upgraded`;
    case 'BACKUP_STALE':
      return `${name}: no backup in the last day and a half`;
    case 'BACKUP_FAILED':
      return `${name}: the last backup failed`;
    default:
      return `${name}: ${code}`;
  }
}

export class AlertService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private lastResult: Attempt | null = null;
  private readonly clock: () => Date;

  constructor(
    private readonly db: Database,
    private readonly backups: { status: () => Promise<{ configured: boolean; stale: boolean; lastRun: { ok: boolean } | null }> },
    private readonly options: AlertsOptions,
    private readonly log: Log,
  ) {
    this.clock = options.clock ?? (() => new Date());
  }

  get configured(): boolean {
    return !!this.options.webhookUrl;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.options.everyMs ?? MIN);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What is wrong right now, as the list of problems that deserve a message. */
  async current(): Promise<Current[]> {
    const out: Current[] = [];
    const branches = await branchHealth(this.db, { staleMinutes: this.options.staleMinutes ?? 10, now: this.clock() });
    for (const b of branches)
      for (const code of b.problems)
        if ((ALERT_CODES as readonly string[]).includes(code))
          out.push({ key: `branch:${b.id}:${code}`, code, branchId: b.id, label: describe(code, `${b.name} (${b.code})`) });
    const bp = backupProblem(await this.backups.status());
    if (bp && (ALERT_CODES as readonly string[]).includes(bp))
      out.push({ key: `hq:${bp}`, code: bp, branchId: null, label: describe(bp, 'HQ') });
    return out;
  }

  /** One look: update the alerts, then send what is due. Never throws; two looks never overlap. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.update();
      await this.send();
    } catch (err) {
      this.log.error({ err: err instanceof Error ? err.message : String(err) }, 'the alert watcher failed');
    } finally {
      this.running = false;
    }
  }

  private async update(): Promise<void> {
    const now = this.clock();
    const nowIso = now.toISOString();
    const grace = (this.options.graceMinutes ?? 5) * MIN;
    const current = await this.current(); // read before the transaction opens: nothing slow goes inside it
    const keys = new Set(current.map((c) => c.key));
    await this.db.tx(async (tx) => {
      const open = await tx.all<Row>('SELECT * FROM alerts WHERE resolved_at IS NULL');
      const byKey = new Map(open.map((r) => [r.key, r]));
      for (const c of current) {
        const row = byKey.get(c.key);
        if (!row) {
          await tx.run('INSERT INTO alerts (key, code, branch_id, label, first_seen_at) VALUES (?, ?, ?, ?, ?)', [
            c.key,
            c.code,
            c.branchId,
            c.label,
            nowIso,
          ]);
        } else if (row.opened_at === null && now.getTime() - Date.parse(row.first_seen_at) >= grace) {
          await tx.run('UPDATE alerts SET opened_at = ?, label = ? WHERE id = ?', [nowIso, c.label, row.id]);
        }
      }
      for (const row of open) {
        if (keys.has(row.key)) continue;
        // Over. One that never became an alert just goes away; one that did is announced.
        await tx.run(
          'UPDATE alerts SET resolved_at = ?, resolved_sent_at = CASE WHEN opened_at IS NULL THEN ? ELSE NULL END WHERE id = ?',
          [nowIso, nowIso, row.id],
        );
      }
    });
  }

  /** What is due: new alerts, reminders, and the ones that ended. One message holds them all. */
  private async send(): Promise<void> {
    if (!this.configured) return;
    const now = this.clock();
    const remind = (this.options.remindHours ?? 12) * 60 * MIN;
    const due = await this.db.all<Row>(
      `SELECT * FROM alerts
       WHERE (resolved_at IS NULL AND opened_at IS NOT NULL AND (sent_at IS NULL OR sent_at <= ?))
          OR (resolved_at IS NOT NULL AND opened_at IS NOT NULL AND resolved_sent_at IS NULL)
       ORDER BY id`,
      [new Date(now.getTime() - remind).toISOString()],
    );
    if (due.length === 0) return;
    const lines = due.map((r) => (r.resolved_at ? `Over: ${r.label}` : r.sent_at ? `Still going on: ${r.label}` : `Problem: ${r.label}`));
    const ok = await this.post(
      lines.join('\n'),
      due.map((r) => ({ code: r.code, state: r.resolved_at ? 'over' : 'open' })),
    );
    if (!ok) return; // tried again next minute
    const at = now.toISOString();
    await this.db.tx(async (tx) => {
      for (const r of due) {
        if (r.resolved_at) await tx.run('UPDATE alerts SET resolved_sent_at = ? WHERE id = ?', [at, r.id]);
        else await tx.run('UPDATE alerts SET sent_at = ? WHERE id = ?', [at, r.id]);
      }
    });
  }

  /** Send the owner a message now (for the "send a test" button). */
  async test(): Promise<{ ok: boolean; error?: string }> {
    const ok = await this.post('Test: HQ can reach you. You will be told here when something in the chain is wrong.', [
      { code: 'TEST', state: 'test' },
    ]);
    return ok ? { ok } : { ok, error: this.lastResult?.error };
  }

  private async post(text: string, alerts: { code: string; state: string }[]): Promise<boolean> {
    const url = this.options.webhookUrl!;
    const send = this.options.fetchImpl ?? fetch;
    const plain = this.options.format === 'text';
    try {
      const res = await send(url, {
        method: 'POST',
        headers: plain ? { 'content-type': 'text/plain; charset=utf-8', title: 'HQ alert' } : { 'content-type': 'application/json' },
        body: plain ? text : JSON.stringify({ text: `HQ: ${text}`, content: `HQ: ${text}`, alerts }),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`the address answered ${res.status}`);
      this.lastResult = { at: this.clock().toISOString(), ok: true };
      return true;
    } catch (err) {
      // Never the address: a failed fetch's message can quote it.
      const reason = err instanceof Error && /^the address answered/.test(err.message) ? err.message : 'the address could not be reached';
      this.lastResult = { at: this.clock().toISOString(), ok: false, error: reason };
      this.log.error({ reason }, 'an alert message was not delivered');
      return false;
    }
  }

  async list(q: Queryable = this.db): Promise<{
    channel: { configured: boolean; format: 'json' | 'text'; lastAttempt: Attempt | null; graceMinutes: number; remindHours: number };
    open: AlertView[];
    recent: AlertView[];
  }> {
    const view = (r: Row): AlertView => ({
      id: r.id,
      code: r.code,
      branchId: r.branch_id,
      label: r.label,
      since: r.first_seen_at,
      openedAt: r.opened_at,
      lastSentAt: r.sent_at,
      resolvedAt: r.resolved_at,
    });
    const open = await q.all<Row>('SELECT * FROM alerts WHERE resolved_at IS NULL AND opened_at IS NOT NULL ORDER BY id');
    const recent = await q.all<Row>(
      'SELECT * FROM alerts WHERE resolved_at IS NOT NULL AND opened_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 20',
    );
    return {
      channel: {
        configured: this.configured,
        format: this.options.format ?? 'json',
        lastAttempt: this.lastResult,
        graceMinutes: this.options.graceMinutes ?? 5,
        remindHours: this.options.remindHours ?? 12,
      },
      open: open.map(view),
      recent: recent.map(view),
    };
  }
}
