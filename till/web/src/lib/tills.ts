// The health and activity of the tills, as the branch server answers it (docs/21-till-and-branch-activity.md; GET /terminals/activity and /terminals/:id/activity).

export type TillState = 'online' | 'away' | 'offline' | 'notSetUp' | 'off';
export type TillAlert = 'OFFLINE_WITH_MONEY' | 'REGISTER_OPEN_LONG' | 'PRINT_FAILING' | 'PRINTER_AGENT_OFFLINE';

export type TillActivity = {
  id: number;
  code: string;
  name: string;
  state: TillState;
  lastHeardAt: string | null;
  register: null | { sessionId: number; openedAt: string; openedBy: string | null; openMinutes: number };
  today: {
    sales: number;
    totalLbp: number;
    averageBasketLbp: number;
    voids: number;
    returns: number;
    returnedLbp: number;
    customerPayments: number;
    customerPaymentsLbp: number;
    lastSaleAt: string | null;
    lastSaleBy: string | null;
  };
  printing: {
    mode: 'server' | 'agent';
    agentOnline: boolean | null;
    agentSeenAt: string | null;
    failedRecently: number;
    lastError: string | null;
  };
  alerts: TillAlert[];
};

export type TillsSummary = {
  tills: number;
  online: number;
  away: number;
  offline: number;
  notSetUp: number;
  registersOpen: number;
  salesToday: number;
  totalTodayLbp: number;
  withAlerts: number;
};

export type TillEvent = {
  kind: 'sale' | 'return' | 'customerPayment' | 'cashMovement' | 'expense' | 'registerOpened' | 'registerClosed' | 'printFailed';
  at: string;
  id: number;
  user?: string | null;
  ref?: number;
  totalLbp?: number;
  restLbp?: number;
  items?: number;
  methods?: string[];
  customer?: string | null;
  voided?: boolean;
  saleRef?: number;
  valueLbp?: number;
  amount?: number;
  currency?: string;
  type?: 'in' | 'out' | 'transfer';
  reason?: string;
  title?: string;
  error?: string | null;
  saleId?: number | null;
};

export type TillDetail = {
  generatedAt: string;
  till: TillActivity;
  balances: { method: string; currency: string; opening: number; expected: number }[];
  hourly: { hour: number; sales: number; totalLbp: number }[];
  events: TillEvent[];
};

export type Tone = 'ok' | 'warn' | 'danger' | '';

/** The words and the colour for a till's state. The texts are written out so the dictionary test finds them. */
export const STATE_INFO: Record<TillState, { label: string; tone: Tone }> = {
  online: { label: 'Online', tone: 'ok' },
  away: { label: 'Away', tone: 'warn' },
  offline: { label: 'Offline', tone: 'danger' },
  notSetUp: { label: 'Not set up', tone: '' },
  off: { label: 'Switched off', tone: '' },
};

export const ALERT_TEXT: Record<TillAlert, string> = {
  OFFLINE_WITH_MONEY: 'The till has stopped answering while its register is open.',
  REGISTER_OPEN_LONG: 'Its register has been open for more than 14 hours.',
  PRINT_FAILING: 'A receipt did not print in the last 30 minutes.',
  PRINTER_AGENT_OFFLINE: 'Its print agent is not answering.',
};

/** How long ago, in the units a person reads: seconds, minutes, hours. `null` is "never". */
export function agoParts(iso: string | null, now = Date.now()): { unit: 'now' | 's' | 'min' | 'h' | 'd' | 'never'; n: number } {
  if (!iso) return { unit: 'never', n: 0 };
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 5) return { unit: 'now', n: 0 };
  if (seconds < 60) return { unit: 's', n: seconds };
  if (seconds < 3600) return { unit: 'min', n: Math.floor(seconds / 60) };
  if (seconds < 86_400) return { unit: 'h', n: Math.floor(seconds / 3600) };
  return { unit: 'd', n: Math.floor(seconds / 86_400) };
}

export const clockTime = (iso: string): string =>
  new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** How long a register has been open: 95 minutes -> "1 h 35 min". */
export function openFor(minutes: number): { h: number; min: number } {
  return { h: Math.floor(minutes / 60), min: minutes % 60 };
}

/** The tills that need a look first, then the ones in use, then the quiet ones; the order inside each group is the till's own. */
export function orderTills(list: TillActivity[]): TillActivity[] {
  const rank = (t: TillActivity) =>
    t.state === 'off' ? 5 : t.alerts.length > 0 ? 0 : t.register ? 1 : t.state === 'notSetUp' ? 4 : t.state === 'online' ? 2 : 3;
  return [...list].sort((a, b) => rank(a) - rank(b) || a.id - b.id);
}
