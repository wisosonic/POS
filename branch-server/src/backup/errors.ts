// What can go wrong with a backup. Its own file so the checking worker (verifyWorker.ts) can use it without loading the rest of the backup code.
export class BackupError extends Error {
  constructor(
    readonly code:
      | 'NOT_CONFIGURED'
      | 'INTEGRITY'
      | 'WRONG_PASSPHRASE_OR_DAMAGED'
      | 'PASSPHRASE_REQUIRED'
      | 'TARGET_EXISTS'
      | 'NOT_A_BACKUP'
      | 'NOT_FRESH'
      | 'NO_ADMIN'
      | 'INCONSISTENT',
    message: string,
  ) {
    super(message);
  }
}
