import { getLang, setLang, useLang } from '../lib/lang';

/** One button that shows the OTHER language by its own name (so a person who cannot read this page can still find it). */
export function LanguageSwitch({ className = 'btn ghost' }: { className?: string }) {
  const lang = useLang();
  return (
    <button
      type="button"
      className={className}
      lang={lang === 'ar' ? 'en' : 'ar'}
      onClick={() => setLang(getLang() === 'ar' ? 'en' : 'ar')}
    >
      {lang === 'ar' ? 'English' : 'العربية'}
    </button>
  );
}
