import type { Database, Queryable } from '@pos/core/adapter';
import { REPORT_FRESH_SECONDS } from '../monitoring/live';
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
  // a till, as its branch reports it (docs/21): told only while the branch's report is fresh
  'TILL_OFFLINE_WITH_MONEY',
  'TILL_REGISTER_OPEN_LONG',
  'TILL_PRINT_FAILING',
  'TILL_PRINTER_AGENT_OFFLINE',
] as const;

/** The codes a branch's status report gives each till, and the code each becomes here. */
const TILL_CODES: Record<string, string> = {
  OFFLINE_WITH_MONEY: 'TILL_OFFLINE_WITH_MONEY',
  REGISTER_OPEN_LONG: 'TILL_REGISTER_OPEN_LONG',
  PRINT_FAILING: 'TILL_PRINT_FAILING',
  PRINTER_AGENT_OFFLINE: 'TILL_PRINTER_AGENT_OFFLINE',
};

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

/** Text that someone else typed, made safe for a chat message: letters, digits, spaces and a few marks only (no links, mentions or markup), and short. */
export const plain = (text: string): string =>
  text
    .replace(/[^\p{L}\p{N} ,'_-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

/** What each code says, in the words of the message (English: what HQ's server says is English, docs/18). */
export function describe(code: string, name: string): string {
  switch (code) {
    case 'JOIN_REQUEST':
      return `a new branch is asking to join the chain: ${name}. An HQ admin accepts or declines it on the Branches page`;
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
    case 'TILL_OFFLINE_WITH_MONEY':
      return `${name}: stopped answering while its register is open`;
    case 'TILL_REGISTER_OPEN_LONG':
      return `${name}: its register has been open for over 14 hours`;
    case 'TILL_PRINT_FAILING':
      return `${name}: receipts are not printing`;
    case 'TILL_PRINTER_AGENT_OFFLINE':
      return `${name}: its print agent is not answering`;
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

  /** Where messages go now: the address an admin saved on the screen, else the one in the settings file. The address is never returned by anything. */
  async channel(q: Queryable = this.db): Promise<{ url: string; format: 'json' | 'text'; source: 'screen' | 'settings file' } | null> {
    const saved = await q.one<{ url: string; format: 'json' | 'text' }>('SELECT url, format FROM alert_channel WHERE id = 1');
    if (saved) return { url: saved.url, format: saved.format, source: 'screen' };
    if (this.options.webhookUrl) return { url: this.options.webhookUrl, format: this.options.format ?? 'json', source: 'settings file' };
    return null;
  }

  async isConfigured(): Promise<boolean> {
    return (await this.channel()) !== null;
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
    return (await this.look()).items;
  }

  /** `items`: what is wrong now. `unsure`: branches whose till report is too old to say (their till alerts are neither raised nor ended). */
  private async look(): Promise<{ items: Current[]; unsure: Set<number> }> {
    const out: Current[] = [];
    const unsure = new Set<number>();
    const branches = await branchHealth(this.db, { staleMinutes: this.options.staleMinutes ?? 10, now: this.clock() });
    for (const b of branches)
      for (const code of b.problems)
        if ((ALERT_CODES as readonly string[]).includes(code))
          out.push({ key: `branch:${b.id}:${code}`, code, branchId: b.id, label: describe(code, `${plain(b.name)} (${plain(b.code)})`) });
    // The tills, from each branch's latest status report. A branch that stopped reporting is told as SILENT; its tills' alerts are then held, not ended.
    const reports = await this.db.all<{ branch_id: number; reported_at: string; body: string }>(
      'SELECT branch_id, reported_at, body FROM branch_status',
    );
    const byBranch = new Map(reports.map((r) => [r.branch_id, r]));
    const now = this.clock().getTime();
    for (const b of branches) {
      const row = byBranch.get(b.id);
      let tills: { code?: unknown; name?: unknown; alerts?: unknown }[] | null = null;
      if (row && now - Date.parse(row.reported_at) <= REPORT_FRESH_SECONDS * 1000) {
        try {
          const parsed = (JSON.parse(row.body) as { tills?: unknown }).tills;
          if (Array.isArray(parsed)) tills = parsed;
        } catch {
          tills = null;
        }
      }
      if (tills === null) {
        unsure.add(b.id);
        continue;
      }
      for (const t of tills) {
        if (!Array.isArray(t.alerts)) continue;
        for (const a of t.alerts) {
          const code = typeof a === 'string' ? TILL_CODES[a] : undefined;
          if (!code) continue;
          // the till's name was typed at the branch: plain characters only
          const who = `${plain(b.name)} (${plain(b.code)}), till ${plain(String(t.name ?? t.code ?? ''))}`;
          out.push({ key: `till:${b.id}:${plain(String(t.code ?? ''))}:${code}`, code, branchId: b.id, label: describe(code, who) });
        }
      }
    }
    // A branch asking to join (docs/12 §35). Its name was typed by whoever filled in the form at the branch: only plain characters go into a message.
    const requests = await this.db.all<{ id: number; name: string }>(
      "SELECT id, name FROM branch_requests WHERE status = 'pending' ORDER BY id",
    );
    for (const r of requests)
      out.push({ key: `request:${r.id}`, code: 'JOIN_REQUEST', branchId: null, label: describe('JOIN_REQUEST', plain(r.name)) });
    const bp = backupProblem(await this.backups.status());
    if (bp && (ALERT_CODES as readonly string[]).includes(bp))
      out.push({ key: `hq:${bp}`, code: bp, branchId: null, label: describe(bp, 'HQ') });
    return { items: out, unsure };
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
    const { items: current, unsure } = await this.look(); // read before the transaction opens: nothing slow goes inside it
    const keys = new Set(current.map((c) => c.key));
    await this.db.tx(async (tx) => {
      const open = await tx.all<Row>('SELECT * FROM alerts WHERE resolved_at IS NULL');
      const byKey = new Map(open.map((r) => [r.key, r]));
      for (const c of current) {
        const row = byKey.get(c.key);
        if (!row) {
          // Something that is not a fault (a branch asking to join) is announced at once: there is nothing to wait out.
          await tx.run('INSERT INTO alerts ("key", code, branch_id, label, first_seen_at, opened_at) VALUES (?, ?, ?, ?, ?, ?)', [
            c.key,
            c.code,
            c.branchId,
            c.label,
            nowIso,
            c.code === 'JOIN_REQUEST' ? nowIso : null,
          ]);
        } else if (row.opened_at === null && now.getTime() - Date.parse(row.first_seen_at) >= grace) {
          await tx.run('UPDATE alerts SET opened_at = ?, label = ? WHERE id = ?', [nowIso, c.label, row.id]);
        }
      }
      for (const row of open) {
        if (keys.has(row.key)) continue;
        if (row.key.startsWith('till:') && unsure.has(Number(row.key.split(':')[1]))) continue; // no fresh report: not known to be over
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
    const channel = await this.channel();
    if (!channel) return;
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
    const words = (code: string) =>
      code === 'JOIN_REQUEST'
        ? { over: 'Answered', still: 'Still waiting', first: 'New' }
        : { over: 'Over', still: 'Still going on', first: 'Problem' };
    const lines = due.map((r) => {
      const w = words(r.code);
      return r.resolved_at ? `${w.over}: ${r.label}` : r.sent_at ? `${w.still}: ${r.label}` : `${w.first}: ${r.label}`;
    });
    const ok = await this.post(
      channel,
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
    const channel = await this.channel();
    if (!channel) return { ok: false, error: 'no address is set' };
    const ok = await this.post(channel, 'Test: HQ can reach you. You will be told here when something in the chain is wrong.', [
      { code: 'TEST', state: 'test' },
    ]);
    return ok ? { ok } : { ok, error: this.lastResult?.error };
  }

  private async post(
    channel: { url: string; format: 'json' | 'text' },
    text: string,
    alerts: { code: string; state: string }[],
  ): Promise<boolean> {
    const url = channel.url;
    const send = this.options.fetchImpl ?? fetch;
    const plain = channel.format === 'text';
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
    channel: {
      configured: boolean;
      source: 'screen' | 'settings file' | null;
      /** The host only: the rest of the address usually carries the key. */
      host: string | null;
      format: 'json' | 'text';
      lastAttempt: Attempt | null;
      graceMinutes: number;
      remindHours: number;
    };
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
    const channel = await this.channel(q);
    const open = await q.all<Row>('SELECT * FROM alerts WHERE resolved_at IS NULL AND opened_at IS NOT NULL ORDER BY id');
    const recent = await q.all<Row>(
      'SELECT * FROM alerts WHERE resolved_at IS NOT NULL AND opened_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 20',
    );
    return {
      channel: {
        configured: channel !== null,
        source: channel?.source ?? null,
        host: channel ? new URL(channel.url).host : null,
        format: channel?.format ?? 'json',
        lastAttempt: this.lastResult,
        graceMinutes: this.options.graceMinutes ?? 5,
        remindHours: this.options.remindHours ?? 12,
      },
      open: open.map(view),
      recent: recent.map(view),
    };
  }
}
