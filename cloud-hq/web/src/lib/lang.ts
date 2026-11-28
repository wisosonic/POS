import { useCallback, useSyncExternalStore } from 'react';
import { applyLang, readLang, saveLang, translate, type Lang, type Vars } from './i18n';

// The chosen language, shared by every page. Changing it redraws every page that uses useT() and turns the page the right way round.

let current: Lang = readLang();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

export const getLang = (): Lang => current;

export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  saveLang(lang);
  applyLang(lang);
  for (const fn of [...listeners]) fn();
}

/** Put the saved language on the page before the first screen is drawn (main.tsx). */
export const startLang = (): void => applyLang(current);

export const useLang = (): Lang => useSyncExternalStore(subscribe, getLang, getLang);

/** The translating function for a page: const t = useT(); t('Branches'); t('Hello, {name}', { name }). */
export function useT() {
  const lang = useLang();
  return useCallback((text: string, vars?: Vars) => translate(text, lang, vars), [lang]);
}

/** For code that is not a page (a word a helper returns): the text in the language chosen right now. */
export const tNow = (text: string, vars?: Vars): string => translate(text, current, vars);
