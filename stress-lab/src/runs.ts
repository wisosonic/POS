import os from 'node:os';
import { parseConfig, previewLoad, type RunConfig } from './config';
import { startRun as realStart, type Live, type RunHandle, type RunOptions } from './engine/run';
import { missingParts, repoRoot } from './paths';
import { deleteRun, newRunId, PID_FILE, readSummary, runDir, saveEnd, saveStart } from './store';

// The one run that may be going at a time (docs/20 §5): starts it, keeps its live state for the screen, saves its report when it ends, and stops it.

export type Starter = (cfg: RunConfig, opts: RunOptions) => RunHandle;

export class RunManager {
  private active: { id: string; cfg: RunConfig; handle: RunHandle } | null = null;

  constructor(private readonly starter: Starter = realStart) {}

  get activeId(): string | null {
    return this.active?.id ?? null;
  }

  live(id: string): Live | null {
    return this.active?.id === id ? this.active.handle.live() : null;
  }

  /** Starts a run. Throws `RunBusy` if one is going, `RunNotPossible` if the other projects are not there. */
  start(input: unknown): { id: string; config: RunConfig } {
    if (this.active) throw new RunBusy(this.active.id);
    const missing = missingParts();
    if (missing.length > 0 && !process.env.STRESS_SKIP_CHECK) throw new RunNotPossible(missing);
    const cfg = parseConfig(input);
    const id = newRunId();
    saveStart(id, cfg);
    const handle = this.starter(cfg, { id, repo: repoRoot(), runDir: runDir(id), pidFile: PID_FILE });
    this.active = { id, cfg, handle };
    handle.done
      .then(({ report, series }) => saveEnd(id, cfg, report, series))
      .catch(() => undefined)
      .finally(() => {
        if (this.active?.id === id) this.active = null;
      });
    return { id, config: cfg };
  }

  /** Ends the traffic of the running run (it still drains and is checked). False if that run is not running. */
  stop(id: string): boolean {
    if (this.active?.id !== id) return false;
    this.active.handle.stop();
    return true;
  }

  remove(id: string): 'deleted' | 'running' | 'missing' {
    if (this.active?.id === id) return 'running';
    return readSummary(id) && deleteRun(id) ? 'deleted' : 'missing';
  }

  /** The lab is closing: stop the chain at once and wait for its programs to be gone. */
  async shutdown(): Promise<void> {
    const a = this.active;
    if (!a) return;
    a.handle.kill();
    await Promise.race([a.handle.done.catch(() => undefined), new Promise((r) => setTimeout(r, 15_000))]);
  }
}

export class RunBusy extends Error {
  constructor(readonly id: string) {
    super(`A run is already going (${id}). Stop it first, or wait for it to end.`);
  }
}
export class RunNotPossible extends Error {
  constructor(readonly missing: string[]) {
    super(`The lab cannot start a chain: ${missing.join('; ')}`);
  }
}

export const machine = () => ({ cores: os.cpus().length, memoryGB: Number((os.totalmem() / 1024 ** 3).toFixed(1)) });
export { previewLoad };
