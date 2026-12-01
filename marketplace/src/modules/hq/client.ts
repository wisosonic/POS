import type { Database } from '@pos/core/adapter';
import { AppError } from '@pos/core/errors';

// The online shop's way to HQ (docs/22 §3): the narrow `/api/v1/market/*` API, with this program's own token. Every call has a time limit, and a
// problem in HQ's answer is passed on as the shop's own, so a customer never sees HQ's words or its token.

export type HqAnswer<T = unknown> = { status: number; body: T };

export class HqClient {
  private tokenCache: string | undefined;

  constructor(
    private readonly db: Database,
    private readonly url: string,
    envToken?: string,
  ) {
    this.tokenCache = envToken;
  }

  /** The token: the one in the settings if there is one, else the one saved by `npm run link`. */
  async token(): Promise<string | undefined> {
    if (this.tokenCache) return this.tokenCache;
    const row = await this.db.one<{ token: string | null }>('SELECT token FROM hq_link WHERE id = 1');
    return row?.token ?? undefined;
  }

  async saveToken(token: string): Promise<void> {
    await this.db.run('UPDATE hq_link SET hq_url = ?, token = ? WHERE id = 1', [this.url, token]);
    this.tokenCache = undefined;
  }

  async isLinked(): Promise<boolean> {
    return (await this.token()) !== undefined;
  }

  /** Call HQ. Network trouble and a timeout are `503 SHOP_UNAVAILABLE`; anything HQ answers (even an error) is returned as it is. */
  async call<T = unknown>(
    method: 'GET' | 'POST',
    path: string,
    opts: { body?: unknown; headers?: Record<string, string>; token?: string; timeoutMs?: number } = {},
  ): Promise<HqAnswer<T>> {
    const token = opts.token ?? (await this.token());
    const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
    if (token) headers['X-Market-Token'] = token;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    let res: Response;
    try {
      res = await fetch(`${this.url}/api/v1${path}`, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
    } catch {
      throw new AppError(503, 'SHOP_UNAVAILABLE', 'The shop cannot be reached right now. Please try again in a moment.');
    }
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: res.status, body: body as T };
  }

  /** The raw bytes of a picture (never parsed as JSON). */
  async picture(name: string): Promise<Buffer | null> {
    const token = await this.token();
    if (!token) return null;
    try {
      const res = await fetch(`${this.url}/api/v1/market/pictures/${encodeURIComponent(name)}`, {
        headers: { 'X-Market-Token': token },
        signal: AbortSignal.timeout(15_000),
      });
      return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
    } catch {
      return null;
    }
  }
}

/** HQ refused something an order or a customer did: the shop says it in its own voice, keeping HQ's stable code and any detail a customer needs. */
export function passOn(answer: HqAnswer): never {
  const b = (answer.body ?? {}) as { code?: string; detail?: string; short?: unknown; minOrderLbp?: number; subtotalLbp?: number };
  // HQ not recognising this program is the shop's problem, not the customer's.
  if (answer.status === 401 || answer.status === 403)
    throw new AppError(503, 'SHOP_UNAVAILABLE', 'The shop cannot take orders right now. Please try again later.');
  if (answer.status >= 500)
    throw new AppError(503, 'SHOP_UNAVAILABLE', 'The shop cannot be reached right now. Please try again in a moment.');
  const extra: Record<string, unknown> = {};
  if (b.short !== undefined) extra.short = b.short;
  if (b.minOrderLbp !== undefined) extra.minOrderLbp = b.minOrderLbp;
  if (b.subtotalLbp !== undefined) extra.subtotalLbp = b.subtotalLbp;
  throw new AppError(answer.status, b.code ?? 'ERROR', b.detail ?? 'The request was refused', extra);
}
