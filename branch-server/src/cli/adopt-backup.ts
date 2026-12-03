// Take the accounts, tills, settings and audit log out of an old backup into a FRESH server, so HQ's history can then be restored around them (docs/24 §4).
//   npm run adopt-backup --prefix branch-server -- --from <backup file> [--db <database file>]
// Do it on a freshly installed server, with the service stopped, BEFORE the first-run page (the accounts come from the backup). Then start the service,
// sign in with the old password, and connect with HQ's replacement code (Settings -> HQ link). The backup's passphrase comes from BACKUP_PASSPHRASE.
import { resolve } from 'node:path';
import { adoptBackup, ADOPTED_TABLES } from '../backup/adopt';
import { BackupError } from '../backup/backup';
import { loadConfig } from '../config';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const config = loadConfig();
const from = flag('from');
if (!from) {
  process.stderr.write('Say which backup: --from <backup file>\n');
  process.exit(2);
}
try {
  const r = await adoptBackup({
    backup: resolve(from),
    to: resolve(flag('db') ?? config.databasePath),
    passphrase: config.backupPassphrase,
  });
  for (const t of ADOPTED_TABLES) process.stdout.write(`  ${t}: ${r.adopted[t] ?? 0}\n`);
  process.stdout.write(
    "Done. Start the service, sign in with the old password, then connect with HQ's replacement code (Settings -> HQ link).\n",
  );
} catch (err) {
  process.stderr.write(`Adopt FAILED, nothing was changed: ${(err as Error).message}\n`);
  process.exitCode = err instanceof BackupError ? 1 : 3;
}
