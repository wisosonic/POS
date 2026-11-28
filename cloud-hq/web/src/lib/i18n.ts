import { AR } from './ar';

// English and Arabic for the HQ screen (docs/18). The text in the code IS the English: t('Branches') shows "Branches" in English and the Arabic from
// `ar.ts` when that is the chosen language. A text with no Arabic yet is shown in English, never blank, so a page can be translated one at a time.
// Values go in as {name}: t('Hello, {name}', { name }). The choice is kept in this browser (only once the person changes it) and applied before the
// first page is drawn, with the page direction: Arabic reads right to left. What HQ itself says (a refusal, an error) is HQ's own English text and is
// shown as it comes; the payslip page is made by HQ in the language the screen asks for.

export type Lang = 'en' | 'ar';
export const LANGS: { code: Lang; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'ar', name: 'العربية' },
];
export const DEFAULT_LANG: Lang = 'en';
const KEY = 'hq.lang';

type Reader = Pick<Storage, 'getItem'> | null;
type Writer = Pick<Storage, 'setItem'> | null;
const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null; // blocked (or not a browser): the choice just is not remembered
  }
};

export function readLang(store: Reader = storage()): Lang {
  try {
    const v = store?.getItem(KEY);
    return v === 'ar' || v === 'en' ? v : DEFAULT_LANG;
  } catch {
    return DEFAULT_LANG;
  }
}

export const directionOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'ar' ? 'rtl' : 'ltr');

/** Put the language and the reading direction on the page. */
export function applyLang(lang: Lang, root: Pick<HTMLElement, 'setAttribute'> = document.documentElement): void {
  root.setAttribute('lang', lang);
  root.setAttribute('dir', directionOf(lang));
}

export function saveLang(lang: Lang, store: Writer = storage()): void {
  try {
    store?.setItem(KEY, lang);
  } catch {
    /* storage may be full or blocked: the language still changed */
  }
}

export type Vars = Record<string, string | number>;

/** The text in the chosen language, with {name} filled in. Falls back to the English text itself. */
export function translate(text: string, lang: Lang, vars?: Vars, dictionary: Record<string, string> = AR): string {
  const found = lang === 'ar' ? dictionary[text] : undefined;
  const out = found && found.trim() !== '' ? found : text;
  return vars ? out.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : out;
}
