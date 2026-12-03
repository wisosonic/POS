import {
  INSTANCE_HEADER,
  PROTOCOL_HEADER,
  PROTOCOL_PROBLEM_TEXT,
  protocolProblem,
  readProtocol,
  SYNC_PROTOCOL,
  VERSION_HEADER,
  type ProtocolProblem,
} from '@pos/core/sync';
import { AppError } from '../../errors';
import { APP_VERSION } from '../../version';

// The branch server's calls to HQ (docs/12-sync-and-hq.md §6-7). Over a bad connection every one of them can fail in the ordinary way;
// none of them throws for that: they answer with what happened, and the caller decides what it means.

export type HqBranch = { id: number; code: string; name: string; kind: 'sale' | 'stock' };

/** Accept an HQ address like `https://hq.example.com` or `http://127.0.0.1:4000`. Only the address itself: no sign-in in the URL, no path. */
export function normaliseHqUrl(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new AppError(400, 'VALIDATION', 'That is not an address. Use something like https://hq.example.com');
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:')
    throw new AppError(400, 'VALIDATION', 'The HQ address must start with https:// (or http:// for a test)');
  if (u.username || u.password) throw new AppError(400, 'VALIDATION', 'Do not put a name or password in the address');
  return u.origin;
}

type Fetch = typeof fetch;

/** The headers of every call to HQ: who this branch is, and which version and sync protocol it speaks (so HQ can show it and refuse a mismatch). */
export function hqHeaders(token: string, extra: Record<string, string> = {}, instanceId?: string | null): Record<string, string> {
  return {
    'X-Branch-Token': token,
    // Which database this is (docs/24): HQ refuses a branch whose id differs from the one it knows, so a replacement cannot overwrite the old history.
    ...(instanceId ? { [INSTANCE_HEADER]: instanceId } : {}),
    [PROTOCOL_HEADER]: String(SYNC_PROTOCOL),
    [VERSION_HEADER]: APP_VERSION,
    Accept: 'application/json',
    ...extra,
  };
}

/** Trade the one-time code for the branch's token. Throws an AppError the screen can show. */
export type HqRestore = 'needed' | 'pending' | 'running' | null;

export async function enrolAtHq(
  hqUrl: string,
  code: string,
  fetchImpl: Fetch = fetch,
  instanceId?: string | null,
): Promise<{ token: string; branch: HqBranch; restore: HqRestore }> {
  let res: Response;
  try {
    res = await fetchImpl(`${hqUrl}/api/v1/sync/enrol`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ code, ...(instanceId ? { instance: instanceId } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(502, 'HQ_UNREACHABLE', 'Cannot reach HQ at that address. Check the address and the internet connection.');
  }
  const body = (await res.json().catch(() => ({}))) as {
    token?: string;
    branch?: HqBranch;
    restore?: HqRestore;
    code?: string;
    detail?: string;
  };
  // An HQ older than the branch kinds does not say: every branch was a sale branch then.
  if (res.ok && body.token && body.branch)
    return { token: body.token, branch: { ...body.branch, kind: body.branch.kind ?? 'sale' }, restore: body.restore ?? null };
  if (res.status === 422)
    throw new AppError(422, 'ENROL_CODE_INVALID', body.detail ?? 'That code is wrong, already used or has expired. Ask HQ for a new one.');
  throw new AppError(502, 'HQ_REFUSED', `HQ did not accept the connection (${res.status}).`);
}

/** What HQ says about this branch's request to join (docs/12 §26). Nothing in it is secret. */
export type JoinAnswer =
  | { status: 'pending' }
  | { status: 'declined'; reason: string | null }
  | { status: 'cancelled' | 'expired' }
  | { status: 'accepted'; branch: HqBranch };

/**
 * Ask HQ to let this branch join. `secret` is made here and never leaves except to HQ (which keeps only its hash); once an admin accepts, the same
 * secret is the branch's token. Throws an AppError the screen can show.
 */
export async function askToJoinAtHq(
  hqUrl: string,
  input: { secret: string; name: string; kind: 'sale' | 'stock'; code?: string; note?: string },
  fetchImpl: Fetch = fetch,
): Promise<{ id: number }> {
  let res: Response;
  try {
    res = await fetchImpl(`${hqUrl}/api/v1/sync/requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppError(502, 'HQ_UNREACHABLE', 'Cannot reach HQ at that address. Check the address and the internet connection.');
  }
  const body = (await res.json().catch(() => ({}))) as { id?: number; code?: string; detail?: string };
  if (res.ok && Number.isInteger(body.id)) return { id: body.id as number };
  if (res.status === 429)
    throw new AppError(429, body.code ?? 'REQUESTS_FULL', body.detail ?? 'HQ has too many requests waiting. Try again later.');
  if (res.status === 404 || res.status === 405)
    throw new AppError(502, 'HQ_TOO_OLD', 'That HQ does not take join requests yet. Ask HQ for a one-time code and use “I have a code”.');
  throw new AppError(502, 'HQ_REFUSED', `HQ did not take the request (${res.status}).`);
}

/** Ask how the request is doing. Never throws: a bad connection is an answer too. `unknown` means HQ has no such request (HQ was reset, or it forgot). */
export async function joinStatusAtHq(
  hqUrl: string,
  id: number,
  secret: string,
  signal?: AbortSignal,
  fetchImpl: Fetch = fetch,
): Promise<{ ok: true; answer: JoinAnswer } | { ok: false; error: string; unknown?: boolean }> {
  try {
    const res = await fetchImpl(`${hqUrl}/api/v1/sync/requests/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id, secret }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
    });
    if (res.status === 404) return { ok: false, error: 'HQ does not know this request any more.', unknown: true };
    if (!res.ok) return { ok: false, error: `HQ answered ${res.status}` };
    const body = (await res.json()) as JoinAnswer;
    if (body.status === 'accepted')
      return { ok: true, answer: { status: 'accepted', branch: { ...body.branch, kind: body.branch.kind ?? 'sale' } } };
    return { ok: true, answer: body };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === 'TimeoutError' ? 'HQ did not answer in time' : 'Cannot reach HQ' };
  }
}

