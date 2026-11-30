import { agoParts } from '../../lib/tills';
import { useT } from '../../store/lang';

/** "12 s ago", "5 min ago", "never": the wording for how long ago something happened, in the chosen language. */
export function useAgo(): (iso: string | null) => string {
  const t = useT();
  return (iso) => {
    const a = agoParts(iso);
    if (a.unit === 'never') return t('not yet');
    if (a.unit === 'now') return t('just now');
    if (a.unit === 's') return t('{n} s ago', { n: a.n });
    if (a.unit === 'min') return t('{n} min ago', { n: a.n });
    if (a.unit === 'h') return t('{n} h ago', { n: a.n });
    return t('{n} days ago', { n: a.n });
  };
}
