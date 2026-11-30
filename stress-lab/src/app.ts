import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ZodError } from 'zod';
import { defaultConfig, LIMITS, parseConfig, previewLoad } from './config';
import { missingParts } from './paths';
import { PRESETS } from './presets';
import { machine, RunBusy, RunManager, RunNotPossible } from './runs';
import { isRunId, listRuns, readConfig, readLog, readReport, readSeries, readSummary, runDir } from './store';

// The lab's backend (docs/20): a small API for the screen. It listens on this PC only, checks Host and Origin (so a web page on the internet cannot start a run
// through your browser), and runs one chain at a time. Nothing it is sent is ever a path or a command: a run is a configuration of numbers and a few words.

declare module 'fastify' {
  interface FastifyInstance {
    runs: RunManager;
  }
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

export type AppOptions = { runs?: RunManager; webDist?: string };

const issues = (e: ZodError) => e.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));

export async function buildApp(options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 256 * 1024 });
  const runs = options.runs ?? new RunManager();
  app.decorate('runs', runs);

  // Whatever this PC's browser is told by a page on the internet: refused. The check is on the request, not on who asks.
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host ?? '';
    if (!LOCAL.test(host)) return reply.status(403).send({ error: 'FORBIDDEN', message: 'This tool answers on this PC only.' });
    const origin = req.headers.origin;
    if (origin) {
      let same = false;
      try {
        same = new URL(origin).host === host;
      } catch {
        same = false;
      }
      if (!same) return reply.status(403).send({ error: 'FORBIDDEN', message: 'Requests from another site are refused.' });
    }
  });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    else
      reply.header(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
      );
    reply.header('X-Content-Type-Options', 'nosniff');
    return payload;
  });
  app.setErrorHandler((err: unknown, _req, reply) => {
    if (err instanceof ZodError)
      return reply.status(400).send({ error: 'VALIDATION', message: 'That configuration is not valid.', issues: issues(err) });
    if (err instanceof RunBusy) return reply.status(409).send({ error: 'RUN_BUSY', message: err.message, activeId: err.id });
    if (err instanceof RunNotPossible) return reply.status(422).send({ error: 'CANNOT_START', message: err.message, missing: err.missing });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500)
      return reply.status(status).send({ error: 'BAD_REQUEST', message: (err as Error).message });
    return reply.status(500).send({ error: 'INTERNAL', message: 'Something went wrong in the lab.' });
  });

  const api = async (a: FastifyInstance) => {
    a.get('/health', async () => ({ ok: true }));

    /** What the screen needs before the first run: the defaults, the starting points, the limits and what this PC has. */
    a.get('/setup', async () => ({
      defaults: defaultConfig(),
      presets: Object.entries(PRESETS).map(([key, value]) => ({ key, config: parseConfig(value) })),
      limits: LIMITS,
      machine: machine(),
      missing: missingParts(),
      activeId: runs.activeId,
    }));

    /** The configuration as the lab understands it, and what it asks of this PC: the screen shows this as the person types. */
    a.post('/preview', async (req) => {
      const config = parseConfig((req.body as { config?: unknown } | null)?.config);
      return { config, load: previewLoad(config, machine()) };
    });

    a.get('/runs', async () => ({
      activeId: runs.activeId,
      runs: listRuns().map((r) => (r.status === 'running' && r.id !== runs.activeId ? { ...r, status: 'failed' as const } : r)),
    }));

    a.post('/runs', async (req, reply) => {
      const { id, config } = runs.start((req.body as { config?: unknown } | null)?.config);
      return reply.status(201).send({ id, config });
    });

    const withId = (idRaw: string) => {
      if (!isRunId(idRaw)) return null;
      return readSummary(idRaw) ? idRaw : null;
    };

    a.get('/runs/:id', async (req, reply) => {
      const id = withId((req.params as { id: string }).id);
      if (!id) return reply.status(404).send({ error: 'NOT_FOUND', message: 'There is no such run.' });
      const summary = readSummary(id)!;
      const live = runs.live(id);
      return {
        summary: summary.status === 'running' && !live ? { ...summary, status: 'failed' } : summary,
        config: readConfig(id),
        live,
        report: readReport(id),
      };
    });

    a.get('/runs/:id/series', async (req, reply) => {
      const id = withId((req.params as { id: string }).id);
      const series = id ? readSeries(id) : null;
      return series ?? reply.status(404).send({ error: 'NOT_FOUND', message: 'This run has no per-second figures (yet).' });
    });

    a.get('/runs/:id/log', async (req, reply) => {
      const id = withId((req.params as { id: string }).id);
      if (!id) return reply.status(404).send({ error: 'NOT_FOUND', message: 'There is no such run.' });
      const program = (req.query as { program?: string }).program;
      if (program !== undefined) {
        // What one program printed (hq, branch-1, ...): only a name made of letters, digits and a dash, only inside this run's own folder.
        if (!/^[a-z0-9-]{1,20}$/.test(program))
          return reply.status(400).send({ error: 'BAD_REQUEST', message: 'That is not a program name.' });
        const file = join(runDir(id), 'logs', `${program}.log`);
        if (!existsSync(file)) return reply.status(404).send({ error: 'NOT_FOUND', message: 'There is no such log.' });
        return reply.type('text/plain').send(readFileSync(file, 'utf8').split('\n').slice(-400).join('\n'));
      }
      return reply.type('text/plain').send(readLog(id, 400));
    });

    a.post('/runs/:id/stop', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!isRunId(id)) return reply.status(404).send({ error: 'NOT_FOUND', message: 'There is no such run.' });
      return runs.stop(id)
        ? reply.status(202).send({ stopping: true })
        : reply.status(409).send({ error: 'NOT_RUNNING', message: 'That run is not running.' });
    });

    a.delete('/runs/:id', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      if (!isRunId(id)) return reply.status(404).send({ error: 'NOT_FOUND', message: 'There is no such run.' });
      const r = runs.remove(id);
      if (r === 'running') return reply.status(409).send({ error: 'RUNNING', message: 'Stop the run before deleting it.' });
      return r === 'deleted' ? reply.status(204).send() : reply.status(404).send({ error: 'NOT_FOUND', message: 'There is no such run.' });
    });
  };
  await app.register(api, { prefix: '/api' });

  // The screen, when it has been built (npm run build): the backend serves it, so there is one address to open.
  const dist = options.webDist ?? join(import.meta.dirname, '..', 'web', 'dist');
  if (existsSync(join(dist, 'index.html'))) {
    await app.register(fastifyStatic, { root: dist }); // looks files up as they are asked for, so a rebuilt screen is served without a restart
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && (req.headers.accept ?? '').includes('text/html'))
        return reply.sendFile('index.html');
      return reply.status(404).send({ error: 'NOT_FOUND', message: 'Not found.' });
    });
  }
  return app;
}
