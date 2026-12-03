import { AppError } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { MAX_BATCH_ROWS, MAX_CHANGES_PAGE, MIN_BRANCH_PROTOCOL, SYNC_PROTOCOL, type Fact } from '@pos/core/sync';
import { APP_VERSION } from '../../version';
import { cancelRequest, createRequest, requestStatus } from '../branches/requests';
import { enrolBranch, INSTANCE_ID, type ResolvedBranch } from '../branches/service';
import { completeRestore, restorePlan, restoreRows, RESTORE_PAGE, startRestore } from '../restore/service';
import { mimeOfStored, STORED_NAME } from '../catalog/images';
import { reconcile } from '../facts/control';
import { saveStatus, statusReportSchema } from '../monitoring/live';
import { applyFacts, changesAfter, tableDigest } from '../facts/service';

const LIMIT = { max: 10, timeWindow: '1 minute' };

/**
 * A branch whose database is not the one HQ knows, or whose history is being restored, may NOT send facts: HQ stores them with an upsert by (branch_id, id), so a
 * fresh database starting again at sale 1 would silently replace the old sales (docs/24 §1). Pulling HQ's own data and the ping stay open, so the branch can say why.
 */
export function refuseWhileRestoring(branch: ResolvedBranch): void {
  if (!branch.restoreState) return;
  throw new AppError(
    409,
    'BRANCH_RESTORE_REQUIRED',
    branch.restoreState === 'needed'
      ? 'HQ does not recognise this database as the one this branch has been using, so it takes nothing from it (it would overwrite the branch’s history). An HQ admin has to replace this branch’s server (Branches).'
      : 'This branch’s history is being restored from HQ. Nothing is taken from it until that has finished.',
    { restore: branch.restoreState },
  );
}

/**
 * What a branch server calls (docs/12-sync-and-hq.md §6-7). The branch signs in with its own token (`X-Branch-Token`), never a person's.
 * P2a: connecting and "are you there?". The data both ways comes next (P2b, P2c).
 */
