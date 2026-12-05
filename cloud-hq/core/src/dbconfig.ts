/**
 * Which database a program uses and how to reach it (docs/25-database-engines.md §1). Read from the program's environment,
 * validated here, and printed only through `describeDb()`: the password never leaves this object.
 */
export type SqliteConfig = { engine: 'sqlite'; file: string };
export type ServerConfig = {
  engine: 'postgres' | 'mysql';
  host: string;
  port: number;
  user: string;
  /** A secret (CLAUDE.md rule 21): never print this object, use `describeDb()`. */
  password: string;
  database: string;
  /** `false` plain, `'verify'` encrypted and the server's certificate checked, `'no-verify'` encrypted without checking it (a self-signed certificate). */
  ssl: false | 'verify' | 'no-verify';
};
export type DbConfig = SqliteConfig | ServerConfig;
export type DbEngine = DbConfig['engine'];

export const DEFAULT_PORT: Record<'postgres' | 'mysql', number> = { postgres: 5432, mysql: 3306 };

/** The configuration is wrong. The message names the setting and never contains a value that could be a secret. */
export class DbConfigError extends Error {
  readonly code = 'DB_CONFIG_INVALID';
  constructor(message: string) {
    super(message);
  }
}

type Env = Record<string, string | undefined>;

const ENGINES: Record<string, DbEngine> = {
  sqlite: 'sqlite',
  postgres: 'postgres',
  postgresql: 'postgres',
  pg: 'postgres',
  mysql: 'mysql',
  mariadb: 'mysql',
};

const trimmed = (v: string | undefined): string => (v ?? '').trim();

/**
 * Read `DB_ENGINE`, `DB_FILE`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_SSL`.
 * `defaultFile` is the program's own SQLite file when `DB_FILE` is not set (each program keeps its default).
 * Nothing set = SQLite in `defaultFile`, exactly as before.
 */
export function loadDbConfig(env: Env, defaultFile: string): DbConfig {
  const raw = trimmed(env.DB_ENGINE).toLowerCase();
  const engine = raw === '' ? 'sqlite' : ENGINES[raw];
  if (!engine) throw new DbConfigError(`DB_ENGINE must be sqlite, postgres or mysql (MariaDB uses mysql), not "${raw.slice(0, 20)}".`);

  if (engine === 'sqlite') {
    for (const name of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'] as const)
      if (trimmed(env[name]) !== '')
        throw new DbConfigError(`${name} is set but DB_ENGINE is sqlite: remove it, or set DB_ENGINE to postgres or mysql.`);
    return { engine, file: trimmed(env.DB_FILE) || defaultFile };
  }

  if (trimmed(env.DB_FILE) !== '') throw new DbConfigError(`DB_FILE is set but DB_ENGINE is ${engine}: DB_FILE is only for sqlite.`);
  const need = (name: 'DB_HOST' | 'DB_USER' | 'DB_NAME'): string => {
    const v = trimmed(env[name]);
    if (v === '') throw new DbConfigError(`${name} is required when DB_ENGINE is ${engine}.`);
    return v;
  };
  const host = need('DB_HOST');
  if (!/^[A-Za-z0-9._:-]{1,253}$/.test(host)) throw new DbConfigError('DB_HOST is not a host name or address.');
  const user = need('DB_USER');
  const database = need('DB_NAME');
  if (!/^[A-Za-z0-9_$.-]{1,64}$/.test(database))
    throw new DbConfigError('DB_NAME may only hold letters, digits, underscore, dollar, dot and hyphen (64 at most).');
  const portText = trimmed(env.DB_PORT);
  let port: number = DEFAULT_PORT[engine];
  if (portText !== '') {
    port = Number(portText);
    if (!/^\d+$/.test(portText) || port < 1 || port > 65535) throw new DbConfigError('DB_PORT must be a number from 1 to 65535.');
  }
  const sslText = trimmed(env.DB_SSL).toLowerCase();
  if (!['', 'true', 'false', '1', '0', 'yes', 'no', 'no-verify'].includes(sslText))
    throw new DbConfigError(
      'DB_SSL must be false, true (encrypted, certificate checked) or no-verify (encrypted, certificate not checked).',
    );
  const ssl = sslText === 'no-verify' ? 'no-verify' : ['true', '1', 'yes'].includes(sslText) ? 'verify' : false;
  // An empty password is allowed (a local development server may have none); it is only ever passed on, never printed.
  return { engine, host, port, user, password: env.DB_PASSWORD ?? '', database, ssl };
}

/** A configuration as a line for a log or a screen. Never the password. */
export function describeDb(config: DbConfig): string {
  if (config.engine === 'sqlite') return `SQLite file ${config.file}`;
  const name = config.engine === 'postgres' ? 'PostgreSQL' : 'MySQL/MariaDB';
  return `${name} ${config.user}@${config.host}:${config.port}/${config.database}${config.ssl ? ' (encrypted)' : ''}`;
}
