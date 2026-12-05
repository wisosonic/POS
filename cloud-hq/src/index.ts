import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { buildCentral } from './app';
import { loadCentralConfig } from './config';
import { migrateCentral } from './db/migrate';

// The HQ server entry point: `npm run dev -w @pos/central` (watch) or `npm run start -w @pos/central`.
// HQ staff sign in with their own accounts (`npm run create-admin`); HQ_ADMIN_TOKEN is an optional break-glass credential. See docs/12-sync-and-hq.md.
// Settings may also live in a file named hq.env beside the database (KEY=value lines), or in HQ_ENV_FILE. A setting already in the environment wins.
// This lets a host whose launcher cannot be changed (a supervisor that only restarts the program) still be configured. Nothing is printed from it.
const envFile =
  process.env.HQ_ENV_FILE ?? (process.env.DATABASE_PATH ? join(dirname(resolve(process.env.DATABASE_PATH)), 'hq.env') : undefined);
if (envFile && existsSync(envFile)) process.loadEnvFile(envFile);
const config = loadCentralConfig();
// The HQ screen is built into cloud-hq/web/dist; HQ serves it from there unless WEB_DIST says otherwise.
const builtScreen = fileURLToPath(new URL('../web/dist', import.meta.url));
const defaultWebDist = () => (existsSync(builtScreen) ? builtScreen : undefined);
const databasePath = resolve(config.databasePath);
mkdirSync(dirname(databasePath), { recursive: true });
// A copy of the database is made before an upgrade changes it (docs/07 §5), and a database made by a NEWER version is refused.
let applied: string[];
try {
  applied = migrateCentral(databasePath, { upgradeCopyDir: join(dirname(databasePath), 'pre-upgrade') });
} catch (e) {
  if ((e as { code?: string }).code !== 'DATABASE_NEWER_THAN_SOFTWARE') throw e;
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(1);
}

const app = await buildCentral({
  databasePath,
  adminToken: config.adminToken,
  allowedHosts: config.allowedHosts,
  production: config.production,
  trustProxy: config.trustProxy,
  maxOpenOrders: config.maxOpenOrders,
  uploadsDir: config.uploadsDir ? resolve(config.uploadsDir) : undefined,
  webDist: config.webDist ?? defaultWebDist(),
  backup: {
    dir: config.backupDir ? resolve(config.backupDir) : undefined,
    copyDir: config.backupCopyDir ? resolve(config.backupCopyDir) : undefined,
    passphrase: config.backupPassphrase,
    at: config.backupAt,
    keep: config.backupKeep,
  },
  alerts: { webhookUrl: config.alertWebhookUrl, format: config.alertFormat },
  logger: true,
});
if (applied.length) app.log.info({ migrations: applied }, 'HQ database migrated');

const stop = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

await app.listen({ host: config.host, port: config.port });
