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
    expect(JSON.stringify(list.body)).not.toContain('services/T000');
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

describe('the address can be set on the screen, and is never shown (US-OPS-alerts)', () => {
  const SCREEN_URL = 'https://chat.example.test/hook/screen-secret-key-2';
  it('a screen address wins over the settings file, shows only its host, and can be taken away', async () => {
    expect((await hq.http.put(`${api}/alerts/channel`).set(adminAuth).send({ url: 'http://chat.example.test/hook/x' })).status).toBe(400); // https only
    expect((await hq.http.put(`${api}/alerts/channel`).set(adminAuth).send({ url: 'not an address' })).status).toBe(400);
    expect((await hq.http.put(`${api}/alerts/channel`).send({ url: SCREEN_URL })).status).toBe(401);

    const saved = await hq.http.put(`${api}/alerts/channel`).set(adminAuth).send({ url: SCREEN_URL, format: 'text' });
    expect(saved.status).toBe(200);
    expect(saved.body.channel).toMatchObject({ configured: true, source: 'screen', host: 'chat.example.test', format: 'text' });
    expect(JSON.stringify(saved.body)).not.toContain('screen-secret-key-2');
    expect(JSON.stringify((await hq.http.get(`${api}/alerts`).set(adminAuth)).body)).not.toContain('screen-secret-key-2');

    sent = [];
    expect((await hq.http.post(`${api}/alerts/test`).set(adminAuth)).status).toBe(200);
    expect(sent[0]!.url).toBe(SCREEN_URL); // the screen's address was used, in the screen's format (plain text, not JSON)
    expect(sent[0]!.body).toContain('Test');
    expect(() => JSON.parse(sent[0]!.body)).toThrow();

    const removed = await hq.http.delete(`${api}/alerts/channel`).set(adminAuth);
    expect(removed.body.channel).toMatchObject({ configured: true, source: 'settings file', host: 'hooks.example.test' });
    sent = [];
    await hq.http.post(`${api}/alerts/test`).set(adminAuth);
    expect(sent[0]!.url).toBe(SECRET_URL);

    const audit = JSON.stringify(await hq.app.database.all('SELECT * FROM hq_audit'));
    expect(audit).not.toContain('screen-secret-key-2');
    expect(audit).toContain('alerts.channel');
  });
});

describe('a branch asking to join is told to the owner (US-OPS-alerts)', () => {
  it('at once, with only plain characters of what the request said, and again when it is answered', async () => {
    sent = [];
    await hq.app.database.run(
      `INSERT INTO branch_requests (secret_hash, name, kind_wanted, status, created_at) VALUES (?, ?, 'sale', 'pending', ?)`,
      ['hash-of-a-secret-1', 'Dekwaneh <!channel> @here [click](http://evil.example) shop', at(400).toISOString()],
    );
    await tickAt(400); // no waiting: it is not a fault
    expect(texts()).toHaveLength(1);
    const first = texts()[0]!;
    expect(first).toContain('New: a new branch is asking to join the chain: Dekwaneh');
    for (const bad of ['<', '>', '@', '://', '[', ']', '!', '(', ')'])
      expect(
        first.replace('Still going on: Alert shop (AL1): has not been heard from', '').replace('New:', '').replace('HQ:', ''),
      ).not.toContain(bad);
    await tickAt(401);
    expect(sent).toHaveLength(1); // not every minute
    await hq.app.database.run("UPDATE branch_requests SET status = 'accepted' WHERE secret_hash = 'hash-of-a-secret-1'");
    await tickAt(402);
    expect(texts()).toHaveLength(2);
    expect(texts()[1]).toContain('Answered:');
  });
});

describe('a till with something wrong is told to the owner (US-OPS-alerts, docs/21)', () => {
  const report = (minutes: number, tills: unknown[]) =>
    hq.app.database.run(
      `INSERT INTO branch_status (branch_id, reported_at, body) VALUES (?, ?, ?)
       ON CONFLICT (branch_id) DO UPDATE SET reported_at = excluded.reported_at, body = excluded.body`,
      [branchId, at(minutes).toISOString(), JSON.stringify({ tills })],
    );
  const till = (alerts: string[]) => ({ code: 'T1', name: 'Front <!channel> till', alerts });

  it('after the grace period, with the till named in plain characters', async () => {
    await seen(498);
    await tickAt(498); // the branch is back: what was said earlier is over
    await tickAt(499);
    sent = [];
    await seen(500);
    await report(500, [till(['REGISTER_OPEN_LONG', 'PRINT_FAILING'])]);
    await tickAt(500); // watched
    expect(sent).toHaveLength(0);
    await seen(506);
    await report(506, [till(['REGISTER_OPEN_LONG', 'PRINT_FAILING'])]);
    await tickAt(506);
    expect(texts()).toHaveLength(1);
    const text = texts()[0]!;
    expect(text).toContain('Alert shop (AL1), till Front channel till: its register has been open for over 14 hours');
    expect(text).toContain('receipts are not printing');
    expect(text).not.toContain('<');
    expect(text).not.toContain('!');
  });

  it('a report that has gone stale neither repeats nor ends them, and a fresh one that is clean ends them', async () => {
    await seen(520);
    await tickAt(520); // the till report is 14 minutes old: unsure, not over
    expect(sent).toHaveLength(1);
    expect(texts().filter((t) => t.startsWith('Over')).length).toBe(0);
    await seen(525);
    await report(525, [till(['REGISTER_OPEN_LONG'])]); // the printing problem is gone
    await tickAt(525);
    const over = texts().filter((t) => t.includes('Over:'));
    expect(over).toHaveLength(1);
    expect(over[0]).toContain('receipts are not printing');
    expect(over[0]).not.toContain('open for over 14 hours');
  });

  it('a till alert code the branch invents is ignored', async () => {
    await seen(540);
    await report(540, [till(['SOMETHING_NEW'])]);
    await tickAt(540); // the register alert from before is over now; the invented code is nothing
    expect(texts().at(-1)).toContain('Over:');
    const before = sent.length;
    await seen(550);
    await report(550, [till(['SOMETHING_NEW'])]);
    await tickAt(550);
    await seen(560);
    await report(560, [till(['SOMETHING_NEW'])]);
    await tickAt(560);
    expect(sent.length).toBe(before);
  });
});
