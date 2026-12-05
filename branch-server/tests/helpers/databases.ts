import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import type { ServerConfig } from '@pos/core/dbconfig';

// The throwaway database servers `npm run dev:databases` starts (scripts/dev-databases.mjs, docs/25 §3). A test that wants them asks here; an engine whose
// server is not running is reported as skipped, so a PC without them still runs everything else.
const here = dirname(fileURLToPath(import.meta.url));
const file = process.env.POS_TEST_DBS ?? resolve(here, '../../../.dev-data/dbservers/servers.json');

export type TestServer = ServerConfig & { flavour: 'postgres' | 'mysql' | 'mariadb' };

const reachable = (host: string, port: number) =>
  new Promise<boolean>((ok) => {
    const s = net.connect({ host, port }, () => (s.destroy(), ok(true)));
    s.on('error', () => ok(false));
    s.setTimeout(800, () => (s.destroy(), ok(false)));
  });

/** The test servers that answer right now, by flavour. */
export async function testServers(): Promise<Partial<Record<TestServer['flavour'], TestServer>>> {
  if (!existsSync(file)) return {};
  const all = JSON.parse(readFileSync(file, 'utf8')) as Record<string, TestServer>;
  const out: Partial<Record<TestServer['flavour'], TestServer>> = {};
  for (const [flavour, s] of Object.entries(all))
    if (await reachable(s.host, s.port)) out[flavour as TestServer['flavour']] = { ...s, flavour: flavour as TestServer['flavour'] };
  return out;
}
