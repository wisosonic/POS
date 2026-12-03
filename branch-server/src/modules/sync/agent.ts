import type { Database } from '../../db/adapter';
import { nowIso } from '../../util/time';
import { pingHq, type HqRestore } from './hqClient';
import type { RestoreOutcome } from './restore';
import type { PullOutcome } from './down';
import type { ControlOutcome } from './control';
import type { PushOutcome } from './up';
import type { StatusOutcome } from './status';
import { getLink, recordError, recordOk, type Link } from './service';

// The branch's sync loop (docs/12-sync-and-hq.md §7). It runs inside the branch server, needs nobody, and never touches the sale path:
// it only asks HQ "are you there?" every few seconds, tracks whether HQ is reachable, and, the moment HQ becomes reachable again after an
// outage (or the first time), calls `onReconnect`, which is where the catch-up in both directions starts (P2b, P2c, P2d).
//
//   unlinked  no HQ is set up: the shop works on its own, as before
//   online    HQ answered the last call
//   offline   HQ or the connection is down: ask again with growing waits (3 s up to 30 s), so the first success is noticed quickly
//   refused   HQ no longer accepts this branch (its token was revoked): asking harder will not help, so it only checks once a minute
//   incompatible  HQ and this branch speak different sync protocols (docs/07 §5): nothing is sent or pulled until one is upgraded; it looks once a minute

export type SyncState = 'unlinked' | 'online' | 'offline' | 'refused' | 'incompatible';
export type SyncStatus = { state: SyncState; since: string; lastError: string | null };

export type SyncAgentOptions = {
  db: Database;
  /** Called whenever the state changes (so the screens can show it). */
  onChange?: () => void;
  /** HQ has just become reachable (the first time after connecting, or again after an outage). */
  onReconnect?: (link: Link) => Promise<void> | void;
  /** Send the next batch of this branch's records to HQ (modules/sync/up.ts). Called again and again while it says there is more. */
  push?: (link: Link, signal: AbortSignal) => Promise<PushOutcome>;
  /** Fetch and apply the next page of what HQ owns (modules/sync/down.ts). Called again and again while it says there is more. */
  pull?: (link: Link, signal: AbortSignal) => Promise<PullOutcome>;
  /** Tell HQ what this branch holds, per table and day, so HQ can compare (modules/sync/control.ts). Never throws. Run when everything has been sent. */
  control?: (link: Link, signal: AbortSignal) => Promise<ControlOutcome>;
  /** How often to send the control (default 30 minutes; a first or renewed connection sends one as soon as it has caught up). */
  controlEveryMs?: number;
  /** Tell HQ what is going on here: the tills, today's figures, the backup (modules/sync/status.ts, docs/21). Never throws. Run every `statusEveryMs` while online. */
  status?: (link: Link, signal: AbortSignal) => Promise<StatusOutcome>;
  /** How often to send the status report (default 15 seconds). */
  statusEveryMs?: number;
  /** Fetch the product pictures that products name and this branch lacks (modules/sync/images.ts). Never throws. Run after each pull. */
  fetchImages?: (link: Link, signal: AbortSignal) => Promise<unknown>;
  /** HQ's changes were applied: which tables changed (so the screens can be told). */
  onPulled?: (tables: string[]) => void;
  /** How often to ask while HQ is answering (docs/14 §6: 5 s). */
  intervalMs?: number;
  /** Pull HQ's changes even when the ping says nothing is new, this often (the safety net; 60 s). */
  safetyPullMs?: number;
  /** The wait after a failed call: starts at the first, doubles up to the second. */
  backoffMs?: [number, number];
  refusedRetryMs?: number;
  /** How long to wait before looking again when there is no link. */
  idleMs?: number;
  /** Put this replaced branch's history back from HQ (modules/sync/restore.ts, docs/24). Never throws. Called while the database is pending or running a restore. */
  restore?: (link: Link, signal: AbortSignal) => Promise<RestoreOutcome>;
  /** HQ says this database is not the one it knows (docs/24): note it, so the branch stops recording and sending. */
  markBlocked?: () => Promise<void>;
  /** Ask HQ how this branch's request to join is doing (modules/sync/join.ts). Never throws. Only called while there is no link. */
  checkRequest?: (signal: AbortSignal) => Promise<unknown>;
  /** How often to ask about the request (default 10 s). */
  requestEveryMs?: number;
  fetchImpl?: typeof fetch;
};

export class SyncAgent {
  private current: SyncStatus = { state: 'unlinked', since: nowIso(), lastError: null };
  private running: Promise<void> | null = null;
  private abort = new AbortController();
  private wake: (() => void) | null = null;
  private lastWrite = 0;
  private nudged = false;
  private moreWaiting = false;
  private lastPull = 0;
  private lastControl = 0;
  private lastStatus = 0;
  private lastRequestCheck = 0;
  private statusResult: { at: string; outcome: StatusOutcome } | null = null;
  private control: { at: string; outcome: ControlOutcome } | null = null;

