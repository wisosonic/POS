import type { HqClient } from './modules/hq/client';

/** Trade a one-time code from HQ's Online shop page for this program's token, and keep the token. The token is never returned or logged. */
export async function enrolWithCode(hq: HqClient, code: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const answer = await hq.call<{ token?: string; detail?: string }>('POST', '/market/enrol', { body: { code }, token: '' });
    if (answer.status !== 200 || !answer.body?.token) return { ok: false, error: answer.body?.detail ?? `HQ answered ${answer.status}` };
    await hq.saveToken(answer.body.token);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'HQ could not be reached' };
  }
}
