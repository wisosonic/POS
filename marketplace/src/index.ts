import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildMarket } from './app';
import { loadMarketConfig } from './config';
import { migrateMarket } from './db/migrate';
import { enrolWithCode } from './link';

// The online shop's entry point: `npm run start`. See docs/22-marketplace.md.
const config = loadMarketConfig();
const builtScreen = fileURLToPath(new URL('../web/dist', import.meta.url));
const databasePath = resolve(config.databasePath);
mkdirSync(dirname(databasePath), { recursive: true });
let applied: string[];
try {
  applied = migrateMarket(databasePath, { upgradeCopyDir: join(dirname(databasePath), 'pre-upgrade') });
} catch (e) {
  if ((e as { code?: string }).code !== 'DATABASE_NEWER_THAN_SOFTWARE') throw e;
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(1);
}

const app = await buildMarket({
  databasePath,
  hqUrl: config.hqUrl,
  hqToken: config.hqToken,
  allowedHosts: config.allowedHosts,
  production: config.production,
  webDist: config.webDist ?? (existsSync(builtScreen) ? builtScreen : undefined),
  picturesDir: config.picturesDir,
  pullSeconds: config.pullSeconds,
  trustProxy: config.trustProxy,
  powBits: config.powBits,
  logger: true,
});
if (applied.length) app.log.info({ migrations: applied }, 'online shop database migrated');
// A one-time code in the settings is traded for the token once, when there is no token yet.
if (config.hqCode && !(await app.hq.isLinked())) {
  const r = await enrolWithCode(app.hq, config.hqCode);
  app.log.info({ linked: r.ok }, r.ok ? 'linked to HQ' : `could not link to HQ: ${r.error}`);
}

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await app.listen({ host: config.host, port: config.port });
