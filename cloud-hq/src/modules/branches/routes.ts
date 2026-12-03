import { parse } from '@pos/core/validate';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { acceptRequest, declineRequest, listRequests } from './requests';
import { createBranch, listBranches, newEnrolCodeFor, replaceBranch, revokeBranch, updateBranch } from './service';

const createBody = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{1,8}$/, 'Use 1 to 8 letters or digits'),
  name: z.string().trim().min(1).max(100),
  // a sale branch has tills and sells; a stock branch is a warehouse with no tills (docs/15 §3)
  kind: z.enum(['sale', 'stock']).default('sale'),
});
const patchBody = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  active: z.boolean().optional(),
  kind: z.enum(['sale', 'stock']).optional(),
});

const acceptBody = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9]{1,8}$/, 'Use 1 to 8 letters or digits'),
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['sale', 'stock']),
});
const declineBody = z.object({ reason: z.string().trim().max(200).optional() });

/** Managing branches: HQ staff only (interim: the HQ admin token; HQ users come with P3). */
export default async function branchRoutes(app: FastifyInstance) {
  const db = app.database;
  const view = { preHandler: app.requireStaff('viewer') };
  const admin = { preHandler: app.requireStaff('admin') };
  const idOf = (req: { params: unknown }) => Number((req.params as { id: string }).id);

  app.get('/branches', view, async () => ({ data: await listBranches(db) }));

  // The one-time code is shown here once; the branch's admin types it at the branch (Settings > HQ).
  app.post('/branches', admin, async (req, reply) => {
    const b = parse(createBody, req.body);
    const created = await app.staffTx(req, (tx) => createBranch(tx, b));
    return reply.status(201).send({ branch: created.branch, enrolCode: created.enrolCode, expiresAt: created.expiresAt });
  });

  app.patch('/branches/:id', admin, async (req) => {
    const b = parse(patchBody, req.body);
    await app.staffTx(req, (tx) => updateBranch(tx, idOf(req), b));
    return { data: (await listBranches(db)).find((x) => x.id === idOf(req)) };
  });

  app.post('/branches/:id/enrol-code', admin, async (req) => {
    const issued = await app.staffTx(req, (tx) => newEnrolCodeFor(tx, idOf(req)));
    return { enrolCode: issued.code, expiresAt: issued.expiresAt };
  });

  // Branches that asked to join from their own setup wizard (docs/12 §26). An admin decides; accepting creates the branch and connects it.
  app.get('/branch-requests', view, async () => ({ data: await listRequests(db) }));
  app.post('/branch-requests/:id/accept', admin, async (req, reply) => {
    const b = parse(acceptBody, req.body);
    const branch = await app.staffTx(req, (tx) => acceptRequest(tx, idOf(req), b));
    return reply.status(201).send({ branch });
  });
  app.post('/branch-requests/:id/decline', admin, async (req, reply) => {
    const b = parse(declineBody, req.body ?? {});
    await app.staffTx(req, (tx) => declineRequest(tx, idOf(req), b.reason ?? null));
    return reply.status(204).send();
  });

  // Replace a branch's server (docs/24): the old token stops, a one-time code is made for the NEW server, and the branch's history is restored to it from HQ.
  app.post('/branches/:id/replace', admin, async (req) => {
    const issued = await app.staffTx(req, (tx) => replaceBranch(tx, idOf(req)));
    return { enrolCode: issued.code, expiresAt: issued.expiresAt };
  });

  // The branch's token stops working at once; it has to connect again with a new code.
  app.post('/branches/:id/revoke', admin, async (req, reply) => {
    await app.staffTx(req, (tx) => revokeBranch(tx, idOf(req)));
    return reply.status(204).send();
  });
}
