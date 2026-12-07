import { loadDbConfig, type DbConfig } from '@pos/core/dbconfig';
import { dbSettingsPath, readDbSettings } from './db/settingsFile';

export type CentralConfig = {
  /** Which database and how to reach it (docs/25-database-engines.md §1): SQLite unless `DB_ENGINE` says otherwise. */
  db: DbConfig;
  /** The SQLite file, or, on another engine, the folder HQ keeps its own files beside (pictures). */
  databasePath: string;
  host: string;
  port: number;
  /**
   * Break-glass credential (a long random value), optional: it works as an admin and is audited as `token`. HQ staff sign in with their own name
   * and password (`npm run create-admin` makes the first one); leave this unset once they have accounts.
   */
  adminToken?: string;
  production: boolean;
  /** Believe X-Forwarded-For. Only when a proxy (Apache, nginx) sits in front: otherwise every visitor looks like the proxy and the sign-in limits are shared by everyone. */
  trustProxy: boolean;
  /** Live online orders one customer or phone may have at once. */
  maxOpenOrders: number;
  /** Where product pictures are kept (default: `uploads` next to the database). */
  uploadsDir?: string;
  /**
   * Extra host names HQ answers to (its public name). localhost, 127.0.0.1 and [::1] are always allowed. Any other name is refused,
   * which blocks "DNS rebinding" (a web page pointing its own name at this server).
   */
  allowedHosts: string[];
  /** The built HQ screen (cloud-hq/web/dist). Without it HQ answers the API only. */
  webDist?: string;
  /** Backups (docs/07 §3): without a folder there are none. The same settings as a branch's. */
  backupDir?: string;
  backupCopyDir?: string;
  backupPassphrase?: string;
  backupAt: string;
  backupKeep: number;
  /** Where alert messages go (docs/17 §5a). A secret: never logged. */
  alertWebhookUrl?: string;
  alertFormat: 'json' | 'text';
};

/** Read HQ's configuration from the environment. A break-glass token, if set, must be a real one. */
export function loadCentralConfig(env: NodeJS.ProcessEnv = process.env): CentralConfig {
  const adminToken = env.HQ_ADMIN_TOKEN || undefined;
  if (adminToken !== undefined && adminToken.length < 24)
    throw new Error('HQ_ADMIN_TOKEN, if set, must be a random value of at least 24 characters');
  const backupAt = env.BACKUP_AT ?? '02:00';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(backupAt)) throw new Error('BACKUP_AT must be a time such as 02:00');
  const backupKeep = Number(env.BACKUP_KEEP ?? 30);
  if (!Number.isInteger(backupKeep) || backupKeep < 1) throw new Error('BACKUP_KEEP must be a whole number of at least 1');
  if (env.BACKUP_PASSPHRASE && env.BACKUP_PASSPHRASE.length < 12) throw new Error('BACKUP_PASSPHRASE must be at least 12 characters');
  const alertWebhookUrl = env.ALERT_WEBHOOK_URL || undefined;
  if (alertWebhookUrl) {
    let u: URL;
    try {
      u = new URL(alertWebhookUrl);
    } catch {
      throw new Error('ALERT_WEBHOOK_URL must be a web address');
    }
    if (u.protocol !== 'https:') throw new Error('ALERT_WEBHOOK_URL must start with https://');
  }
  const alertFormat = env.ALERT_FORMAT ?? 'json';
  if (alertFormat !== 'json' && alertFormat !== 'text') throw new Error('ALERT_FORMAT must be json or text');
  const port = Number(env.PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const fileDefault = env.DATABASE_PATH ?? './data/hq/hq.db';
  // `DB_ENGINE` in the environment (the settings file) wins; otherwise the choice made on the first-run page (database.json beside the database file), if any.
  const saved = env.DB_ENGINE ? null : readDbSettings(dbSettingsPath(fileDefault));
  const db = loadDbConfig(saved ? { ...env, ...saved } : env, fileDefault); // a wrong setting stops HQ here, naming it
  return {
    db,
    databasePath: db.engine === 'sqlite' ? db.file : fileDefault,
    host: env.HOST ?? '127.0.0.1', // localhost only unless told otherwise
    port,
    adminToken,
    production: env.NODE_ENV === 'production',
    trustProxy: env.TRUST_PROXY === '1',
    maxOpenOrders: Number(env.MAX_OPEN_ORDERS ?? 5),
    uploadsDir: env.UPLOADS_DIR || undefined,
    webDist: env.WEB_DIST || undefined,
    backupDir: env.BACKUP_DIR || undefined,
    backupCopyDir: env.BACKUP_COPY_DIR || undefined,
    backupPassphrase: env.BACKUP_PASSPHRASE || undefined,
    backupAt,
    backupKeep,
    alertWebhookUrl,
    alertFormat,
    allowedHosts: (env.ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
  };
}
