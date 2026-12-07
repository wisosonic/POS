import { loadDbConfig, type DbConfig } from '@pos/core/dbconfig';

export type MarketConfig = {
  /** Which database and how to reach it (docs/25-database-engines.md §1): SQLite unless `DB_ENGINE` says otherwise. */
  db: DbConfig;
  /** The SQLite file, or, on another engine, the folder the shop keeps its own files beside (pictures). */
  databasePath: string;
  host: string;
  port: number;
  /** HQ's address. On the same server as HQ: http://127.0.0.1:4001. */
  hqUrl: string;
  /** The token HQ gave this program. Optional: `npm run link` (or HQ_MARKET_CODE once) stores it in the database. */
  hqToken?: string;
  /** A one-time code from HQ's Online shop page, traded for the token at start when there is none yet. */
  hqCode?: string;
  /** Extra host names this server answers to (its public name). localhost and 127.0.0.1 are always allowed. */
  allowedHosts: string[];
  production: boolean;
  /** The built storefront (marketplace/web/dist). Without it the program answers the API only. */
  webDist?: string;
  /** Where product pictures fetched from HQ are kept (default: `pictures` next to the database). */
  picturesDir?: string;
  /** How often the catalog is pulled from HQ. */
  pullSeconds: number;
  /** Believe X-Forwarded-For (only when a proxy such as Apache sits in front, or every customer would look like one address). */
  trustProxy: boolean;
  /** Leading zero bits the sign-up puzzle asks for (docs/22 §11). 0 turns the check off. About 16 costs a phone a second or so. */
  powBits: number;
  backupDir?: string;
  backupCopyDir?: string;
  backupPassphrase?: string;
  backupAt: string;
  backupKeep: number;
};

/** Read the online shop's configuration from the environment. */
export function loadMarketConfig(env: NodeJS.ProcessEnv = process.env): MarketConfig {
  const port = Number(env.PORT ?? 4002);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a port number');
  const pullSeconds = Number(env.PULL_SECONDS ?? 60);
  if (!Number.isInteger(pullSeconds) || pullSeconds < 5 || pullSeconds > 3600) throw new Error('PULL_SECONDS must be between 5 and 3600');
  const hqUrl = (env.HQ_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, '');
  try {
    new URL(hqUrl);
  } catch {
    throw new Error('HQ_URL must be an address such as http://127.0.0.1:4001');
  }
  const powBits = Number(env.POW_BITS ?? 16);
  if (!Number.isInteger(powBits) || powBits < 0 || powBits > 26) throw new Error('POW_BITS must be a whole number from 0 to 26');
  const backupAt = env.BACKUP_AT ?? '02:00';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(backupAt)) throw new Error('BACKUP_AT must be a time such as 02:00');
  const backupKeep = Number(env.BACKUP_KEEP ?? 30);
  if (!Number.isInteger(backupKeep) || backupKeep < 1) throw new Error('BACKUP_KEEP must be a whole number of at least 1');
  const fileDefault = env.DATABASE_PATH ?? './data/market/market.db';
  const db = loadDbConfig(env, fileDefault); // a wrong setting stops the shop here, naming it
  return {
    db,
    databasePath: db.engine === 'sqlite' ? db.file : fileDefault,
    host: env.HOST ?? '127.0.0.1', // this machine only unless told otherwise
    port,
    hqUrl,
    hqToken: env.HQ_MARKET_TOKEN || undefined,
    hqCode: env.HQ_MARKET_CODE || undefined,
    allowedHosts: (env.ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    production: env.NODE_ENV === 'production',
    webDist: env.WEB_DIST || undefined,
    picturesDir: env.PICTURES_DIR || undefined,
    pullSeconds,
    trustProxy: env.TRUST_PROXY === '1',
    powBits,
    backupDir: env.BACKUP_DIR || undefined,
    backupCopyDir: env.BACKUP_COPY_DIR || undefined,
    backupPassphrase: env.BACKUP_PASSPHRASE || undefined,
    backupAt,
    backupKeep,
  };
}
