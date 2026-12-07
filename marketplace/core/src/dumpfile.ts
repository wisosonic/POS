import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, mkdirSync, openSync, readSync, statSync } from 'node:fs';
import { mkdtemp, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Database } from './adapter';
import { dumpDatabase, validateDump, type DumpReport } from './logical';

/**
 * A logical backup as a file (docs/25-database-engines.md §5): the dump lines (logical.ts), gzipped, and optionally encrypted with a passphrase.
 * The encrypted container is the one the SQLite backups use (a magic header, salt, iv, AES-256-GCM, tag; key = scrypt(passphrase, salt)), so one
 * passphrase and one habit serve every engine.
 *   plain:      `pos-20261205-020000.dump.gz`
 *   encrypted:  `pos-20261205-020000.dump.gz.enc`
 */
export const DUMP_FILE = /^(pos|hq|shop)-\d{8}-\d{6}(-\d+)?\.dump\.gz(\.enc)?$/;

export class DumpFileError extends Error {
  constructor(
    readonly code: 'WRONG_PASSPHRASE_OR_DAMAGED' | 'PASSPHRASE_REQUIRED',
    message: string,
  ) {
    super(message);
  }
}

const MAGIC = Buffer.from('POSBK1\0\0', 'latin1');
const SALT = 16;
const IV = 12;
const TAG = 16;
const HEADER = MAGIC.length + SALT + IV;

const key = (passphrase: string, salt: Buffer): Promise<Buffer> =>
  new Promise((resolve, reject) => scrypt(passphrase, salt, 32, (err, derived) => (err ? reject(err) : resolve(derived))));

async function encryptFile(from: string, to: string, passphrase: string): Promise<void> {
  const salt = randomBytes(SALT);
  const iv = randomBytes(IV);
  const cipher = createCipheriv('aes-256-gcm', await key(passphrase, salt), iv);
  cipher.setAAD(MAGIC);
  const out = createWriteStream(to, { flags: 'wx' });
  out.write(Buffer.concat([MAGIC, salt, iv]));
  await pipeline(createReadStream(from), cipher, out, { end: false });
  out.end(cipher.getAuthTag());
  await new Promise<void>((resolve, reject) => out.once('finish', resolve).once('error', reject));
}

async function decryptFile(from: string, to: string, passphrase: string): Promise<void> {
  const size = statSync(from).size;
  if (size < HEADER + TAG) throw new DumpFileError('WRONG_PASSPHRASE_OR_DAMAGED', 'This backup file is too short to be complete');
  const fd = openSync(from, 'r');
  const header = Buffer.alloc(HEADER);
  const tag = Buffer.alloc(TAG);
  try {
    readSync(fd, header, 0, HEADER, 0);
    readSync(fd, tag, 0, TAG, size - TAG);
  } finally {
    closeSync(fd);
  }
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT);
  const iv = header.subarray(MAGIC.length + SALT);
  const decipher = createDecipheriv('aes-256-gcm', await key(passphrase, salt), iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(from, { start: HEADER, end: size - TAG - 1 }), decipher, createWriteStream(to, { flags: 'wx' }));
  } catch {
    await rm(to, { force: true });
    throw new DumpFileError('WRONG_PASSPHRASE_OR_DAMAGED', 'The passphrase is wrong, or the backup file is damaged');
  }
}

export function isEncryptedDump(path: string): boolean {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(MAGIC.length);
    readSync(fd, head, 0, MAGIC.length, 0);
    return head.equals(MAGIC);
  } finally {
    closeSync(fd);
  }
}

