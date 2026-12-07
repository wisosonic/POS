import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import request from 'supertest';
import type { Database } from '@pos/core/adapter';
import { migrateDatabase, migrationsDirFor } from '@pos/core/migrate';
import { buildMarket } from '../src/app';
import { MIGRATIONS_DIR, migrateMarket } from '../src/db/migrate';
import { TEST_ENGINE, openTestDatabase, testServers } from './databases';

export { TEST_ENGINE };

// A stand-in for HQ's narrow market API (docs/22 §3), so the shop's own behaviour can be tested alone. It keeps what it was asked, so a test can check what
// the shop sent (and what it must NOT send). The real thing is proved against the real HQ by `npm run test:market-chain` at the top of the repo.

export const MARKET_TOKEN = 'fake-hq-market-token-0123456789';

export type Seen = { method: string; path: string; token: string | undefined; idempotencyKey: string | undefined; body: unknown };

export type FakeHq = {
  url: string;
  seen: Seen[];
  /** What the fake answers: change it to play the part of HQ in a test. */
  state: {
    available: Record<string, number>; // `${branchId}:${productId}` → thousandths
    shopOpen: boolean;
    picture?: Buffer;
    orders: { id: number; customerId: number; status: string }[];
    failFeed: boolean;
    refuseOrder?: { status: number; body: Record<string, unknown> };
  };
  stop: () => Promise<void>;
};

const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
export const PICTURE_NAME = `${createHash('sha256').update(PICTURE).digest('hex').slice(0, 24)}.png`;

const readBody = (req: IncomingMessage): Promise<unknown> =>
  new Promise((resolve) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      try {
        resolve(text ? JSON.parse(text) : undefined);
      } catch {
        resolve(undefined);
      }
    });
  });

export async function startFakeHq(): Promise<FakeHq> {
  const state: FakeHq['state'] = {
    available: { '1:1': 5000, '1:2': 3000, '1:3': 2500, '1:4': 0 },
    shopOpen: true,
    picture: PICTURE,
    orders: [],
    failFeed: false,
  };
  const seen: Seen[] = [];
  let nextOrder = 100;
  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req);
    const url = new URL(req.url ?? '/', 'http://x');
    const token = req.headers['x-market-token'];
    seen.push({
      method: req.method ?? '',
      path: url.pathname + url.search,
      token: typeof token === 'string' ? token : undefined,
      idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined,
      body,
    });
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };
    const path = url.pathname.replace('/api/v1', '');
    if (path === '/market/enrol' && req.method === 'POST') {
      const code = (body as { code?: string } | undefined)?.code;
      return code === 'GOOD-CODE-1'
        ? send(200, { token: MARKET_TOKEN })
        : send(422, { code: 'ENROL_CODE_INVALID', detail: 'That code is wrong' });
    }
    if (token !== MARKET_TOKEN) return send(401, { code: 'MARKET_UNKNOWN', detail: 'not linked' });
    if (path === '/market/feed') {
      if (state.failFeed) return send(500, { code: 'INTERNAL' });
      return send(200, {
        generatedAt: new Date().toISOString(),
        rateLbpPerUsd: 90000,
        lbpRounding: 5000,
        zones: [
          {
            id: 1,
            name: 'Hamra',
            branchId: 1,
            feeLbp: 50000,
            minOrderLbp: 10000,
            branchName: 'Branch One',
            active: true,
            open: state.shopOpen,
          },
          { id: 2, name: 'Achrafieh', branchId: 2, feeLbp: 0, minOrderLbp: 0, branchName: 'Branch Two', active: true, open: false },
        ],
        categories: [
          { id: 1, name: 'Pantry' },
          { id: 2, name: 'Drinks' },
        ],
      });
    }
    if (path === '/market/products') {
      const after = Number(url.searchParams.get('after') ?? 0);
      const limit = Number(url.searchParams.get('limit') ?? 500);
      const all = [
        {
          id: 1,
          name: 'Rice 1kg',
          price: { minor: 10000, currency: 'LBP' },
          branchPrices: { '1': 12000 },
          categoryId: 1,
          unit: null,
          image: PICTURE_NAME,
        },
        { id: 2, name: 'Tea', price: { minor: 200, currency: 'USD' }, branchPrices: {}, categoryId: 2, unit: null, image: null },
        {
          id: 3,
          name: 'Halloumi',
          price: { minor: 5000, currency: 'LBP' },
          branchPrices: {},
          categoryId: 1,
          unit: { name: 'KG', fractional: true },
          image: null,
        },
        {
          id: 4,
          name: '50% off_sale',
          price: { minor: 1000, currency: 'LBP' },
          branchPrices: {},
          categoryId: null,
          unit: null,
          image: null,
        },
      ]
        .filter((p) => p.id > after)
        .slice(0, limit)
        .map((p) => ({
          ...p,
          available: Object.fromEntries(
            Object.entries(state.available)
              .filter(([k, v]) => k.endsWith(`:${p.id}`) && v > 0)
              .map(([k, v]) => [k.split(':')[0], v]),
          ),
        }));
      return send(200, { data: all, next: all.length === limit ? all[all.length - 1]!.id : null });
    }
    if (path.startsWith('/market/pictures/')) {
      if (path.endsWith(PICTURE_NAME) && state.picture) {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        return res.end(state.picture);
      }
      return send(404, { code: 'NOT_FOUND' });
    }
    if (path === '/market/orders' && req.method === 'POST') {
      if (state.refuseOrder) return send(state.refuseOrder.status, state.refuseOrder.body);
      const b = body as { customer: { id: number } };
      const order = { id: ++nextOrder, customerId: b.customer.id, status: 'placed' };
      state.orders.push(order);
      return send(201, { order: { id: order.id, status: 'placed', lines: [], totalLbp: 123000 }, replayed: false });
    }
    if (path === '/market/orders' && req.method === 'GET') {
      const cid = Number(url.searchParams.get('customerId'));
      return send(200, { data: state.orders.filter((o) => o.customerId === cid) });
    }
    const one = /^\/market\/orders\/(\d+)(\/cancel)?$/.exec(path);
    if (one) {
      const cid = Number(url.searchParams.get('customerId'));
      const o = state.orders.find((x) => x.id === Number(one[1]) && x.customerId === cid);
      if (!o) return send(404, { code: 'NOT_FOUND', detail: 'Order not found' });
      if (one[2]) o.status = 'cancelled';
      return send(200, { order: o });
    }
    return send(404, { code: 'NOT_FOUND' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, seen, state, stop: () => new Promise<void>((r) => server.close(() => r())) };
}

