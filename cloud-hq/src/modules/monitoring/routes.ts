import { E } from '@pos/core/errors';
import { parse } from '@pos/core/validate';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { liveBoard } from './live';
import { branchHealth } from './service';

/** The chain's health for the owner (docs/12 §32, P7): every branch's reachability, how far behind it is, whether it agrees with HQ, and HQ's own backup. */
export default async function monitoringRoutes(app: FastifyInstance) {
  const db = app.database;
  const view = { preHandler: app.requireStaff('viewer') };

  app.get('/monitoring/branches', view, async (req) => {
    const q = parse(z.object({ staleMinutes: z.coerce.number().int().min(1).max(1440).default(10) }), req.query);
    const branches = await branchHealth(db, { staleMinutes: q.staleMinutes });
    const backup = await app.backups.status();
    const backupProblem = backup.configured
      ? backup.stale
        ? 'BACKUP_STALE'
        : backup.lastRun && !backup.lastRun.ok
          ? 'BACKUP_FAILED'
          : null
      : 'BACKUP_NOT_CONFIGURED';
    const withProblems = branches.filter((b) => b.problems.length > 0);
    return {
      now: new Date().toISOString(),
      status: withProblems.length === 0 && !backupProblem ? 'ok' : 'attention',
      backup: {
        configured: backup.configured,
        encrypted: backup.encrypted,
        hasSecondCopy: backup.hasSecondCopy,
        lastBackupAt: backup.lastBackupAt,
        problem: backupProblem,
      },
      branches,
      summary: { branches: branches.length, withProblems: withProblems.length },
    };
  });

  // The owner's live board (docs/21): every branch's health together with the status report it last sent (its tills, today's figures, its backup), with the report's age.
  app.get('/monitoring/activity', view, async (req) => {
    const q = parse(z.object({ staleMinutes: z.coerce.number().int().min(1).max(1440).default(10) }), req.query);
    return liveBoard(db, { staleMinutes: q.staleMinutes });
  });

  app.get('/monitoring/activity/:id', view, async (req) => {
    const { id } = parse(z.object({ id: z.coerce.number().int().positive() }), req.params);
    const board = await liveBoard(db, { branchId: id });
    if (board.data.length === 0) throw E.notFound('Branch');
    return board;
  });
}