/** Write the database to `to` (a name ending `.dump.gz`, or `.dump.gz.enc` when a passphrase is given). Nothing is left behind if it fails. */
export async function writeDumpFile(db: Database, to: string, options: { passphrase?: string; now?: Date } = {}): Promise<DumpReport> {
  mkdirSync(dirname(to), { recursive: true });
  const plain = options.passphrase ? `${to}.tmp` : `${to}.partial`;
  const gzip = createGzip({ level: 6 });
  const out = createWriteStream(plain, { flags: 'wx' });
  const finished = pipeline(gzip, out);
  finished.catch(() => undefined); // its failure is reported where it is awaited, or by the catch below
  try {
    const report = await dumpDatabase(
      db,
      async (line) => {
        if (!gzip.write(`${line}\n`)) await once(gzip, 'drain');
      },
      { now: options.now },
    );
    gzip.end();
    await finished;
    if (options.passphrase) {
      await encryptFile(plain, to, options.passphrase);
      await rm(plain, { force: true });
    } else await rename(plain, to);
    return report;
  } catch (err) {
    // close the files before removing them (Windows keeps a file that is still open)
    gzip.destroy();
    out.destroy();
    await finished.catch(() => undefined);
    await rm(plain, { force: true });
    await rm(to, { force: true });
    throw err;
  }
}

/** The lines of a dump file, plain or encrypted, and the way to tidy up after reading (an encrypted file is opened into a temporary one). */
export async function openDumpFile(
  path: string,
  passphrase?: string,
  options: { sync?: boolean } = {},
): Promise<{ lines: AsyncIterable<string>; close: () => Promise<void> }> {
  let readable = path;
  let tmp: string | null = null;
  if (isEncryptedDump(path)) {
    if (!passphrase) throw new DumpFileError('PASSPHRASE_REQUIRED', 'This backup is encrypted: a passphrase is needed to read it');
    tmp = await mkdtemp(join(tmpdir(), 'pos-dump-'));
    readable = join(tmp, 'plain.gz');
    await decryptFile(path, readable, passphrase);
  }
  if (options.sync) {
    // For a SQLite database: its transaction may not wait on the event loop, so the file is unpacked first (here, outside any transaction) and then read
    // with plain synchronous reads: the lines come out without waiting for anything.
    tmp ??= await mkdtemp(join(tmpdir(), 'pos-dump-'));
    const plain = join(tmp, 'rows.ndjson');
    await pipeline(createReadStream(readable), createGunzip(), createWriteStream(plain));
    const fd = openSync(plain, 'r');
    const lines = (async function* () {
      const chunk = Buffer.alloc(1 << 20);
      const decoder = new StringDecoder('utf8'); // keeps a character that a chunk edge cuts in two (Arabic names are two bytes a letter)
      let rest = '';
      for (;;) {
        const n = readSync(fd, chunk, 0, chunk.length, null);
        if (n === 0) break;
        rest += decoder.write(chunk.subarray(0, n));
        const cut = rest.lastIndexOf('\n');
        if (cut < 0) continue;
        const part = rest.slice(0, cut);
        rest = rest.slice(cut + 1);
        for (const line of part.split('\n')) yield line;
      }
      rest += decoder.end();
      if (rest !== '') yield rest;
    })();
    return {
      lines,
      close: async () => {
        closeSync(fd);
        await rm(tmp!, { recursive: true, force: true });
      },
    };
  }
  const input = createReadStream(readable).pipe(createGunzip());
  const rl = createInterface({ input, crlfDelay: Infinity });
  return {
    lines: rl,
    close: async () => {
      rl.close();
      input.destroy();
      if (tmp) await rm(tmp, { recursive: true, force: true });
    },
  };
}

/** Read the whole file and check it is complete and whole (no database needed). Throws what is wrong. */
export async function verifyDumpFile(path: string, passphrase?: string): Promise<DumpReport> {
  const file = await openDumpFile(path, passphrase);
  try {
    return await validateDump(file.lines);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'Z_DATA_ERROR' || code === 'Z_BUF_ERROR')
      throw new DumpFileError('WRONG_PASSPHRASE_OR_DAMAGED', 'The backup file is damaged');
    throw err;
  } finally {
    await file.close();
  }
}
