// When each till was last heard from (docs/21-till-and-branch-activity.md §1). Kept in the server's memory, not in the database: a till's heartbeat comes every few seconds,
// and that must not become a write every few seconds. After a restart every till reads "not heard yet" until its next heartbeat.

/** Heard within this long: online. */
export const ONLINE_SECONDS = 20;
/** Heard within this long: away. Beyond it: offline. */
export const AWAY_SECONDS = 300;

export type TillState = 'online' | 'away' | 'offline' | 'notSetUp' | 'off';

export class TillWatch {
  private readonly heard = new Map<string, number>();
  /** When this server started: a till that has not been heard since then has been silent for at least this long. */
  readonly startedAt: number;

  constructor(private readonly clock: () => number = Date.now) {
    this.startedAt = clock();
  }

  /** The till with this code answered just now (its heartbeat, or any request). */
  heardFrom(code: string): void {
    this.heard.set(code, this.clock());
  }

  /** The last time, in epoch milliseconds, or null if not since this server started. */
  lastHeard(code: string): number | null {
    return this.heard.get(code) ?? null;
  }

  /** How long the till has been silent, in seconds: since its last answer, or since the server started if it has never answered. */
  silentSeconds(code: string, now = this.clock()): number {
    return Math.max(0, Math.round((now - (this.heard.get(code) ?? this.startedAt)) / 1000));
  }

  /** Online, away or offline, from how long it has been silent. */
  stateOf(code: string, now = this.clock()): 'online' | 'away' | 'offline' {
    const heard = this.heard.get(code);
    if (heard === undefined) return 'offline';
    const age = (now - heard) / 1000;
    return age <= ONLINE_SECONDS ? 'online' : age <= AWAY_SECONDS ? 'away' : 'offline';
  }
}