/** Withdraw a request that is still waiting. Best effort: if HQ cannot be reached the request simply goes stale there. */
export async function cancelJoinAtHq(hqUrl: string, id: number, secret: string, fetchImpl: Fetch = fetch): Promise<void> {
  try {
    await fetchImpl(`${hqUrl}/api/v1/sync/requests/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ id, secret }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    /* nothing to do: HQ expires it by itself */
  }
}

export type PingResult =
  | {
      ok: true;
      serverTime: string;
      branch: HqBranch;
      /** HQ's latest change number; absent from an older HQ (then the branch always pulls). */ changeSeq?: number;
      /** What HQ says about this branch's history (docs/24): null normally; otherwise the branch must not send anything. Absent from an older HQ. */
      restore: HqRestore;
    }
  /** HQ and this branch no longer understand each other (docs/07 §5): one of them must be upgraded. Sending or pulling would be wrong, so the branch only keeps asking. */
  | { ok: false; refused: false; incompatible: ProtocolProblem; error: string }
  /** HQ does not accept this branch any more (its token was revoked, or the branch was switched off). Retrying will not help. */
  | { ok: false; refused: true; error: string }
  /** The connection, or HQ, is down. Try again later. */
  | { ok: false; refused: false; error: string };

export async function pingHq(
  hqUrl: string,
  token: string,
  signal: AbortSignal,
  fetchImpl: Fetch = fetch,
  instanceId?: string | null,
): Promise<PingResult> {
  try {
    const res = await fetchImpl(`${hqUrl}/api/v1/sync/ping`, {
      headers: hqHeaders(token, {}, instanceId),
      signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    });
    if (res.status === 426) {
      const code = ((await res.json().catch(() => ({}))) as { code?: string }).code;
      const incompatible: ProtocolProblem = code === 'HQ_TOO_OLD' ? 'HQ_TOO_OLD' : 'BRANCH_TOO_OLD';
      return { ok: false, refused: false, incompatible, error: PROTOCOL_PROBLEM_TEXT[incompatible] };
    }
    if (res.status === 401)
      return { ok: false, refused: true, error: 'HQ no longer accepts this branch. Ask HQ for a new code and connect again.' };
    if (!res.ok) return { ok: false, refused: false, error: `HQ answered ${res.status}` };
    const body = (await res.json()) as {
      serverTime: string;
      branch: HqBranch;
      changeSeq?: unknown;
      restore?: unknown;
      protocol?: unknown;
      minBranchProtocol?: unknown;
    };
    // HQ's own answer is checked here too: an HQ that is older than this branch cannot have refused it (it does not know the header).
    const incompatible = protocolProblem(SYNC_PROTOCOL, {
      protocol: readProtocol(body.protocol),
      min: readProtocol(body.minBranchProtocol),
    });
    if (incompatible) return { ok: false, refused: false, incompatible, error: PROTOCOL_PROBLEM_TEXT[incompatible] };
    const changeSeq = Number.isSafeInteger(body.changeSeq) ? (body.changeSeq as number) : undefined;
    const restore: HqRestore = body.restore === 'needed' || body.restore === 'pending' || body.restore === 'running' ? body.restore : null;
    return { ok: true, serverTime: body.serverTime, branch: body.branch, changeSeq, restore };
  } catch (e) {
    return {
      ok: false,
      refused: false,
      error: e instanceof Error && e.name === 'TimeoutError' ? 'HQ did not answer in time' : 'Cannot reach HQ',
    };
  }
}
