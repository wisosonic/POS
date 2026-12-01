import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, startMarket, type Market } from './helpers';

// The online shop is the part the public reaches (docs/22 §5): every route asks for a customer's sign-in except the listed doors, and the doors are limited.
let m: Market;
beforeAll(async () => {
  m = await startMarket({ rateLimit: true });
});
afterAll(async () => {
  await m.close();
});

const OPEN = new Set([
  `GET ${api}/healthz`,
  `GET ${api}/zones`,
  `GET ${api}/categories`,
  `GET ${api}/catalog`,
  `GET ${api}/pictures/:name`,
  `GET ${api}/auth/challenge`,
  `POST ${api}/auth/signup`,
  `POST ${api}/auth/login`,
]);
const real = () => m.app.registeredRoutes.filter((r) => r.url.startsWith(api) && !['HEAD', 'OPTIONS'].includes(r.method));
const concrete = (url: string) => url.replace(/:\w+/g, '1');

describe('the doors of the online shop', () => {
  it('the list of routes is really there, so the checks below cannot pass by checking nothing', () => {
    expect(real().length).toBeGreaterThanOrEqual(15);
    for (const open of OPEN) expect(real().map((r) => `${r.method} ${r.url}`)).toContain(open);
  });

  it('every other route refuses an anonymous request and a garbage token: only the listed doors are open', async () => {
    const open: string[] = [];
    for (const r of real()) {
      if (OPEN.has(`${r.method} ${r.url}`)) continue;
      const method = r.method.toLowerCase() as 'get' | 'post' | 'delete';
      for (const headers of [{}, { Authorization: 'Bearer nope' }, { 'X-Market-Token': 'nope', 'X-Branch-Token': 'nope' }]) {
        const res = await m.http[method](concrete(r.url)).set(headers).send({});
        if (res.status !== 401) open.push(`${r.method} ${r.url} → ${res.status}`);
      }
    }
    expect(open).toEqual([]);
  });

  it('has no route that reaches HQ’s staff data directly', () => {
    for (const r of real()) expect(r.url).not.toMatch(/branches|staff|payroll|employees|backups|sync|market/);
  });
});

describe('what the shop refuses', () => {
  it('answers only to its own names and not to a page on another site', async () => {
    expect((await m.http.get(`${api}/healthz`).set('Host', 'evil.example.com')).status).toBe(403);
    const origin = await m.http.get(`${api}/healthz`).set('Origin', 'https://evil.example.com');
    expect(origin.status).toBe(403);
    expect(origin.body.code).toBe('ORIGIN_NOT_ALLOWED');
  });

  it('sets strict headers: nothing cached, nothing framed, nothing loadable by the API', async () => {
    const r = await m.http.get(`${api}/zones`);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });

  it('refuses a big body on the open doors', async () => {
    const res = await m.http
      .post(`${api}/auth/signup`)
      .send({ name: 'x'.repeat(10_000), phone: '03 111 222', password: 'long enough pass' });
    expect(res.status).toBe(413);
  });

  it('limits how often sign-in can be tried from one address', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 25; i++)
      codes.push((await m.http.post(`${api}/auth/login`).send({ phone: '03 999 999', password: `try number ${i}` })).status);
    expect(codes).toContain(429);
    expect(codes[0]).toBe(401);
  });
});
