import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminAuth, branchAuth, startHq, type Hq } from './helpers';

// Who can reach the branch accounts and the alerts (US-HQ-staff, US-OPS-alerts): the accounts hold password hashes that are sent to branches, so only an
// admin may read or change them; a branch's token and a person with another role open nothing here. Alerts are read by viewers and sent as a test by admins.
let hq: Hq;
const api = '/api/v1';
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const PASS = 'a-long-first-password';
const STRONG = 'a-different-long-password';
const tokens: Record<string, string> = {};
let branchToken = '';

async function signedIn(role: string): Promise<string> {
  const username = `acc.${role}`;
  const made = await hq.http.post(`${api}/users`).set(adminAuth).send({ username, name: role, role, password: PASS });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  const first = await hq.http.post(`${api}/auth/login`).send({ username, password: PASS });
  const changed = await hq.http.post(`${api}/auth/password`).set(bearer(first.body.token)).send({ current: PASS, password: STRONG });
  expect(changed.status).toBe(200);
  return changed.body.token as string;
}

beforeAll(async () => {
  hq = await startHq({ rateLimit: false });
  for (const role of ['viewer', 'catalog', 'hr', 'payroll']) tokens[role] = await signedIn(role);
  // an employee account (self-service only) is made from an employee, never from the staff list
  const emp = await hq.http.post(`${api}/employees`).set(adminAuth).send({ code: 'E1', name: 'An Employee', branchIds: [] });
  const account = await hq.http
    .post(`${api}/employees/${emp.body.id}/account`)
    .set(adminAuth)
    .send({ username: 'acc.employee', password: PASS });
  expect(account.status, JSON.stringify(account.body)).toBe(201);
  const first = await hq.http.post(`${api}/auth/login`).send({ username: 'acc.employee', password: PASS });
  const changed = await hq.http.post(`${api}/auth/password`).set(bearer(first.body.token)).send({ current: PASS, password: STRONG });
  tokens.employee = changed.body.token as string;
  const code = (await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'ACC', name: 'Access shop' })).body.enrolCode as string;
  branchToken = (await hq.http.post(`${api}/sync/enrol`).send({ code })).body.token as string;
});
afterAll(() => hq.close());

const calls = (id: number) =>
  [
    () => hq.http.get(`${api}/branch-staff`),
    () =>
      hq.http
        .post(`${api}/branch-staff`)
        .send({ username: 'nope.one', name: 'N', role: 'admin', password: 'twelve-chars-ok', branchIds: [1] }),
    () => hq.http.patch(`${api}/branch-staff/${id}`).send({ role: 'admin' }),
    () => hq.http.post(`${api}/branch-staff/${id}/password`).send({ password: 'twelve-chars-ok' }),
    () => hq.http.post(`${api}/alerts/test`),
    () => hq.http.put(`${api}/alerts/channel`).send({ url: 'https://chat.example.test/hook/abcdef' }),
    () => hq.http.delete(`${api}/alerts/channel`),
  ] as const;

describe('only an admin reaches the branch accounts (US-HQ-staff)', () => {
  it('every other HQ role is refused, for reading and for changing', async () => {
    const made = await hq.http
      .post(`${api}/branch-staff`)
      .set(adminAuth)
      .send({ username: 'real.mgr', name: 'Real', role: 'manager', password: 'twelve-chars-ok', branchIds: [1] });
    expect(made.status).toBe(201);
    for (const [role, token] of Object.entries(tokens))
      for (const call of calls(made.body.id)) {
        const res = await call().set(bearer(token));
        expect(res.status, `${role} ${res.request.method} ${res.request.url}`).toBe(403);
      }
    // nothing changed
    const list = await hq.http.get(`${api}/branch-staff`).set(adminAuth);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0]).toMatchObject({ username: 'real.mgr', role: 'manager', passwordVersion: 1 });
  });

  it('a branch token and a made-up token open nothing', async () => {
    for (const call of calls(1)) {
      expect((await call().set(branchAuth(branchToken))).status).toBe(401);
      expect((await call().set(bearer('made-up'))).status).toBe(401);
    }
  });

  it('alerts are read by a viewer and never by an employee account, and a test message is for an admin', async () => {
    expect((await hq.http.get(`${api}/alerts`).set(bearer(tokens.viewer!))).status).toBe(200);
    expect((await hq.http.get(`${api}/alerts`).set(bearer(tokens.employee!))).status).toBe(403);
    expect((await hq.http.get(`${api}/alerts`).set(branchAuth(branchToken))).status).toBe(401);
  });
});
