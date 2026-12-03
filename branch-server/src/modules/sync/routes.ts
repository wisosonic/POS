import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse } from '../../util/validate';
import { AppError, E } from '../../errors';
import { enrolAtHq, normaliseHqUrl } from './hqClient';
import { writeAuditQ } from '../audit/service';
import { cancelJoin, checkRequest, joinView, requestJoin } from './join';
import { assertCatalogCanConnect, clearLink, ensureInstanceId, getLink, restartSnapshot, saveLink, syncProgress } from './service';
import { verifyWithHq } from './up';
import { RESTORE_ORDER } from '@pos/core/sync';

const connectBody = z.object({ url: z.string().trim().min(1).max(300), code: z.string().trim().min(6).max(24) });
const requestBody = z.object({
  url: z.string().trim().min(1).max(300),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['sale', 'stock']).default('sale'),
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{1,8}$/, 'Use 1 to 8 letters or digits')
    .optional(),
  note: z.string().trim().max(300).optional(),
});

/**
 * Connecting this branch to HQ (Settings > HQ, admin only). The branch token HQ hands back is stored but NEVER returned, logged or
 * audited: the status answer only says whether the link works.
 */
export default async function syncRoutes(app: FastifyInstance) {
  const db = app.database;
  const admin = { preHandler: app.requireRole('admin') };

  const statusJson = async () => {
    const link = await getLink(db);
    const s = app.sync.status();
    const ctl = await db.one<{ restore_state: string | null; restore_error: string | null; restore_progress: string | null }>(
      'SELECT restore_state, restore_error, restore_progress FROM sync_control WHERE id = 1',
    );
    return {
      // Replacing a lost branch (docs/24): null normally. 'blocked': HQ does not recognise this database; 'pending'/'running': its history is being restored from
      // HQ (nothing is recorded meanwhile); 'failed': the restore cannot be completed. `table` is the one being put back (of `tables`).
      restore: ctl?.restore_state
        ? {
            state: ctl.restore_state,
            error: ctl.restore_error,
            table: ctl.restore_progress ? (JSON.parse(ctl.restore_progress) as { idx: number }).idx : 0,
            tables: RESTORE_ORDER.length,
          }
        : null,
      linked: link !== null,
      hqUrl: link?.hqUrl ?? null,
      branch: link ? { code: link.branch.code, name: link.branch.name } : null,
      connectedAt: link?.connectedAt ?? null,
      state: s.state,
      since: s.since,
      lastOkAt: link?.lastOkAt ?? null,
      lastError: s.lastError ?? link?.lastError ?? null,
      // What HQ said about the last daily control, or why none was sent yet (docs/12 §24).
      control: app.sync.lastControlResult(),
      // What is waiting to go to HQ: the changes recorded since connecting, and the history from before.
      progress: await syncProgress(db),
    };
  };

  app.get('/sync/status', admin, statusJson);

  // Does HQ hold exactly what this branch holds? Compares a fingerprint of every synced table on both sides. Reads whole tables: ask
  // when you want to know, not every minute. `inSync` is true only when nothing is waiting and every table matches.
  app.get('/sync/verify', admin, async () => {
    const link = await getLink(db);
    if (!link) throw E.conflict('NOT_CONNECTED', 'This branch is not connected to HQ');
    const result = await verifyWithHq(db, link);
    if ('error' in result) throw new AppError(502, 'HQ_UNREACHABLE', result.error);
    return result;
  });

  // The admin types HQ's address and the one-time code HQ showed. The branch trades the code for its token, and the loop starts at once.
  app.post('/sync/connect', admin, async (req) => {
    const b = parse(connectBody, req.body);
    const hqUrl = normaliseHqUrl(b.url);
    if (app.catalogGate) await assertCatalogCanConnect(db, hqUrl); // before the one-time code is spent
    // The code is traded together with this database's identity (docs/24): HQ adopts it after "replace", refuses a different database that has history.
    const done = await enrolAtHq(hqUrl, b.code, undefined, await ensureInstanceId(db)); // the network call is made BEFORE the transaction
    await db.tx((tx) => saveLink(tx, req.auth.id, hqUrl, done.token, done.branch, done.restore));
    app.sync.nudge();
    return statusJson();
  });

  // The setup wizard (docs/12 §26): this branch ASKS to join, HQ's admin accepts, and the branch connects by itself. Until then it is not active
  // (no tills). The secret made for the request is never returned: the view says only where the request stands.
  app.get('/sync/request', admin, async () => joinView(db));
  app.post('/sync/request', admin, async (req, reply) => {
    const b = parse(requestBody, req.body);
    const view = await requestJoin(db, req.auth.id, b, { catalogGate: app.catalogGate });
    app.sync.nudge();
    return reply.status(201).send(view);
  });
  // "Check now": the loop asks every few seconds anyway.
  app.post('/sync/request/check', admin, async () =>
    checkRequest(db, { catalogGate: app.catalogGate, onConnected: () => app.sync.nudge() }),
  );
  app.post('/sync/request/cancel', admin, async (req, reply) => {
    await cancelJoin(db, req.auth.id);
    return reply.status(204).send();
  });

  // HQ found a difference (or the admin wants to be sure): send everything again. HQ stores rows with upserts, so this is safe to repeat.
  app.post('/sync/resync', admin, async (req) => {
    const link = await getLink(db);
    if (!link) throw E.conflict('NOT_CONNECTED', 'This branch is not connected to HQ');
    await db.tx(async (tx) => {
      await restartSnapshot(tx);
      await writeAuditQ(tx, { userId: req.auth.id, action: 'hq.resync', entity: 'hq' });
    });
    app.sync.nudge();
    return statusJson();
  });

  // Back to working on its own. HQ keeps what it already has; this branch just stops talking to it.
  app.post('/sync/disconnect', admin, async (req) => {
    await db.tx(async (tx) => {
      // A restore that is stopped by disconnecting leaves a half-filled database, and the history tables cannot be cleaned: it is final for this database.
      await tx.run(
        "UPDATE sync_control SET restore_state = 'failed', restore_error = 'The restore was stopped by disconnecting from HQ. Install a fresh server and replace this branch again.' WHERE id = 1 AND restore_state IN ('pending', 'running')",
      );
      await clearLink(tx, req.auth.id);
    });
    app.sync.nudge();
    return statusJson();
  });
}
