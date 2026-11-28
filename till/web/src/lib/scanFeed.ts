import { getScannerInfo, pollScans, type ScannerInfo } from './hardware';

// The screens' side of a scanner that is not a keyboard (docs/19, H4): ask the till's own server for new scans and hand each code to the
// same function a keyboard scan goes to. A keyboard scanner needs none of this: `getScannerInfo` says "not configured" and nothing runs.

export type ScanFeedApi = {
  info(): Promise<Pick<ScannerInfo, 'configured' | 'seq'> | null>;
  poll(after: number, signal: AbortSignal): Promise<{ seq: number; scans: { seq: number; code: string }[] }>;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
};

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done);
  });

export const realScanFeedApi: ScanFeedApi = { info: getScannerInfo, poll: (after, signal) => pollScans(after, 20, signal), sleep };

/**
 * Listen for scans until `signal` aborts. Starts after the newest scan (a reloaded page never replays one). `blocked()` is true while a
 * dialog is open: a scan that arrives then is dropped, as a keyboard scan is. A till program that does not answer is tried again, slowly.
 */
export async function watchScans(
  onScan: (code: string) => void,
  signal: AbortSignal,
  blocked: () => boolean = () => false,
  api: ScanFeedApi = realScanFeedApi,
): Promise<void> {
  const info = await api.info();
  if (!info?.configured || signal.aborted) return; // a keyboard scanner, or no till program: nothing to read
  let after = info.seq;
  let failures = 0;
  while (!signal.aborted) {
    try {
      const answer = await api.poll(after, signal);
      failures = 0;
      after = answer.seq; // also when the till program started again and its numbers began over
      for (const scan of answer.scans) if (!blocked()) onScan(scan.code);
    } catch {
      if (signal.aborted) return;
      await api.sleep(Math.min(5_000, 500 * 2 ** Math.min(failures++, 4)), signal);
    }
  }
}