  constructor(private readonly opts: SyncAgentOptions) {}

  status(): SyncStatus {
    return this.current;
  }

  start(): void {
    if (this.running) return;
    this.abort = new AbortController();
    this.running = this.loop().finally(() => (this.running = null));
  }

  async stop(): Promise<void> {
    this.abort.abort();
    this.wake?.();
    await this.running;
  }

  /** Something changed (connected, disconnected): look now instead of waiting for the next round. */
  nudge(): void {
    this.wake?.();
  }

  /** Something worth sending happened (a sale): look soon, after a short pause so a burst of sales travels together. */
  nudgeSoon(): void {
    this.nudged = true;
    this.wake?.();
  }

  private set(state: SyncState, lastError: string | null = null): boolean {
    const changed = this.current.state !== state || this.current.lastError !== lastError;
    if (this.current.state !== state) this.current = { state, since: nowIso(), lastError };
    else this.current = { ...this.current, lastError };
    if (changed) this.opts.onChange?.();
    return changed;
  }

  /**
   * Send batches until nothing is left, or a fair number (so a long backlog does not starve the "are you there?"). Returns what went wrong,
   * or null. A failure is NOT cleared from the outbox: the same batch is simply tried again.
   */
  private async drain(link: Link, changeSeq: number | undefined, sendAllowed = true): Promise<{ error: string; refused?: boolean } | null> {
    // First what HQ has for us (a new exchange rate matters before the next sale), then what we have for HQ.
    // HQ's ping says how far its change log is: ask for changes only when it is ahead of what was applied (or HQ did not say, or the
    // safety interval has passed, or the last round left more).
    let pull = this.opts.pull;
    if (pull) {
      const cursor =
        (await this.opts.db.one<{ down_cursor: number }>('SELECT down_cursor FROM sync_control WHERE id = 1'))?.down_cursor ?? 0;
      const due = Date.now() - this.lastPull >= (this.opts.safetyPullMs ?? 60_000);
      if (changeSeq !== undefined && changeSeq <= cursor && !due) pull = undefined;
      else this.lastPull = Date.now();
    }
    for (let i = 0; pull && i < 40; i++) {
      if (this.abort.signal.aborted) return null;
      const r = await pull(link, this.abort.signal);
      if ('error' in r) return r;
      if (r.changed.length > 0) this.opts.onPulled?.(r.changed);
      if (!r.more) break;
      if (i === 39) this.moreWaiting = true;
    }
    if (pull && this.opts.fetchImages && !this.abort.signal.aborted) await this.opts.fetchImages(link, this.abort.signal);
    const push = sendAllowed ? this.opts.push : undefined; // a branch being restored (or refused by HQ) takes from HQ and sends NOTHING (docs/24)
    if (!push) return null;
    for (let i = 0; i < 40; i++) {
      if (this.abort.signal.aborted) return null;
      const r = await push(link, this.abort.signal);
      if ('error' in r) return r;
      if (!r.more) {
        await this.maybeControl(link);
        return null;
      }
    }
    this.moreWaiting = true;
    return null;
  }

  /**
   * What this round may do (docs/24 §3): `restore` while this fresh database is being filled from HQ (it takes HQ's own data, restores, sends nothing),
   * `hold` while HQ refuses this database or the restore failed (nothing is sent, the screens say why), `normal` otherwise.
   */
  private async restoreMode(link: Link, hq: HqRestore | undefined): Promise<'normal' | 'restore' | 'hold'> {
    const local = link.restoreState ?? null;
    if (local === 'pending' || local === 'running') return 'restore';
    if (local === 'failed' || local === 'blocked') return 'hold';
    if (hq === 'needed' || hq === 'pending' || hq === 'running') {
      await this.opts.markBlocked?.();
      return 'hold';
    }
    return 'normal';
  }

  /** The last status report sent to HQ, or why it could not be. */
  lastStatusResult(): { at: string; outcome: StatusOutcome } | null {
    return this.statusResult;
  }

  /** Now and then, tell HQ what is going on here. A problem is noted, never a failure of the sync (and never a wait for a sale). */
  private async maybeStatus(link: Link): Promise<void> {
    const status = this.opts.status;
    if (!status || this.abort.signal.aborted) return;
    if (Date.now() - this.lastStatus < (this.opts.statusEveryMs ?? 15_000)) return;
    this.lastStatus = Date.now();
    this.statusResult = { at: nowIso(), outcome: await status(link, this.abort.signal) };
  }

  /** What HQ last said about the daily control (or why none was sent), for the branch's own status screen. */
  lastControlResult(): { at: string; outcome: ControlOutcome } | null {
    return this.control;
  }

