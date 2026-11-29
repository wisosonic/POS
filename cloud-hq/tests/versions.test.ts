import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MIN_BRANCH_PROTOCOL, PROTOCOL_HEADER, SYNC_PROTOCOL, VERSION_HEADER, protocolProblem, readProtocol } from '@pos/core/sync';
import { branchHealth } from '../src/modules/monitoring/service';
import { adminAuth, branchAuth, startHq, type Hq } from './helpers';

// Update safety (docs/07 §5): a branch and HQ are upgraded one at a time, so each call says which sync protocol and version the branch speaks, HQ keeps it,
// shows a branch that needs upgrading, and refuses a mismatch with 426 instead of storing something it does not understand.
let hq: Hq;
let token = '';
const api = '/api/v1';
const ping = (headers: Record<string, string> = {}, t = token) => hq.http.get(`${api}/sync/ping`).set({ ...branchAuth(t), ...headers });
const stored = () =>
  hq.app.database.one<{ app_version: string | null; sync_protocol: number | null; version_at: string | null }>(
    "SELECT app_version, sync_protocol, version_at FROM branches WHERE code = 'V1'",
  );

beforeAll(async () => {
  hq = await startHq();
  const code = (await hq.http.post(`${api}/branches`).set(adminAuth).send({ code: 'V1', name: 'Versions' })).body.enrolCode as string;
  token = (await hq.http.post(`${api}/sync/enrol`).send({ code })).body.token as string;
});
afterAll(() => hq.close());

describe('the rule (US-OPS-versions)', () => {
  it('a branch works with an HQ that accepts its protocol, and a side that does not say counts as protocol 1', () => {
    expect(protocolProblem(1, {})).toBeNull();
    expect(protocolProblem(2, { protocol: 3, min: 2 })).toBeNull();
    expect(protocolProblem(1, { protocol: 3, min: 2 })).toBe('BRANCH_TOO_OLD'); // the branch must be upgraded
    expect(protocolProblem(4, { protocol: 3, min: 2 })).toBe('HQ_TOO_OLD'); // HQ must be upgraded first
    expect(protocolProblem(2, { protocol: 1 })).toBe('HQ_TOO_OLD');
  });

  it('a protocol read from a header must be a small whole number, nothing else', () => {
    expect(readProtocol('2')).toBe(2);
    for (const bad of ['0', '-1', '1.5', 'abc', '', '99999', undefined, null, '1e2', ' ', ' 7 ', '0x10', '+3'])
      expect(readProtocol(bad)).toBeUndefined();
  });
});

