// How numbers and times are written on the screen.

export const num = (n: number, digits = 0) => n.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 });

export const ms = (n: number) =>
  n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)} s` : `${n >= 100 ? Math.round(n) : n.toFixed(1)} ms`;

/** 75 -> "1:15", 3700 -> "1:01:40". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

export const when = (t: number) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

export const PHASES: Record<string, string> = {
  preparing: 'Preparing',
  'starting-hq': 'Starting HQ',
  'starting-branches': 'Starting the branches',
  connecting: 'Connecting to HQ',
  'loading-catalog': 'Loading the catalog',
  'preparing-tills': 'Preparing the tills',
  running: 'Running the traffic',
  draining: 'Letting the branches catch up',
  verifying: 'Checking the money',
  'cleaning up': 'Cleaning up',
};
export const phaseName = (p: string) => PHASES[p] ?? p;

export const OP_NAMES: Record<string, string> = {
  sale: 'Sale',
  return: 'Return',
  customerPayment: 'Customer payment',
  dashboard: 'Manager’s dashboard',
  branchReport: 'Branch report (all history)',
  hqRead: 'HQ report',
  backup: 'Backup, taken while selling',
};
