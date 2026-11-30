import { describe, expect, it } from 'vitest';
import { agoParts, ALERT_TEXT, openFor, orderTills, STATE_INFO, type TillActivity, type TillState } from '../src/lib/tills';

// The wording and the order of the tills activity pages (docs/21-till-and-branch-activity.md).
const till = (over: Partial<TillActivity> & { id: number }): TillActivity => ({
  code: `T${over.id}`,
  name: `Till ${over.id}`,
  state: 'online',
  lastHeardAt: null,
  register: null,
  today: {
    sales: 0,
    totalLbp: 0,
    averageBasketLbp: 0,
    voids: 0,
    returns: 0,
    returnedLbp: 0,
    customerPayments: 0,
    customerPaymentsLbp: 0,
    lastSaleAt: null,
    lastSaleBy: null,
  },
  printing: { mode: 'server', agentOnline: null, agentSeenAt: null, failedRecently: 0, lastError: null },
  alerts: [],
  ...over,
});
const open = { sessionId: 1, openedAt: '2026-11-30T08:00:00Z', openedBy: 'Sara', openMinutes: 30 };

describe('US-activity: how long ago', () => {
  const now = Date.parse('2026-11-30T12:00:00.000Z');
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();

  it('says "never" for a time that is not known', () => {
    expect(agoParts(null, now)).toEqual({ unit: 'never', n: 0 });
  });

  it('is "now" for the last few seconds, then seconds, minutes, hours and days', () => {
    expect(agoParts(at(2), now).unit).toBe('now');
    expect(agoParts(at(12), now)).toEqual({ unit: 's', n: 12 });
    expect(agoParts(at(59), now)).toEqual({ unit: 's', n: 59 });
    expect(agoParts(at(60), now)).toEqual({ unit: 'min', n: 1 });
    expect(agoParts(at(5 * 60 + 40), now)).toEqual({ unit: 'min', n: 5 });
    expect(agoParts(at(3 * 3600 + 5), now)).toEqual({ unit: 'h', n: 3 });
    expect(agoParts(at(3 * 86_400), now)).toEqual({ unit: 'd', n: 3 });
  });

  it('never goes negative when a clock is a little ahead', () => {
    expect(agoParts(new Date(now + 5000).toISOString(), now).unit).toBe('now');
  });

  it('splits minutes into hours and minutes', () => {
    expect(openFor(0)).toEqual({ h: 0, min: 0 });
    expect(openFor(95)).toEqual({ h: 1, min: 35 });
    expect(openFor(14 * 60 + 1)).toEqual({ h: 14, min: 1 });
  });
});

describe('US-activity: the words for a till', () => {
  it('every state has a label and a tone, and an answering till is the only green one', () => {
    const states: TillState[] = ['online', 'away', 'offline', 'notSetUp', 'off'];
    for (const s of states) expect(STATE_INFO[s].label.length).toBeGreaterThan(2);
    expect(STATE_INFO.online.tone).toBe('ok');
    expect(STATE_INFO.away.tone).toBe('warn');
    expect(STATE_INFO.offline.tone).toBe('danger');
    expect(states.filter((s) => STATE_INFO[s].tone === 'ok')).toEqual(['online']);
  });

  it('every alert the server can raise has a sentence', () => {
    for (const a of ['OFFLINE_WITH_MONEY', 'REGISTER_OPEN_LONG', 'PRINT_FAILING', 'PRINTER_AGENT_OFFLINE'] as const)
      expect(ALERT_TEXT[a]).toMatch(/\.$/);
  });
});

describe('US-activity: which tills come first', () => {
  it('the ones that need a look, then the ones in use, then the answering, the silent, and the unset ones; switched-off last', () => {
    const order = orderTills([
      till({ id: 1, state: 'off' }),
      till({ id: 2, state: 'notSetUp' }),
      till({ id: 3, state: 'offline' }),
      till({ id: 4, state: 'online' }),
      till({ id: 5, state: 'online', register: open }),
      till({ id: 6, state: 'offline', register: open, alerts: ['OFFLINE_WITH_MONEY'] }),
    ]).map((t) => t.id);
    expect(order).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it('keeps a till’s own order inside a group, and does not change the list it was given', () => {
    const list = [till({ id: 9 }), till({ id: 2 }), till({ id: 5 })];
    expect(orderTills(list).map((t) => t.id)).toEqual([2, 5, 9]);
    expect(list.map((t) => t.id)).toEqual([9, 2, 5]);
  });
});
