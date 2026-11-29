import { readFileSync } from 'node:fs';

/** This software's version (from package.json), sent to HQ with every call so HQ can show what each branch runs. Never anything else about the PC. */
export const APP_VERSION: string = (() => {
  try {
    const v = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(v) ? v : 'unknown';
  } catch {
    return 'unknown';
  }
})();
