import type { Database } from './adapter';
import type { DbConfig } from './dbconfig';

/**
 * Open the database a configuration names (docs/25-database-engines.md). The server drivers are loaded only when chosen, so a program
 * that stays on SQLite never loads them. Throws an error with code `DB_CONNECT_FAILED` that says where it tried and never shows the password.
 */
export async function connectDatabase(config: DbConfig): Promise<Database> {
  switch (config.engine) {
    case 'sqlite': {
      const { openDatabase } = await import('./open');
      const { createSqliteDatabase } = await import('./sqlite');
      const handle = openDatabase(config.file);
      const db = createSqliteDatabase(handle);
      return { ...db, close: async () => void handle.close() };
    }
    case 'postgres': {
      const { createPostgresDatabase } = await import('./postgres');
      return createPostgresDatabase(config);
    }
    case 'mysql': {
      const { createMysqlDatabase } = await import('./mysql');
      return createMysqlDatabase(config);
    }
  }
}