export type Market = {
  app: FastifyInstance;
  http: ReturnType<typeof request>;
  hq: FakeHq;
  /** The SQLite file (on another engine it is only the folder the shop keeps its pictures beside: look inside with `db`). */
  databasePath: string;
  /** The shop's database through the adapter: how a test looks inside on EVERY engine. */
  db: Database;
  picturesDir: string;
  close: () => Promise<void>;
};

/** A real online-shop program on a throwaway database, linked to the fake HQ, with its catalog already pulled. */
export async function startMarket(
  options: { rateLimit?: boolean; linked?: boolean; pull?: boolean; powBits?: number; production?: boolean } = {},
): Promise<Market> {
  const hq = await startFakeHq();
  const dir = mkdtempSync(join(tmpdir(), 'pos-market-'));
  const databasePath = join(dir, 'market.db');
  // SQLite (the default): a file of its own. Another engine (POS_TEST_ENGINE): a database of its own on the throwaway server.
  let database: Database | undefined;
  let dropDatabase: () => Promise<void> = async () => undefined;
  if (TEST_ENGINE === 'sqlite') migrateMarket(databasePath);
  else {
    const opened = await openTestDatabase(TEST_ENGINE, await testServers());
    database = opened.db;
    dropDatabase = opened.cleanup;
    await migrateDatabase(database, migrationsDirFor(MIGRATIONS_DIR, database.engine));
  }
  const picturesDir = join(dir, 'pictures');
  const app = await buildMarket({
    databasePath,
    database,
    hqUrl: hq.url,
    hqToken: options.linked === false ? undefined : MARKET_TOKEN,
    rateLimit: options.rateLimit,
    production: options.production,
    powBits: options.powBits,
    pullSeconds: 0,
    picturesDir,
  });
  await app.ready();
  if (options.pull !== false) await app.puller.tick();
  await app.listen({ host: '127.0.0.1', port: 0 });
  const http = request(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
  return {
    app,
    http,
    hq,
    databasePath,
    db: app.database,
    picturesDir,
    close: async () => {
      await app.close();
      await dropDatabase();
      await hq.stop();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export const api = '/api/v1';
let counter = 0;
/** Sign up a new customer and return their token and id. */
export async function signUp(m: Market, name = 'Rima Haddad') {
  const phone = `03 ${100000 + ++counter}`;
  const res = await m.http.post(`${api}/auth/signup`).send({ name, phone, password: 'correct horse battery' });
  return { res, token: res.body.token as string, customer: res.body.customer as { id: number; name: string; phone: string }, phone };
}
export const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