  /** Everything has been sent: now and then, say what this branch holds so HQ can compare. A problem here is noted, never a failure of the sync. */
  private async maybeControl(link: Link): Promise<void> {
    const control = this.opts.control;
    if (!control || this.abort.signal.aborted) return;
    if (Date.now() - this.lastControl < (this.opts.controlEveryMs ?? 30 * 60_000)) return;
    const outcome = await control(link, this.abort.signal);
    // A control that could not be made now (busy, away) is tried again at the next round, not in half an hour.
    if (!('skipped' in outcome) && !('error' in outcome)) this.lastControl = Date.now();
    this.control = { at: nowIso(), outcome };
  }

  /** Wait, but stop waiting at once if the loop is stopped or nudged. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.abort.signal.removeEventListener('abort', done);
        this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.abort.signal.addEventListener('abort', done);
      this.wake = done;
    });
  }

  private async loop(): Promise<void> {
    const { db } = this.opts;
    const [minDelay, maxDelay] = this.opts.backoffMs ?? [3_000, 30_000];
    const interval = this.opts.intervalMs ?? 5_000;
    let delay = minDelay;
    while (!this.abort.signal.aborted) {
      try {
        const link = await getLink(db);
        if (!link) {
          this.set('unlinked');
          delay = minDelay;
          // A request to join may be waiting for HQ's answer (docs/12 §26): ask now and then. It connects the branch by itself when HQ accepts.
          if (this.opts.checkRequest && Date.now() - this.lastRequestCheck >= (this.opts.requestEveryMs ?? 10_000)) {
            this.lastRequestCheck = Date.now();
            await this.opts.checkRequest(this.abort.signal);
          }
          await this.sleep(this.opts.idleMs ?? 2_000);
          continue;
        }
        const result = await pingHq(link.hqUrl, link.token, this.abort.signal, this.opts.fetchImpl, link.instanceId);
        if (this.abort.signal.aborted) break;
        if (result.ok) {
          const wasOnline = this.current.state === 'online';
          this.set('online');
          delay = minDelay;
          // Write what we know about the link now and then, not on every ask (a write each 10 seconds forever is noise).
          if (!wasOnline || Date.now() - this.lastWrite > 60_000 || link.lastError) {
            await db.tx((tx) => recordOk(tx));
            this.lastWrite = Date.now();
          }
          if (!wasOnline) {
            this.lastPull = 0; // a first or renewed connection always pulls
            this.lastControl = 0; // ...and sends a control as soon as it has caught up
            await this.opts.onReconnect?.(link);
          }
          // Whether this database may send at all (docs/24): a replaced branch is restored from HQ first, and one HQ does not recognise sends nothing.
          const mode = await this.restoreMode(link, result.restore);
          if (mode === 'hold') {
            await this.sleep(interval);
            continue;
          }
          // Send what is waiting: first what changed, then the history from before this branch connected.
          let failed = await this.drain(link, result.changeSeq, mode === 'normal');
          if (mode === 'restore' && !failed && this.opts.restore && !this.abort.signal.aborted) {
            const r = await this.opts.restore(link, this.abort.signal);
            if (!r.finished && r.error) failed = { error: r.error };
            else if (r.finished) this.nudged = true; // the restore is over: send and pull as usual at once
          }
          if (!failed && mode === 'normal') await this.maybeStatus(link); // the owner's board at HQ (docs/21)
          if (failed?.refused) {
            this.set('refused', failed.error);
            await db.tx((tx) => recordError(tx, failed.error));
            await this.sleep(this.opts.refusedRetryMs ?? 60_000);
          } else if (failed) {
            this.set('offline', failed.error);
            await db.tx((tx) => recordError(tx, failed.error));
            await this.sleep(delay);
            delay = Math.min(delay * 2, maxDelay);
          } else if (this.moreWaiting) {
            this.moreWaiting = false; // plenty left: take a breath (so a ping and a sale can get in) and carry on at once
            await this.sleep(0);
          } else {
            await this.sleep(interval);
            // Woken early by a sale: give a burst of them a moment, so they travel together.
            if (this.nudged) {
              this.nudged = false;
              await this.sleep(250);
            }
          }
        } else if ('incompatible' in result) {
          // The shop keeps selling; only the exchange with HQ waits. Whoever upgrades the older side makes this clear by itself.
          this.set('incompatible', result.error);
          if (link.lastError !== result.error) await db.tx((tx) => recordError(tx, result.error));
          await this.sleep(this.opts.refusedRetryMs ?? 60_000);
        } else if (result.refused) {
          this.set('refused', result.error);
          await db.tx((tx) => recordError(tx, result.error));
          await this.sleep(this.opts.refusedRetryMs ?? 60_000);
        } else {
          this.set('offline', result.error);
          if (link.lastError !== result.error) await db.tx((tx) => recordError(tx, result.error));
          await this.sleep(delay);
          delay = Math.min(delay * 2, maxDelay);
        }
      } catch {
        // Whatever went wrong inside the loop (a database busy, a bug), it must not end: look again shortly.
        if (this.abort.signal.aborted) break;
        await this.sleep(minDelay);
      }
    }
  }
}
