import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createSqliteDatabase } from '@pos/core/sqlite';
import { openDatabase } from '@pos/core/open';
import { loadMarketConfig } from '../config';
import { migrateMarket } from '../db/migrate';
import { enrolWithCode } from '../link';
import { HqClient } from '../modules/hq/client';

// npm run link -- <code>   (HQ_URL and DATABASE_PATH come from the environment, as for the program itself)
// Trades the one-time code shown on HQ's Online shop page for this program's token and keeps it in the database.
const code = process.argv[2];
if (!code) {
  process.stderr.write('Usage: npm run link -- <one-time code from HQ, Online shop page>\n');
  process.exit(2);
}
const config = loadMarketConfig();
const databasePath = resolve(config.databasePath);
mkdirSync(dirname(databasePath), { recursive: true });
migrateMarket(databasePath);
const db = openDatabase(databasePath);
const result = await enrolWithCode(new HqClient(createSqliteDatabase(db), config.hqUrl), code);
db.close();
if (!result.ok) {
  process.stderr.write(`Could not link: ${result.error}\n`);
  process.exit(1);
}
process.stdout.write(`Linked to ${config.hqUrl}\n`);
