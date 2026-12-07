import type { Database } from '@pos/core/adapter';
import { BackupError, createBackup, listBackups, type BackupResult } from './backup';

export type BackupSettings = { dir?: string; copyDir?: string; passphrase?: string; at: string; keep: number };
type Log = { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };

const RETRY_AFTER_MS = 30 * 60_000;
const day = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Runs and schedules the shop's backups: once a day from `at` on (and as soon as the machine is back, if it was off), one at a time, never throwing out of the timer. */
export class BackupService {
  private running: Promise<BackupResult> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastAttempt = 0;
  last: { at: string; ok: boolean; file?: string; error?: string } | null = null;

  constructor(
    private readonly database: Database,
    readonly settings: BackupSettings,
    private readonly log: Log = { info: () => undefined, error: () => undefined },
    private readonly clock: () => Date = () => new Date(),
  ) {}

  get configured() {
    return !!this.settings.dir;
  }

  run(): Promise<BackupResult> {
    if (!this.settings.dir) return Promise.reject(new BackupError('NOT_CONFIGURED', 'Backups are not set up: set BACKUP_DIR'));
    if (this.running) return this.running;
    this.lastAttempt = this.clock().getTime();
    this.running = createBackup(this.database, {
      dir: this.settings.dir,
      copyDir: this.settings.copyDir,
      passphrase: this.settings.passphrase,
      keep: this.settings.keep,
      now: this.clock(),
    })
      .then((r) => {
        this.last = { at: new Date().toISOString(), ok: true, file: r.file };
        this.log.info({ file: r.file, bytes: r.bytes, copyError: r.copyError }, 'shop backup done');
        return r;
      })
      .catch((err: Error) => {
        this.last = { at: new Date().toISOString(), ok: false, error: err.message };
        this.log.error({ err }, 'shop backup failed');
        throw err;
      })
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  async due(): Promise<boolean> {
    if (!this.settings.dir || this.running) return false;
    const now = this.clock();
    if (now.getTime() - this.lastAttempt < RETRY_AFTER_MS) return false;
    const [h, m] = this.settings.at.split(':').map(Number) as [number, number];
    if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return false;
    const latest = (await listBackups(this.settings.dir))[0];
    return !latest || day(new Date(latest.modifiedAt)) !== day(now);
  }

  start(everyMs = 60_000) {
    if (!this.configured || this.timer) return;
    const tick = () =>
      void this.due()
        .then((due) => (due ? this.run().catch(() => undefined) : undefined))
        .catch(() => undefined);
    this.timer = setInterval(tick, everyMs);
    this.timer.unref();
    tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
