import http from 'node:http';
import { performance } from 'node:perf_hooks';

// The lab's HTTP client: plain Node, one keep-alive agent, never rejects for an HTTP status (the caller decides what counts as a failure) and never waits for
// ever. A status of 0 means no answer at all (refused, reset, timed out).

const agent = new http.Agent({ keepAlive: true, maxSockets: 512 });

export type Reply = { status: number; json: unknown; text: string; ms: number; startedAt: number };
export type CallOptions = { token?: string; terminal?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number };

export function call(base: string, method: string, path: string, options: CallOptions = {}): Promise<Reply> {
  const url = new URL(path, base);
  const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
  const startedAt = Date.now();
  const t0 = performance.now();
  return new Promise((resolve) => {
    const finish = (status: number, text: string) => {
      let json: unknown = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* not JSON */
      }
      resolve({ status, json, text, ms: performance.now() - t0, startedAt });
    };
    const req = http.request(
      {
        agent,
        host: url.hostname,
        port: url.port,
        method,
        path: url.pathname + url.search,
        timeout: options.timeoutMs ?? 30_000,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
          ...(options.terminal ? { 'X-Terminal-Token': options.terminal } : {}),
          ...options.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => finish(res.statusCode ?? 0, Buffer.concat(chunks).toString('utf8')));
        res.on('error', () => finish(0, 'the answer was cut off'));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      finish(0, 'no answer in time');
    });
    req.on('error', (e) => finish(0, e.message));
    if (payload) req.write(payload);
    req.end();
  });
}

/** The value at a path of an unknown JSON answer, or undefined. */
export function pick<T = unknown>(json: unknown, ...keys: (string | number)[]): T | undefined {
  let at: unknown = json;
  for (const k of keys) {
    if (at === null || typeof at !== 'object') return undefined;
    at = (at as Record<string | number, unknown>)[k];
  }
  return at as T | undefined;
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
