import { useCallback, useSyncExternalStore } from 'react';
import { AR } from './ar';

// English and Arabic for the storefront (docs/22). The text in the code IS the English: t('Checkout') shows "Checkout" in English and the Arabic from
// `ar.ts` when that is the chosen language. A text with no Arabic is shown in English, never blank. Values go in as {name}. The choice is kept in this
// browser and applied before the first page is drawn, with the page direction (Arabic reads right to left). What the shop's server says in a refusal is
// shown through `problemText`, which knows its stable codes.

export type Lang = 'en' | 'ar';
export const LANGS: { code: Lang; name: string }[] = [
  { code: 'en', name: 'English' },
  { code: 'ar', name: 'العربية' },
];
const KEY = 'shop.lang';

const storage = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** The saved choice; with none, the browser's own language when it is Arabic. */
export function readLang(): Lang {
  try {
    const v = storage()?.getItem(KEY);
    if (v === 'ar' || v === 'en') return v;
  } catch {
    /* blocked: fall through to the browser's language */
  }
  return typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('ar') ? 'ar' : 'en';
}

export const directionOf = (lang: Lang): 'rtl' | 'ltr' => (lang === 'ar' ? 'rtl' : 'ltr');

export type Vars = Record<string, string | number>;

export function translate(text: string, lang: Lang, vars?: Vars, dictionary: Record<string, string> = AR): string {
  const found = lang === 'ar' ? dictionary[text] : undefined;
  const out = found && found.trim() !== '' ? found : text;
  return vars ? out.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : out;
}

let current: Lang = readLang();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const apply = (lang: Lang) => {
  document.documentElement.setAttribute('lang', lang);
  document.documentElement.setAttribute('dir', directionOf(lang));
};

export const getLang = (): Lang => current;
export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  try {
    storage()?.setItem(KEY, lang);
  } catch {
    /* the language still changed */
  }
  apply(lang);
  for (const fn of [...listeners]) fn();
}
/** Put the language and direction on the page before the first screen is drawn. */
export const startLang = (): void => apply(current);
export const useLang = (): Lang => useSyncExternalStore(subscribe, getLang, getLang);
export function useT() {
  const lang = useLang();
  return useCallback((text: string, vars?: Vars) => translate(text, lang, vars), [lang]);
}
export const tNow = (text: string, vars?: Vars): string => translate(text, current, vars);
