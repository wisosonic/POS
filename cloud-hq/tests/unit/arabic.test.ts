import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AR } from '../../web/src/lib/ar';
import { blank, productBody, type Form } from '../../web/src/lib/productForm';
import {
  FLAG_TEXTS,
  IMPORT_ACTION_TEXTS,
  PROBLEM_TEXTS,
  PROBLEM_WORD_TEXTS,
  ORDER_WORD_TEXTS,
  ROLES,
  RUN_STEPS,
  RUN_WORDS,
  SCHEDULE_STATUS_TEXTS,
  TILL_ALERT_TEXTS,
  TILL_STATE_TEXTS,
  ago,
  flagText,
  lbp,
  phoneText,
  problemText,
  problemWord,
  roleWord,
  usd,
} from '../../web/src/lib/format';
import { applyLang, directionOf, readLang, saveLang, translate } from '../../web/src/lib/i18n';
import { getLang, setLang, tNow } from '../../web/src/lib/lang';

// Arabic on the HQ screen (docs/18): the English text in the code is the key, a text with no Arabic shows in English, the page turns right to left,
// and the dictionary and the code cannot drift apart.
const memory = (initial?: string) => {
  const data = new Map<string, string>(initial === undefined ? [] : [['hq.lang', initial]]);
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), data };
};

describe('translating', () => {
  it('shows the English text itself in English, with the values put in', () => {
    expect(translate('Branches', 'en')).toBe('Branches');
    expect(translate('Hello, {name}', 'en', { name: 'Lina' })).toBe('Hello, Lina');
  });

  it('shows the Arabic when there is one, with the values put in', () => {
    expect(translate('Branches', 'ar')).toBe('الفروع');
    expect(translate('Hello, {name}', 'ar', { name: 'Lina' })).toBe('مرحباً Lina');
    expect(translate('Hello, {name}', 'ar', undefined, { 'Hello, {name}': 'أهلاً {name}' })).toBe('أهلاً {name}'); // a marker with no value stays
  });

  it('falls back to the English text when there is no Arabic yet (never blank)', () => {
    expect(translate('A page nobody has translated', 'ar', undefined, {})).toBe('A page nobody has translated');
    expect(translate('Empty entry', 'ar', undefined, { 'Empty entry': '  ' })).toBe('Empty entry');
    expect(translate('Needs {thing}', 'ar', {}, {})).toBe('Needs {thing}');
  });
});

