import { newToken } from '@pos/core/credentials';
import { AppError, E } from '../../errors';
import type { Database, Queryable } from '../../db/adapter';
import { nowIso } from '../../util/time';
import { writeAuditQ } from '../audit/service';
import { assertCanBecomeStock } from '../branch/kind';
import { askToJoinAtHq, cancelJoinAtHq, joinStatusAtHq, normaliseHqUrl } from './hqClient';
import { assertCatalogCanConnect, getLink, saveLink } from './service';

// A branch asks to join the chain from its setup wizard (docs/12 §26). It makes a secret, sends HQ a request, and keeps asking how it is doing. When an
// HQ admin accepts, the branch connects with that same secret as its token, and from then on it is an ordinary connected branch. Until then it is
// NOT active: tills cannot be added or enrolled (`assertMayRegisterTills`). A shop that never asks stays standalone and is not held back by any of this.

type Row = {
  hq_url: string;
  request_id: number;
  secret: string;
  name: string;
  kind: 'sale' | 'stock';
  code_wanted: string | null;
  note: string | null;
  requested_by: number | null;
  requested_at: string;
  status: 'pending' | 'declined' | 'failed';
  decline_reason: string | null;
  checked_at: string | null;
  last_error: string | null;
};

/** What the screen sees. The secret is never part of it. */
export type JoinView =
  | { state: 'none' }
  | {
      state: 'pending' | 'declined' | 'failed';
      hqUrl: string;
      name: string;
      kind: 'sale' | 'stock';
      codeWanted: string | null;
      note: string | null;
      requestedAt: string;
      checkedAt: string | null;
      declineReason: string | null;
      error: string | null;
    };

type Fetch = typeof fetch;

async function getJoin(q: Queryable): Promise<Row | null> {
  return (await q.one<Row>('SELECT * FROM hq_request WHERE id = 1')) ?? null;
}

export async function joinView(q: Queryable): Promise<JoinView> {
  const r = await getJoin(q);
  if (!r) return { state: 'none' };
  return {
    state: r.status,
    hqUrl: r.hq_url,
    name: r.name,
    kind: r.kind,
    codeWanted: r.code_wanted,
    note: r.note,
    requestedAt: r.requested_at,
    checkedAt: r.checked_at,
    declineReason: r.decline_reason,
    error: r.last_error,
  };
}

/**
 * Tills can be added and enrolled only once the branch is active. A branch that asked to join and has no answer yet (or was declined) is not: HQ has
 * to accept it first. No request at all (a shop on its own, or one already connected) is not held back.
 */
export async function assertMayRegisterTills(q: Queryable): Promise<void> {
  const r = await getJoin(q);
  if (!r) return;
  throw new AppError(
    409,
    'BRANCH_NOT_ACTIVE',
    r.status === 'declined'
      ? 'HQ declined this branch’s request to join the chain, so tills cannot be added. Ask again or work on your own (Settings > HQ link).'
      : 'This branch has asked to join the chain and HQ has not accepted it yet. Tills can be added as soon as HQ accepts (Settings > HQ link).',
  );
}

export type JoinInput = { url: string; name: string; kind: 'sale' | 'stock'; code?: string; note?: string };

