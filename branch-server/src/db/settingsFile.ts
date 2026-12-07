import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// The database a server uses can be chosen on the first-run page (docs/23, docs/25): the page writes `database.json` beside the database file and the
// server restarts. The file holds the same settings as `DB_ENGINE`, `DB_HOST`... and is read only when `DB_ENGINE` is NOT set in the environment, so
// `service.env` stays the authority. It holds the database password: it is written readable by its owner only, and never returned by any route.

export const DB_SETTINGS_FILE = 'database.json';
export const dbSettingsPath = (databasePath: string): string => join(dirname(resolve(databasePath)), DB_SETTINGS_FILE);

type Env = Record<string, string>;
const KEYS = ['DB_ENGINE', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DB_SSL'] as const;

/** The saved settings as an environment-like record (so `loadDbConfig` checks them like any others), or null when there is no file. */
export function readDbSettings(path: string): Env | null {
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`${path} is not readable as settings (it must be JSON). Fix it, or delete it to go back to SQLite.`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw new Error(`${path} must hold one object of settings. Fix it, or delete it to go back to SQLite.`);
  const out: Env = {};
  for (const key of KEYS) {
    const v = (raw as Record<string, unknown>)[key];
    if (v !== undefined && v !== null) out[key] = String(v);
  }
  return out;
}

/** Write the settings (the password inside) so that only the account running the server can read the file. */
export function writeDbSettings(path: string, settings: Env): void {
  const temp = `${path}.tmp`;
  const body: Env = {};
  for (const key of KEYS) if (settings[key] !== undefined) body[key] = settings[key]!;
  writeFileSync(temp, JSON.stringify(body, null, 2), { mode: 0o600 });
  try {
    chmodSync(temp, 0o600); // (Windows ignores this; the data folder's own permissions apply there)
  } catch {
    /* not supported on this system */
  }
  renameSync(temp, path);
}