export default async function syncRoutes(app: FastifyInstance) {
  const db = app.database;
  const branch = { preHandler: app.branchOnly };

  // The ONE open door of the sync side: the one-time code (about 49 bits, single use, 30 minutes, rate limited) is the credential,
  // like a sign-in. It answers with the branch's token, once.
  app.post('/sync/enrol', { config: { rateLimit: LIMIT } }, async (req) => {
    const { code, instance } = parse(
      z.object({ code: z.string().trim().min(6).max(24), instance: z.string().regex(INSTANCE_ID).optional() }),
      req.body,
    );
    const done = await db.tx((tx) => enrolBranch(tx, code, instance));
    return { token: done.token, branch: done.branch, restore: done.restore };
  });

  // A branch asks to join (docs/12 §26): three more open doors, all bounded. The request carries a secret the BRANCH made (HQ keeps its hash); when an
  // admin accepts, that secret becomes the branch's token. The same answer for a wrong id and a wrong secret; small bodies; per-address limits.
  const secret = z.string().regex(/^[A-Za-z0-9_-]{32,80}$/, 'Not a valid secret');
  const requestId = z.number().int().positive();
  app.post('/sync/requests', { config: { rateLimit: LIMIT }, bodyLimit: 4 * 1024 }, async (req) => {
    const b = parse(
      z.object({
        secret,
        name: z.string().trim().min(1).max(100),
        kind: z.enum(['sale', 'stock']).default('sale'),
        code: z
          .string()
          .trim()
          .regex(/^[A-Za-z0-9]{1,8}$/)
          .optional(),
        note: z.string().trim().max(300).optional(),
      }),
      req.body,
    );
    const made = await db.tx((tx) =>
      createRequest(tx, { secret: b.secret, name: b.name, kind: b.kind, codeWanted: b.code, note: b.note, fromAddress: req.ip }),
    );
    return { id: made.id };
  });
  app.post('/sync/requests/status', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } }, bodyLimit: 1024 }, async (req) => {
    const b = parse(z.object({ id: requestId, secret }), req.body);
    return db.tx((tx) => requestStatus(tx, b.id, b.secret));
  });
  app.post('/sync/requests/cancel', { config: { rateLimit: LIMIT }, bodyLimit: 1024 }, async (req, reply) => {
    const b = parse(z.object({ id: requestId, secret }), req.body);
    await db.tx((tx) => cancelRequest(tx, b.id, b.secret));
    return reply.status(204).send();
  });

  // A batch of what the branch recorded (docs/12-sync-and-hq.md §3). Stored with upserts in ONE transaction, so sending it again after a lost
  // answer changes nothing. `branch_id` comes from the token. The answer says how many rows were applied; the branch then clears them.
  const factRow = z.object({
    tbl: z.string().max(40),
    pk: z.number(),
    op: z.enum(['u', 'd']),
    row: z.record(z.string(), z.union([z.number(), z.string(), z.null()])).optional(),
  });
  app.post('/sync/facts', { ...branch, bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    refuseWhileRestoring(req.branch);
    const b = parse(z.object({ rows: z.array(factRow).max(MAX_BATCH_ROWS) }), req.body);
    const applied = await db.tx((tx) => applyFacts(tx, req.branch.id, b.rows as Fact[]));
    return { applied };
  });

  // What the branch holds, per table and day (docs/12 §24). HQ compares it with its own copy and keeps the result. The figures are small numbers
  // (a count and a sum per table per day); the branch id comes from the token.
  const control = z.object({
    days: z
      .array(
        z.object({
          day: z.string().max(10),
          tables: z.record(z.string().max(40), z.object({ n: z.number().int().min(0), s: z.number().int() })),
        }),
      )
      .min(1)
      .max(31),
  });
  app.post('/sync/control', branch, async (req) => {
    refuseWhileRestoring(req.branch);
    const b = parse(control, req.body);
    const done = await db.tx((tx) => reconcile(tx, req.branch.id, b.days));
    return { checked: done.checked, mismatched: done.mismatched };
  });

  // What HQ owns, after a number: the branch applies the page in order and asks again (docs/12 §15).
  app.get('/sync/changes', branch, async (req) => {
    const q = parse(
      z.object({
        cursor: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(MAX_CHANGES_PAGE).default(MAX_CHANGES_PAGE),
      }),
      req.query,
    );
    // Remember how far this branch has been SERVED (the page's `next`; it applies the page in one transaction and asks again from there, so a
    // lower number next time means it did not apply it): monitoring says how far behind a branch is from this.
    const page = await changesAfter(db, req.branch.id, q.cursor, q.limit);
    await db.run('UPDATE branches SET down_cursor = ?, down_cursor_at = ? WHERE id = ?', [
      page.next,
      new Date().toISOString(),
      req.branch.id,
    ]);
    return page;
  });

  // A product picture, by the name the product carries (docs/12 §19). The name is made from the file's own content, so the branch can check
  // what it received against the name. Only names of that one shape are served, never a path.
  app.get('/sync/images/:name', branch, async (req, reply) => {
    const { name } = parse(z.object({ name: z.string().max(60) }), req.params);
    const mime = STORED_NAME.test(name) ? mimeOfStored(name) : null;
    if (!mime) throw new AppError(404, 'NOT_FOUND', 'No such picture');
    let bytes: Buffer;
    try {
      bytes = await readFile(join(app.uploadsDir, name));
    } catch {
      throw new AppError(404, 'NOT_FOUND', 'No such picture');
    }
    return reply.header('Cache-Control', 'private, max-age=31536000, immutable').type(mime).send(bytes);
  });

  // What HQ holds of one table for the calling branch, as a fingerprint (count, highest id, checksum): the branch compares it with its own.
  app.get('/sync/digest', branch, async (req) => {
    const { tbl } = parse(z.object({ tbl: z.string().max(40) }), req.query);
    return { tbl, ...(await tableDigest(db, req.branch.id, tbl)) };
  });

  // Replacing a lost branch (docs/24): HQ gives the branch's own history back, only while an admin has replaced its server and only to that branch.
  // The plan first (what there is, and which users and warehouses the rows point at), then each table's rows in id order, then the branch's own
  // fingerprints: only when they equal HQ's mirror does HQ accept the branch's facts again.
  app.get('/sync/restore/plan', branch, async (req) => restorePlan(db, req.branch.id));
  app.get('/sync/restore/rows', branch, async (req) => {
    const q = parse(
      z.object({
        tbl: z.string().max(40),
        after: z.coerce.number().int().min(0).default(0),
        limit: z.coerce.number().int().min(1).max(RESTORE_PAGE).default(RESTORE_PAGE),
      }),
      req.query,
    );
    return restoreRows(db, req.branch.id, q.tbl, q.after, q.limit);
  });
  app.post('/sync/restore/start', branch, async (req) => {
    await db.tx((tx) => startRestore(tx, req.branch.id));
    return { ok: true };
  });
  app.post('/sync/restore/complete', { ...branch, bodyLimit: 64 * 1024 }, async (req) => {
    const b = parse(
      z.object({
        digests: z.record(
          z.string().max(40),
          z.object({ count: z.number().int().min(0), maxPk: z.number().int().min(0), checksum: z.string().max(20) }),
        ),
      }),
      req.body,
    );
    await db.tx((tx) => completeRestore(tx, req.branch.id, b.digests));
    return { ok: true };
  });

  // What is going on at the branch right now (docs/21): its tills, today's figures, its backup. HQ keeps only the latest (the owner's live board); the branch id comes from the token.
  app.post('/sync/status', { ...branch, bodyLimit: 256 * 1024 }, async (req) => {
    refuseWhileRestoring(req.branch);
    const report = parse(statusReportSchema, req.body);
    await db.tx((tx) => saveStatus(tx, req.branch.id, report));
    return { ok: true };
  });

  // "Are you there?" The branch asks every few seconds; the first answer after an outage is the signal to catch up.
  // docs/14 §6: it also says how far HQ's change log has got (`changeSeq`), so a branch pulls only when that is ahead of what it applied.
  app.get('/sync/ping', branch, async (req) => {
    // Only the lines this branch can see: another branch's price override must not make this one ask again and again.
    const last = await db.one<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM change_log WHERE branch_id IS NULL OR branch_id = ?', [
      req.branch.id,
    ]);
    // `protocol` and `minBranchProtocol` let a branch check, from its side, that it still understands this HQ (docs/07 §5).
    return {
      ok: true,
      serverTime: new Date().toISOString(),
      branch: req.branch,
      restore: req.branch.restoreState, // null normally; the branch must not send while it is not (docs/24)
      changeSeq: last?.seq ?? 0,
      protocol: SYNC_PROTOCOL,
      minBranchProtocol: MIN_BRANCH_PROTOCOL,
      hqVersion: APP_VERSION,
    };
  });
}