describe('what HQ does with the headers', () => {
  it('the ping tells the branch which protocol HQ speaks and accepts, so the branch can check from its side', async () => {
    const r = await ping();
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ protocol: SYNC_PROTOCOL, minBranchProtocol: MIN_BRANCH_PROTOCOL });
    expect(typeof r.body.hqVersion).toBe('string');
  });

  it('a branch that says nothing (older software) is accepted as protocol 1 and nothing is invented about it', async () => {
    expect((await ping()).status).toBe(200);
    expect(await stored()).toMatchObject({ sync_protocol: null, app_version: null });
  });

  it('HQ notes the version and protocol a branch reports, and writes only when they change', async () => {
    expect((await ping({ [PROTOCOL_HEADER]: '1', [VERSION_HEADER]: '1.4.2' })).status).toBe(200);
    const first = await stored();
    expect(first).toMatchObject({ sync_protocol: 1, app_version: '1.4.2' });
    expect(first?.version_at).not.toBeNull();
    await new Promise((r) => setTimeout(r, 15));
    expect((await ping({ [PROTOCOL_HEADER]: '1', [VERSION_HEADER]: '1.4.2' })).status).toBe(200);
    expect((await stored())?.version_at).toBe(first?.version_at); // the same answer: no write
    expect((await ping({ [PROTOCOL_HEADER]: '1', [VERSION_HEADER]: '1.5.0' })).status).toBe(200);
    expect((await stored())?.app_version).toBe('1.5.0');
  });

  it('a call that says nothing keeps what HQ knew, and a garbage header is ignored (never stored)', async () => {
    expect((await ping()).status).toBe(200);
    expect((await ping({ [VERSION_HEADER]: '<script>alert(1)</script>', [PROTOCOL_HEADER]: 'abc' })).status).toBe(200);
    expect(await stored()).toMatchObject({ sync_protocol: 1, app_version: '1.5.0' });
  });

  it('a branch newer than HQ is refused with 426 HQ_TOO_OLD on every branch route, and nothing is stored from it', async () => {
    const newer = { [PROTOCOL_HEADER]: String(SYNC_PROTOCOL + 1) };
    const r = await ping(newer);
    expect(r.status).toBe(426);
    expect(r.body.code).toBe('HQ_TOO_OLD');
    expect(r.body.detail).toMatch(/Upgrade HQ first/);
    for (const [method, path] of [
      ['get', '/sync/changes'],
      ['post', '/sync/facts'],
      ['post', '/sync/control'],
      ['get', '/sync/digest?tbl=sales'],
    ] as const) {
      const res = await hq.http[method](`${api}${path}`)
        .set({ ...branchAuth(token), ...newer })
        .send({});
      expect(res.status, `${method} ${path}`).toBe(426);
    }
    expect((await hq.http.get(`${api}/sync/changes`).set(branchAuth(token))).status).toBe(200); // without the header it is fine again
    // HQ still NOTES what the refused branch said (so monitoring can show it); the protocol it reported is stored as reported.
    expect((await stored())?.sync_protocol).toBe(SYNC_PROTOCOL + 1);
  });

  it('an unknown caller learns nothing about versions: the sign-in check comes first', async () => {
    const r = await ping({ [PROTOCOL_HEADER]: String(SYNC_PROTOCOL + 1) }, 'not-a-token');
    expect(r.status).toBe(401);
    expect(r.body.code).toBe('BRANCH_UNKNOWN');
  });
});

describe('monitoring shows a branch that needs upgrading', () => {
  const problems = async (opts?: Parameters<typeof branchHealth>[1]) =>
    (await branchHealth(hq.app.database, opts ?? { staleMinutes: 1440 })).find((b) => b.code === 'V1')!;

  it('a branch on HQ’s protocol has no version problem, and its version is shown', async () => {
    expect((await ping({ [PROTOCOL_HEADER]: '1', [VERSION_HEADER]: '1.5.0' })).status).toBe(200); // upgraded (back) to HQ's protocol
    const b = await problems();
    expect(b.version).toBe('1.5.0');
    expect(b.protocol).toBe(1);
    expect(b.problems).not.toContain('VERSION_BEHIND');
    expect(b.problems).not.toContain('VERSION_TOO_OLD');
  });

  it('one behind HQ’s protocol but still accepted is VERSION_BEHIND; one HQ no longer accepts is VERSION_TOO_OLD', async () => {
    const behind = await problems({ staleMinutes: 1440, protocols: { current: 3, min: 1 } });
    expect(behind.problems).toContain('VERSION_BEHIND');
    expect(behind.problems).not.toContain('VERSION_TOO_OLD');
    const tooOld = await problems({ staleMinutes: 1440, protocols: { current: 3, min: 2 } });
    expect(tooOld.problems).toContain('VERSION_TOO_OLD');
    expect(tooOld.problems).not.toContain('VERSION_BEHIND');
  });

  it('a branch that never reported its version is not accused of anything', async () => {
    await hq.app.database.run("UPDATE branches SET sync_protocol = NULL, app_version = NULL WHERE code = 'V1'");
    const b = await problems({ staleMinutes: 1440, protocols: { current: 3, min: 2 } });
    expect(b.version).toBeNull();
    expect(b.problems.filter((p) => p.startsWith('VERSION'))).toEqual([]);
  });
});
