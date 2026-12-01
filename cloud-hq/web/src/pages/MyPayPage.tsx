import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { DriverDeliveries } from './DriverDeliveries';
import { ApiError, get, post } from '../lib/api';
import { clock, hm, money } from '../lib/format';
import { getLang, useT } from '../lib/lang';

type Slip = { id: number; fromDay: string; toDay: string; currency: string; netMinor: number };
type Day = { day: string; minutes: number; punches: { at: string; kind: 'in' | 'out' }[]; flags: string[] };

/** What an employee account sees: only their own attendance and their own PAID payslips. Everything here is read through /me, so another person's is never reachable. */
export function MyPayPage({ name, onSignOut }: { name: string; onSignOut: () => void }) {
  const t = useT();
  const slips = useQuery({ queryKey: ['my-slips'], queryFn: () => get<{ data: Slip[] }>('/me/payslips').then((r) => r.data) });
  const days = useQuery({ queryKey: ['my-days'], queryFn: () => get<{ data: Day[] }>('/me/attendance').then((r) => r.data) });
  const [error, setError] = useState('');
  const print = useMutation({
    // The payslip page is made by HQ in the language of the screen (it reads right to left in Arabic).
    mutationFn: (id: number) => post<{ url: string }>(`/me/payslips/${id}/print-link`, { lang: getLang() }),
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: (e) => setError(e instanceof ApiError ? e.message : t('That could not be done.')),
  });
  // An account that is not linked to an employee gets a plain answer, not a broken page.
  const unlinked = [slips.error, days.error].some((e) => e instanceof ApiError && e.code === 'NOT_AN_EMPLOYEE');

  return (
    <main className="page narrow-page">
      <div className="stack">
        <h1>{t('Hello, {name}', { name })}</h1>
        {error && (
          <div className="banner warn" role="alert">
            {error}
          </div>
        )}
        <DriverDeliveries />
        {unlinked ? (
          <div className="banner warn">{t('This account is not linked to an employee yet. Ask HR.')}</div>
        ) : (
          <>
            <section className="card">
              <h2>{t('My payslips')}</h2>
              {(slips.data ?? []).length === 0 ? (
                <p className="muted">{t('No payslip yet. A payslip appears here once the month’s payroll has been paid.')}</p>
              ) : (
                <ul className="plain">
                  {(slips.data ?? []).map((s) => (
                    <li key={s.id} data-testid="my-slip">
                      {t('{from} to {to}:', { from: s.fromDay, to: s.toDay })} <strong>{money(s.netMinor, s.currency)}</strong>{' '}
                      <button className="btn" onClick={() => print.mutate(s.id)} disabled={print.isPending}>
                        {t('Open to print')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card">
              <h2>{t('My attendance, last two weeks')}</h2>
              {(days.data ?? []).length === 0 ? (
                <p className="muted">{t('Nothing recorded.')}</p>
              ) : (
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>{t('Day')}</th>
                        <th>{t('Punches')}</th>
                        <th className="num">{t('Worked')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(days.data ?? []).map((d) => (
                        <tr key={d.day}>
                          <td>{d.day}</td>
                          <td>
                            {d.punches.map((p) => `${p.kind === 'in' ? t('in') : t('out')} ${clock(p.at)}`).join(' · ')}
                            {d.flags.length > 0 && <span className="pill bad"> {t('ask HR to check')}</span>}
                          </td>
                          <td className="num">{hm(d.minutes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
        <p className="actions">
          <button className="btn" onClick={onSignOut}>
            {t('Sign out')}
          </button>
          <LanguageSwitch />
        </p>
      </div>
    </main>
  );
}
