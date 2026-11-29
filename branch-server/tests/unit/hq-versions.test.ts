import { describe, it, expect } from 'vitest';
import { PROTOCOL_HEADER, SYNC_PROTOCOL, VERSION_HEADER } from '@pos/core/sync';
import { hqHeaders, pingHq } from '../../src/modules/sync/hqClient';
import { APP_VERSION } from '../../src/version';

// Update safety (docs/07 §5), the branch's side: every call to HQ says which version and sync protocol this branch speaks, and the ping notices
// an HQ it can no longer work with (from HQ's refusal, or from what HQ says about itself).
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ok = { serverTime: '2026-11-29T10:00:00.000Z', branch: { id: 1, code: 'B', name: 'B', kind: 'sale' }, changeSeq: 5 };
const ping = (answer: () => Response) =>
  pingHq('http://hq.test', 'tok', new AbortController().signal, (async () => answer()) as typeof fetch);

describe('US-OPS-versions: the branch side', () => {
  it('every call to HQ carries the token, the sync protocol and the version, and nothing else about the PC', () => {
    const h = hqHeaders('secret-token');
    expect(h['X-Branch-Token']).toBe('secret-token');
    expect(h[PROTOCOL_HEADER]).toBe(String(SYNC_PROTOCOL));
    expect(h[VERSION_HEADER]).toBe(APP_VERSION);
    expect(Object.keys(h).sort()).toEqual(['Accept', 'X-Branch-Token', PROTOCOL_HEADER, VERSION_HEADER].sort());
    expect(hqHeaders('t', { 'Content-Type': 'application/json' })['Content-Type']).toBe('application/json');
  });

  it('the version is a short plain string (it is sent to HQ and shown there)', () => {
    expect(APP_VERSION).toMatch(/^[0-9A-Za-z.+-]{1,40}$/);
  });

  it('a normal answer, including one from an older HQ that does not say its protocol, is fine', async () => {
    expect(await ping(() => json(ok))).toMatchObject({ ok: true, changeSeq: 5 });
    expect(await ping(() => json({ ...ok, protocol: SYNC_PROTOCOL, minBranchProtocol: SYNC_PROTOCOL }))).toMatchObject({ ok: true });
  });

  it('HQ refusing this branch with 426 BRANCH_TOO_OLD is "incompatible", never "refused" (which would stop it for good)', async () => {
    const r = await ping(() => json({ code: 'BRANCH_TOO_OLD' }, 426));
    expect(r).toMatchObject({ ok: false, refused: false, incompatible: 'BRANCH_TOO_OLD' });
    expect((r as { error: string }).error).toMatch(/Upgrade the branch server/);
  });

  it('426 HQ_TOO_OLD says HQ has to be upgraded first', async () => {
    const r = await ping(() => json({ code: 'HQ_TOO_OLD' }, 426));
    expect(r).toMatchObject({ incompatible: 'HQ_TOO_OLD' });
    expect((r as { error: string }).error).toMatch(/Upgrade HQ first/);
  });

  it('an HQ that only accepts newer branches says so in its ping, and the branch notices on its own', async () => {
    expect(await ping(() => json({ ...ok, protocol: SYNC_PROTOCOL + 1, minBranchProtocol: SYNC_PROTOCOL + 1 }))).toMatchObject({
      ok: false,
      incompatible: 'BRANCH_TOO_OLD',
    });
  });

  it('a garbage protocol in HQ’s answer is ignored, not trusted', async () => {
    expect(await ping(() => json({ ...ok, protocol: '99999', minBranchProtocol: 'x' }))).toMatchObject({ ok: true });
  });

  it('a revoked token (401) and a broken HQ (500) keep their own meanings', async () => {
    expect(await ping(() => json({}, 401))).toMatchObject({ ok: false, refused: true });
    expect(await ping(() => json({}, 500))).toMatchObject({ ok: false, refused: false, error: 'HQ answered 500' });
  });
});
