import { migrateFrom, type MigrateOptions } from '@pos/core/migrate';
import type { Db } from '@pos/core/open';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Apply the online shop's pending migrations (its own folder, its own database). Safe to run repeatedly. */
export const migrateMarket = (target: string | Db, options?: MigrateOptions): string[] => migrateFrom(MIGRATIONS_DIR, target, options);
