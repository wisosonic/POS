import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AR } from '../web/src/lib/ar';
import { directionOf, translate } from '../web/src/lib/i18n';

// Arabic in the storefront (docs/22): the English text in the code is the key, a text with no Arabic shows in English, the page turns right to left, and the
// dictionary and the code cannot drift apart (the same rules as the HQ screen's and the till's).

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });
const withoutComments = (s: string) =>
  s
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .join('\n');
function usedTexts(): Map<string, string> {
  const found = new Map<string, string>();
  const re = /\b(?:t|tNow)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const file of files(join(import.meta.dirname, '..', 'web', 'src'))) {
    if (file.endsWith('ar.ts')) continue;
    for (const m of withoutComments(readFileSync(file, 'utf8')).matchAll(re)) found.set(m[2]!.replace(/\\'/g, "'"), file);
  }
  return found;
}
const markers = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();

describe('translating', () => {
  it('shows the English text itself in English, with the values put in', () => {
    expect(translate('Checkout', 'en')).toBe('Checkout');
    expect(translate('Order {n}', 'en', { n: 7 })).toBe('Order 7');
  });
  it('shows the Arabic when there is one, falls back to English when there is not, and never shows a blank', () => {
    expect(translate('Checkout', 'ar')).toBe(AR.Checkout);
    expect(translate('Order {n}', 'ar', { n: 7 })).toBe('الطلب 7');
    expect(translate('A text nobody translated', 'ar', undefined, {})).toBe('A text nobody translated');
    expect(translate('Empty entry', 'ar', undefined, { 'Empty entry': '  ' })).toBe('Empty entry');
  });
  it('reads right to left in Arabic', () => {
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('en')).toBe('ltr');
  });
});

describe('the Arabic dictionary', () => {
  it('has an entry for every text a page passes to t()', () => {
    const missing = [...usedTexts()].filter(([text]) => !AR[text]).map(([text, file]) => `${text}  (${file})`);
    expect(missing).toEqual([]);
  });
  it('keeps the {markers} of the English text, so no value is lost or invented', () => {
    for (const [text, arabic] of Object.entries(AR)) expect(markers(arabic), text).toEqual(markers(text));
  });
  it('is Arabic: every translation has Arabic letters', () => {
    for (const [text, arabic] of Object.entries(AR)) expect(arabic, text).toMatch(/[؀-ۿ]/);
  });
  it('has no entry that nothing uses (a leftover after a text was changed)', () => {
    const used = new Set(usedTexts().keys());
    expect(Object.keys(AR).filter((k) => !used.has(k))).toEqual([]);
  });
});
