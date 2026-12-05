import { parse } from '@pos/core/validate';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { hashPassword } from '../../auth/password';
import { checkPassword } from '../staff/users';
import { branchStaffJson, createBranchStaff, listBranchStaff, resetBranchStaffPassword, updateBranchStaff } from './service';

const idParam = z.object({ id: z.coerce.number().int().min(1) });
const role = z.enum(['manager', 'admin']);
const branchIds = z.array(z.number().int().positive()).max(50);

/** The managers and admins of the branches (QUESTIONS #21 option C, docs/12 §36). Admin only, reading too: the list shows who can sign in where. */
export default async function branchStaffRoutes(app: FastifyInstance) {
  const db = app.database;
  const admin = { preHandler: app.requireStaff('admin') };

  app.get('/branch-staff', admin, async (req) => {
    const q = parse(z.object({ branchId: z.coerce.number().int().positive().optional() }), req.query);
    return { data: await listBranchStaff(db, q.branchId) };
  });

  app.post('/branch-staff', admin, async (req, reply) => {
    const b = parse(
      z.object({
        username: z.string().min(3).max(32),
        name: z.string().trim().min(1).max(100),
        role,
        password: z.string().max(400),
        branchIds,
      }),
      req.body,
    );
    checkPassword(b.password);
    const passwordHash = await hashPassword(b.password); // slow: before the transaction opens
    const id = await app.staffTx(req, (tx) => createBranchStaff(tx, { ...b, passwordHash }));
    return reply.status(201).send(await branchStaffJson(db, id));
  });

  app.patch('/branch-staff/:id', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ name: z.string().trim().min(1).max(100), role, active: z.boolean(), branchIds }).partial(), req.body);
    await app.staffTx(req, (tx) => updateBranchStaff(tx, id, b));
    return branchStaffJson(db, id);
  });

  app.post('/branch-staff/:id/password', admin, async (req) => {
    const { id } = parse(idParam, req.params);
    const b = parse(z.object({ password: z.string().max(400) }), req.body);
    checkPassword(b.password);
    const passwordHash = await hashPassword(b.password);
    await app.staffTx(req, (tx) => resetBranchStaffPassword(tx, id, passwordHash));
    return { ok: true };
  });
}