describe('the chosen language', () => {
  it('starts as English, and only English or Arabic is accepted back', () => {
    expect(readLang(memory())).toBe('en');
    expect(readLang(memory('ar'))).toBe('ar');
    expect(readLang(memory('fr'))).toBe('en');
    expect(readLang(null)).toBe('en'); // storage blocked
  });

  it('is kept, and a storage that refuses does not break the change', () => {
    const store = memory();
    saveLang('ar', store);
    expect(readLang(store)).toBe('ar');
    expect(() =>
      saveLang('en', {
        setItem: () => {
          throw new Error('full');
        },
      }),
    ).not.toThrow();
    expect(() =>
      readLang({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).not.toThrow();
  });

  it('Arabic reads right to left, and the page gets both the language and the direction', () => {
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('en')).toBe('ltr');
    const attrs: Record<string, string> = {};
    applyLang('ar', { setAttribute: (k, v) => void (attrs[k] = v) });
    expect(attrs).toEqual({ lang: 'ar', dir: 'rtl' });
    applyLang('en', { setAttribute: (k, v) => void (attrs[k] = v) });
    expect(attrs).toEqual({ lang: 'en', dir: 'ltr' });
  });

  it('what a helper says follows the language chosen now', () => {
    expect(getLang()).toBe('en');
    expect(ago(null)).toBe('never');
    expect(lbp(1500)).toBe('1,500 L.L.'); // in English nothing is added
    expect(usd(450)).toBe('$4.50');
    expect(roleWord('admin')).toBe('Admin');
    expect(flagText('open')).toBe('Still clocked in');
    expect(problemWord('NOT_PULLING')).toBe('not pulling');
    expect(problemText('SILENT')).toContain('has not heard');
    try {
      // (not a browser: no page to turn and no storage to keep it in, only the language itself)
      (globalThis as { document?: unknown }).document = { documentElement: { setAttribute: () => undefined } };
      setLang('ar');
      expect(getLang()).toBe('ar');
      expect(tNow('Branches')).toBe('الفروع');
      expect(ago(null)).toBe('أبداً');
      expect(ago(new Date(Date.now() - 5 * 60_000).toISOString())).toBe('قبل 5 دقيقة');
      // a figure keeps reading left to right inside the Arabic page ("0 L.L." must not become ".L.L 0")
      expect(lbp(1500)).toBe('⁦1,500 L.L.⁩');
      expect(usd(450)).toBe('⁦$4.50⁩');
      expect(phoneText('96171123456')).toBe('⁦+961 71 123 456⁩');
      expect(roleWord('employee')).toBe('موظف');
      expect(roleWord('admin')).toBe('مدير');
      expect(flagText('open')).toBe('ما زال مسجَّلاً داخلاً');
      expect(problemWord('NEVER_CONNECTED')).toBe('لم يتصل أبداً');
      expect(problemWord('SOMETHING_NEW')).toBe('something new'); // a code nobody has a word for is shown as itself
      expect(problemText('NOT_A_CODE')).toBe('NOT_A_CODE');
    } finally {
      setLang('en');
      delete (globalThis as { document?: unknown }).document;
    }
    expect(tNow('Branches')).toBe('Branches');
  });
});

// ---- the dictionary and the code cannot drift apart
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
/** Every text a page passes to t() or tNow() as a plain string. */
function usedTexts(): Map<string, string> {
  const found = new Map<string, string>();
  const re = /\b(?:t|tNow)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;
  for (const file of files(join(import.meta.dirname, '..', '..', 'web', 'src'))) {
    if (file.endsWith('i18n.ts') || file.endsWith('lang.ts') || file.endsWith('ar.ts')) continue;
    const code = withoutComments(readFileSync(file, 'utf8'));
    for (const m of code.matchAll(re)) found.set(m[2]!.replace(/\\'/g, "'"), file);
  }
  return found;
}
/** Every sentence the product form can answer with, found by trying the wrong forms (so a new one cannot be forgotten). */
const PRODUCT_PROBLEMS: string[] = (() => {
  const good: Form = { ...blank(), name: 'x', price: '1' };
  const bad: Partial<Form>[] = [
    { name: '' },
    { price: 'x' },
    { price: 'x', currency: 'LBP' },
    { cost: 'x' },
    { cost: 'x', currency: 'LBP' },
    { alert: 'x' },
  ];
  return bad.map((b) => {
    const r = productBody({ ...good, ...b });
    return r.ok ? '' : r.problem;
  });
})();
const markers = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort();
/** Texts the helpers look up from lists (t(role.label)), so they are not literal calls. */
const FROM_LISTS = [
  ...PROBLEM_TEXTS,
  ...PROBLEM_WORD_TEXTS,
  ...TILL_STATE_TEXTS, // a till's state on the Branch activity page
  ...TILL_ALERT_TEXTS, // what is wrong with a till
  ...FLAG_TEXTS,
  ...ROLES.flatMap((r) => [r.label, r.note]),
  'Employee',
  // the payroll run: its steps and what each says, and the steps as a person names them
  ...RUN_STEPS,
  ...Object.values(RUN_WORDS),
  'calculate',
  'approve',
  'pay',
  'lock',
  // the sides of a pay line or rule, a person's pay units, a leave request's states
  'earning',
  'deduction',
  'employer',
  'employee',
  'per month',
  'per day',
  'per hour',
  'pending',
  'approved',
  'rejected',
  'cancelled',
  // the schedule: its tabs and the plan's statuses
  'Roster',
  'Plan and what happened',
  'Leave',
  'Shifts and holidays',
  ...SCHEDULE_STATUS_TEXTS,
  // purchasing: an order's states and what each says, the suggestions' tabs
  'draft',
  'ordered',
  'closed',
  'cancelled',
  ...ORDER_WORD_TEXTS,
  'What to buy',
  'Slow shops',
  'Fast shops',
  // the catalog: its tabs, the four lists and what each is called, the import's row results, the product form's own sentences
  'Products',
  'Lists',
  'Import',
  'Categories',
  'Brands',
  'Units',
  'Suppliers',
  'category',
  'brand',
  'unit',
  'supplier',
  'Category',
  'Brand',
  'Unit',
  'Supplier',
  ...IMPORT_ACTION_TEXTS,
  ...PRODUCT_PROBLEMS,
  // the words `ago` is made of
  'never',
  'just now',
  '{n} min ago',
  '{n} h ago',
  '{n} days ago',
];

describe('the Arabic dictionary', () => {
  it('has an entry for every text a page passes to t()', () => {
    const missing = [...usedTexts()].filter(([text]) => !AR[text]).map(([text, file]) => `${text}  (${file})`);
    expect(missing).toEqual([]);
  });

  it('has an entry for every word a helper looks up from a list', () => {
    expect(FROM_LISTS.filter((text) => !AR[text])).toEqual([]);
  });

  it('keeps the {markers} of the English text, so no value is lost or invented', () => {
    for (const [text, arabic] of Object.entries(AR)) expect(markers(arabic), text).toEqual(markers(text));
  });

  it('is Arabic: every translation has Arabic letters', () => {
    for (const [text, arabic] of Object.entries(AR)) expect(arabic, text).toMatch(/[؀-ۿ]/);
  });

  it('has no entry that nothing uses (a leftover after a text was changed)', () => {
    const used = new Set([...usedTexts().keys(), ...FROM_LISTS]);
    expect(Object.keys(AR).filter((k) => !used.has(k))).toEqual([]);
  });

  it('writes every question and sentence the way it ends in English: a full stop where there is one', () => {
    // ("No." is the short word for "number" in a column heading, not a sentence)
    const odd = Object.entries(AR).filter(
      ([en, ar]) => en.endsWith('.') !== ar.endsWith('.') && !/[:…]$/.test(en) && !en.startsWith(',') && en !== 'No.',
    );
    expect(odd.map(([en]) => en)).toEqual([]);
  });
});
