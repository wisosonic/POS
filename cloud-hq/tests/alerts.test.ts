import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, startHq, type Hq } from './helpers';

// Telling the owner (US-OPS-alerts, docs/17 §5a): a problem has to last before anyone is told, is told once, repeated now and then, and announced
// when it is over; a failed message is retried; the address never leaves the server.
const api = '/api/v1';
const SECRET_URL = 'https://hooks.example.test/services/T000/B000/very-secret-key';

let hq: Hq;
let now = new Date('2026-12-05T10:00:00Z');
const at = (minutes: number) => new Date(new Date('2026-12-05T10:00:00Z').getTime() + minutes * 60_000);
let sent: { body: string; url: string }[] = [];
let failNext = 0;
let branchId = 0;

const fakeFetch = (async (url: string, init: { body: string }) => {
  if (failNext > 0) {
    failNext -= 1;
    throw new Error(`connect failed to ${url}`); // a real failure quotes the address: it must not travel on
  }
  sent.push({ url, body: init.body });
  return { ok: true, status: 200 } as Response;
}) as unknown as typeof fetch;

const seen = (minutes: number) =>
  hq.app.database.run('UPDATE branches SET last_seen_at = ? WHERE id = ?', [at(minutes).toISOString(), branchId]);
const tickAt = async (minutes: number) => {
  now = at(minutes);
  await hq.app.alerts.tick();
};
const texts = () => sent.map((s) => JSON.parse(s.body).text as string);

beforeAll(async () => {
  hq = await startHq({ alerts: { webhookUrl: SECRET_URL, fetchImpl: fakeFetch, clock: () => now, graceMinutes: 5, remindHours: 1 } });
  const made = await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'AL1', name: 'Alert shop' });
  await hq.http.post(`${api}/sync/enrol`).send({ code: made.body.enrolCode });
  branchId = (await hq.app.database.one<{ id: number }>("SELECT id FROM branches WHERE code = 'AL1'"))!.id;
  await seen(0);
});
afterAll(() => hq.close());

describe('the owner is told (US-OPS-alerts)', () => {
  it('a branch that is fine causes no message', async () => {
    await tickAt(1);
    expect(sent).toHaveLength(0);
  });

  it('a problem that clears before the grace period is never announced', async () => {
    await tickAt(20); // silent since minute 0: watched, not told
    expect(sent).toHaveLength(0);
    await seen(21);
    await tickAt(22); // back
    expect(sent).toHaveLength(0);
    expect(await hq.app.database.one<{ n: number }>('SELECT COUNT(*) AS n FROM alerts WHERE opened_at IS NOT NULL')).toEqual({ n: 0 });
  });

  it('a problem that lasts is told once, and not again every minute', async () => {
    await tickAt(40); // silent again (last seen minute 21): watched
    await tickAt(46); // lasted five minutes: told
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('Alert shop (AL1)');
    expect(texts()[0]).toContain('has not been heard from');
    await tickAt(47);
    await tickAt(50);
    expect(sent).toHaveLength(1);
  });

  it('is repeated after the reminder time, and says when it is over', async () => {
    await tickAt(120); // more than an hour after the first message
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain('Still going on');
    await seen(121);
    await tickAt(122);
    expect(texts()).toHaveLength(3);
    expect(texts()[2]).toContain('Over: Alert shop (AL1)');
    await tickAt(123);
    expect(sent).toHaveLength(3);
  });

  it('a message that could not be sent is tried again, and nothing about the address leaks', async () => {
    sent = [];
    await tickAt(200); // silent again
    failNext = 1;
    await tickAt(206); // told? no: the send fails
    expect(sent).toHaveLength(0);
    const list = await hq.http.get(`${api}/alerts`).set(adminAuth);
    expect(list.body.channel.lastAttempt).toMatchObject({ ok: false, error: 'the address could not be reached' });
    expect(list.body.open).toHaveLength(1); // it is shown on the screen even though the message did not go
    await tickAt(207); // retried
    expect(texts()).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('very-secret-key');
    expect(JSON.stringify(list.body)).not.toContain('hooks.example');
    const audit = await hq.app.database.all('SELECT * FROM hq_audit');
    expect(JSON.stringify(audit)).not.toContain('very-secret-key');
  });
});

describe('the routes (US-OPS-alerts)', () => {
  it('only a signed-in person reads them, only an admin sends a test', async () => {
    expect((await hq.http.get(`${api}/alerts`)).status).toBe(401);
    expect((await hq.http.post(`${api}/alerts/test`)).status).toBe(401);
    sent = [];
    const res = await hq.http.post(`${api}/alerts/test`).set(adminAuth);
    expect(res.status).toBe(200);
    expect(texts()[0]).toContain('Test');
  });

  it('with no address set, alerts are still kept and shown, a test says it is not set up, and nothing is sent', async () => {
    let sentBare = 0;
    const bare = await startHq({
      alerts: {
        graceMinutes: 0,
        clock: () => now,
        fetchImpl: (async () => {
          sentBare += 1;
          return { ok: true, status: 200 } as Response;
        }) as unknown as typeof fetch,
      },
    });
    try {
      const made = await bare.http.post(`${api}/branches`).set(adminAuth).send({ code: 'B0', name: 'Bare' });
      await bare.http.post(`${api}/sync/enrol`).send({ code: made.body.enrolCode });
      await bare.app.database.run("UPDATE branches SET last_seen_at = '2026-12-05T09:00:00Z' WHERE code = 'B0'");
      now = at(300);
      await bare.app.alerts.tick();
      await bare.app.alerts.tick();
      const list = await bare.http.get(`${api}/alerts`).set(adminAuth);
      expect(list.body.channel.configured).toBe(false);
      expect(list.body.open).toHaveLength(1);
      expect((await bare.http.post(`${api}/alerts/test`).set(adminAuth)).body.code).toBe('ALERTS_NOT_CONFIGURED');
      expect(sentBare).toBe(0);
    } finally {
      await bare.close();
    }
  });
});