/** Send the request. The network call is made BEFORE anything is written, so a refusal leaves no half-made request behind. */
export async function requestJoin(
  db: Database,
  actorId: number,
  input: JoinInput,
  opts: { catalogGate: boolean; fetchImpl?: Fetch },
): Promise<JoinView> {
  if (await getLink(db)) throw E.conflict('ALREADY_CONNECTED', 'This branch is already connected to HQ.');
  if (await getJoin(db))
    throw E.conflict('REQUEST_EXISTS', 'This branch has already asked to join. Cancel that request first to ask again.');
  const hqUrl = normaliseHqUrl(input.url);
  // Checked now, so a branch that could never be connected (it has products of its own, or has sold and wants to be a warehouse) finds out before asking.
  if (opts.catalogGate) await assertCatalogCanConnect(db, hqUrl);
  if (input.kind === 'stock') await assertCanBecomeStock(db);
  const secret = newToken();
  const made = await askToJoinAtHq(
    hqUrl,
    { secret, name: input.name, kind: input.kind, code: input.code, note: input.note },
    opts.fetchImpl,
  );
  await db.tx(async (tx) => {
    await tx.run(
      `INSERT INTO hq_request (id, hq_url, request_id, secret, name, kind, code_wanted, note, requested_by, requested_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [hqUrl, made.id, secret, input.name, input.kind, input.code?.toUpperCase() ?? null, input.note ?? null, actorId, nowIso()],
    );
    await writeAuditQ(tx, { userId: actorId, action: 'hq.request', entity: 'hq', after: { hqUrl, name: input.name, kind: input.kind } });
  });
  return joinView(db);
}

/**
 * Ask HQ how the request is doing and act on the answer. Called by the sync loop every few seconds and by the screen's "Check now". Never throws:
 * a bad connection leaves the request as it was (and says so in `error`). Accepted means connecting here and now, with the branch's own secret.
 */
export async function checkRequest(
  db: Database,
  opts: { catalogGate: boolean; fetchImpl?: Fetch; signal?: AbortSignal; onConnected?: () => void },
): Promise<JoinView> {
  const row = await getJoin(db);
  if (!row || row.status !== 'pending') return joinView(db);
  const r = await joinStatusAtHq(row.hq_url, row.request_id, row.secret, opts.signal, opts.fetchImpl);
  const mark = (status: Row['status'], fields: { reason?: string | null; error?: string | null } = {}) =>
    db.run('UPDATE hq_request SET status = ?, decline_reason = ?, last_error = ?, checked_at = ? WHERE id = 1', [
      status,
      fields.reason ?? null,
      fields.error ?? null,
      nowIso(),
    ]);
  if (!r.ok) {
    // HQ no longer has the request (it was reset, or it forgot): waiting longer is pointless, ask again.
    if (r.unknown) await mark('failed', { error: 'HQ does not know this request any more. Cancel it and ask again.' });
    else await mark('pending', { error: r.error });
    return joinView(db);
  }
  const a = r.answer;
  if (a.status === 'accepted') {
    const hqBranch = a.branch;
    try {
      if (opts.catalogGate) await assertCatalogCanConnect(db, row.hq_url);
      const connected = await db.tx(async (tx) => {
        if (!(await getJoin(tx))) return false; // the loop and the screen both asked at once, and the other one connected already
        await saveLink(tx, row.requested_by, row.hq_url, row.secret, hqBranch);
        return true;
      });
      if (connected) opts.onConnected?.();
    } catch (e) {
      // HQ said yes but this branch cannot take it (for instance it has products of its own). The screen says why; nothing is half-connected.
      await mark('failed', { error: e instanceof Error ? e.message : 'Could not connect after HQ accepted.' });
    }
  } else if (a.status === 'pending') await mark('pending');
  else if (a.status === 'declined') await mark('declined', { reason: a.reason });
  else
    await mark('failed', {
      error: a.status === 'expired' ? 'HQ let the request expire. Cancel it and ask again.' : 'The request was withdrawn.',
    });
  return joinView(db);
}

/** Withdraw the request (or clear a declined or failed one): back to working on its own, or to asking again. */
export async function cancelJoin(db: Database, actorId: number, opts: { fetchImpl?: Fetch } = {}): Promise<void> {
  const row = await getJoin(db);
  if (!row) return;
  if (row.status === 'pending') await cancelJoinAtHq(row.hq_url, row.request_id, row.secret, opts.fetchImpl); // outside any transaction
  await db.tx(async (tx) => {
    await tx.run('DELETE FROM hq_request WHERE id = 1');
    await writeAuditQ(tx, { userId: actorId, action: 'hq.request-cancel', entity: 'hq' });
  });
}
