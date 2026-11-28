import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, api, get, post } from '../lib/api';
import { hm, money, parseMinor, RUN_STEPS, RUN_WORDS } from '../lib/format';
import { useEmployees } from './PeoplePage';
import { getLang, useT } from '../lib/lang';

type Total = {
  currency: string;
  payslips: number;
  grossMinor: number;
  deductionsMinor: number;
  netMinor: number;
  employerCostMinor: number;
};
type Run = {
  id: number;
  fromDay: string;
  toDay: string;
  status: (typeof RUN_STEPS)[number];
  note: string | null;
  warnings: { employeeId: number | null; code: string; message: string }[];
  totals: Total[];
};
type Line = { side: string; code: string; label: string; amountMinor: number };
type Slip = {
  id: number;
  employeeId: number;
  employeeCode: string;
  employeeName: string;
  currency: string;
  daysWorked: number;
  regularMinutes: number;
  overtimeMinutes: number;
  grossMinor: number;
  deductionsMinor: number;
  netMinor: number;
  employerCostMinor: number;
  lines: Line[];
};
type Input = { id: number; employeeId: number; kind: 'earning' | 'deduction'; label: string; amountMinor: number };
type RunFull = Run & { payslips: Slip[]; inputs: Input[] };
type Step = 'calculate' | 'approve' | 'pay' | 'lock';

const monthStart = () => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString().slice(0, 10);
const today = () => new Date().toISOString().slice(0, 10);

/** Pay is the most sensitive data HQ holds: this page is for payroll and admin only (the server refuses everyone else). Amounts stay on this screen. */
export function PayrollPage() {
  const [openId, setOpenId] = useState<number | null>(null);
  return openId === null ? <Runs onOpen={setOpenId} /> : <RunView id={openId} onBack={() => setOpenId(null)} />;
}

function Runs({ onOpen }: { onOpen: (id: number) => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const runs = useQuery({ queryKey: ['runs'], queryFn: () => get<{ data: Run[] }>('/payroll/runs').then((r) => r.data) });
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [error, setError] = useState('');
  const create = useMutation({
    mutationFn: () => post<{ id: number }>('/payroll/runs', { fromDay: from, toDay: to }),
    onSuccess: async (r) => {
      await queryClient.invalidateQueries({ queryKey: ['runs'] });
      onOpen(r.id);
    },
    onError: (e) => setError(e instanceof ApiError ? e.message : t('That could not be done.')),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    create.mutate();
  }
  return (
    <div className="stack">
      <h1>{t('Payroll')}</h1>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      <section className="card">
        {runs.isLoading ? (
          <p className="muted">{t('Loading…')}</p>
        ) : (runs.data ?? []).length === 0 ? (
          <p className="muted">{t('No payroll runs yet.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Period')}</th>
                  <th>{t('State')}</th>
                  <th className="num">{t('Net pay')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {(runs.data ?? []).map((r) => (
                  <tr key={r.id} data-testid="run-row">
                    <td>{t('{from} to {to}', { from: r.fromDay, to: r.toDay })}</td>
                    <td>
                      <span className={`pill ${r.status === 'locked' || r.status === 'paid' ? 'ok' : ''}`}>{t(r.status)}</span>
                    </td>
                    <td className="num">{r.totals.map((tot) => money(tot.netMinor, tot.currency)).join(' + ') || '-'}</td>
                    <td className="actions">
                      <button className="btn" onClick={() => onOpen(r.id)}>
                        {t('Open')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <form className="card" onSubmit={submit}>
        <h2>{t('Start a payroll run')}</h2>
        <div className="row">
          <label className="field">
            {t('From')}
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} required />
          </label>
          <label className="field">
            {t('To')}
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} required />
          </label>
          <button className="btn primary" type="submit" disabled={create.isPending}>
            {t('Start')}
          </button>
        </div>
      </form>
    </div>
  );
}

function RunView({ id, onBack }: { id: number; onBack: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const employees = useEmployees();
  const run = useQuery({ queryKey: ['run', id], queryFn: () => get<RunFull>(`/payroll/runs/${id}`) });
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [openSlip, setOpenSlip] = useState<number | null>(null);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['run', id] });
    await queryClient.invalidateQueries({ queryKey: ['runs'] });
  };
  const fail = (e: unknown) => {
    setNotice('');
    setError(e instanceof ApiError ? e.message : t('That could not be done.'));
  };
  const name = (eid: number) => (employees.data ?? []).find((e) => e.id === eid)?.name ?? t('Employee {id}', { id: eid });

  const step = useMutation({
    mutationFn: (what: Step) => post<{ payslips?: number; skipped?: { message: string }[] }>(`/payroll/runs/${id}/${what}`),
    onSuccess: async (r, what) => {
      setError('');
      setNotice(
        what === 'calculate'
          ? `${r.payslips === 1 ? t('Worked out 1 payslip.') : t('Worked out {n} payslips.', { n: r.payslips ?? 0 })}${r.skipped?.length ? ` ${t('{n} skipped: see the warnings.', { n: r.skipped.length })}` : ''}`
          : t('Done: {what}.', { what: t(what) }),
      );
      await refresh();
    },
    onError: fail,
  });

  const [who, setWho] = useState('');
  const [kind, setKind] = useState<'earning' | 'deduction'>('earning');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  // The line is in the person's own pay currency: ask HQ which profile is in force for them at the end of the period.
  const profiles = useQuery({
    queryKey: ['profiles', who],
    queryFn: () => get<{ data: { effectiveFrom: string; currency: string }[] }>(`/employees/${who}/pay-profiles`).then((p) => p.data),
    enabled: who !== '',
  });
  const cur = (profiles.data ?? []).find((p) => p.effectiveFrom <= (run.data?.toDay ?? '9999'))?.currency ?? 'LBP';
  const minor = parseMinor(amount, cur);
  const addInput = useMutation({
    mutationFn: () => post(`/payroll/runs/${id}/inputs`, { employeeId: Number(who), kind, label: label.trim(), amountMinor: minor }),
    onSuccess: async () => {
      setError('');
      setLabel('');
      setAmount('');
      await refresh();
    },
    onError: fail,
  });
  const removeInput = useMutation({
    mutationFn: (inputId: number) => api('DELETE', `/payroll/runs/${id}/inputs/${inputId}`),
    onSuccess: () => refresh(),
    onError: fail,
  });
  const printSlip = useMutation({
    mutationFn: (slipId: number) => post<{ url: string }>(`/payroll/payslips/${slipId}/print-link`, { lang: getLang() }),
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: fail,
  });

  if (run.isLoading) return <p className="muted">{t('Loading…')}</p>;
  if (!run.data) return <p className="banner warn">{t('That run could not be loaded.')}</p>;
  const r = run.data;
  const editable = r.status === 'draft' || r.status === 'calculated';
  const next: { what: Step; label: string }[] =
    r.status === 'draft'
      ? [{ what: 'calculate', label: t('Calculate') }]
      : r.status === 'calculated'
        ? [
            { what: 'calculate', label: t('Calculate again') },
            { what: 'approve', label: t('Approve') },
          ]
        : r.status === 'approved'
          ? [{ what: 'pay', label: t('Mark as paid') }]
          : r.status === 'paid'
            ? [{ what: 'lock', label: t('Lock') }]
            : [];
  const go = (what: Step) => {
    if (
      what !== 'calculate' &&
      what !== 'lock' &&
      !window.confirm(t('Are you sure? After “{what}” the figures of this run cannot be changed.', { what: t(what) }))
    )
      return;
    step.mutate(what);
  };
  const last = next[next.length - 1]?.what;

  return (
    <div className="stack">
      <p>
        <button className="btn ghost" onClick={onBack}>
          {t('← All runs')}
        </button>
      </p>
      <h1>{t('Payroll {from} to {to}', { from: r.fromDay, to: r.toDay })}</h1>
      <ol className="steps" aria-label={t('Where the run is')}>
        {RUN_STEPS.map((s) => (
          <li key={s} className={s === r.status ? 'now' : RUN_STEPS.indexOf(s) < RUN_STEPS.indexOf(r.status) ? 'past' : ''}>
            {t(s)}
          </li>
        ))}
      </ol>
      <p className="muted">{t(RUN_WORDS[r.status] ?? r.status)}</p>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {notice && <div className="banner ok">{notice}</div>}
      {r.warnings.length > 0 && (
        <div className="banner warn">
          <strong>{t('Look at these before approving:')}</strong>
          <ul>
            {r.warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="actions">
        {next.map((n) => (
          <button key={n.what} className={n.what === last ? 'btn primary' : 'btn'} disabled={step.isPending} onClick={() => go(n.what)}>
            {n.label}
          </button>
        ))}
      </div>

      {r.totals.length > 0 && (
        <div className="tiles">
          {r.totals.map((tot) => (
            <div className="tile" key={tot.currency}>
              <span className="muted">
                {tot.currency} · {t('{n} payslips', { n: tot.payslips })}
              </span>
              <strong>{money(tot.netMinor, tot.currency)}</strong>
              <span className="muted small">
                {t('gross {gross} · deductions {deductions} · employer contributions {employer}', {
                  gross: money(tot.grossMinor, tot.currency),
                  deductions: money(tot.deductionsMinor, tot.currency),
                  employer: money(tot.employerCostMinor, tot.currency),
                })}
              </span>
            </div>
          ))}
        </div>
      )}

      <section className="card">
        <h2>{t('Payslips')}</h2>
        {r.payslips.length === 0 ? (
          <p className="muted">{t('Nothing calculated yet.')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('Person')}</th>
                  <th className="num">{t('Days')}</th>
                  <th className="num">{t('Worked')}</th>
                  <th className="num">{t('Gross')}</th>
                  <th className="num">{t('Deductions')}</th>
                  <th className="num">{t('Net')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {r.payslips.flatMap((s) => [
                  <tr key={s.id} data-testid="slip-row">
                    <td>
                      <strong>{s.employeeName}</strong> <span className="muted">{s.employeeCode}</span>
                    </td>
                    <td className="num">{s.daysWorked}</td>
                    <td className="num">
                      {hm(s.regularMinutes + s.overtimeMinutes)}
                      {s.overtimeMinutes > 0 && (
                        <span className="muted small"> {t('({time} overtime)', { time: hm(s.overtimeMinutes) })}</span>
                      )}
                    </td>
                    <td className="num">{money(s.grossMinor, s.currency)}</td>
                    <td className="num">{money(s.deductionsMinor, s.currency)}</td>
                    <td className="num">
                      <strong>{money(s.netMinor, s.currency)}</strong>
                    </td>
                    <td className="actions">
                      <button
                        className="btn"
                        onClick={() => setOpenSlip(openSlip === s.id ? null : s.id)}
                        aria-expanded={openSlip === s.id}
                      >
                        {t('Lines')}
                      </button>
                      <button className="btn" disabled={printSlip.isPending} onClick={() => printSlip.mutate(s.id)}>
                        {t('Print')}
                      </button>
                    </td>
                  </tr>,
                  openSlip === s.id ? (
                    <tr key={`${s.id}-lines`}>
                      <td colSpan={7}>
                        <table className="inner">
                          <tbody>
                            {s.lines.map((l, i) => (
                              <tr key={i}>
                                <td>{l.label}</td>
                                <td className="muted small">{t(l.side)}</td>
                                <td className="num">
                                  {l.side === 'deduction' ? '-' : ''}
                                  {money(l.amountMinor, s.currency)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  ) : null,
                ])}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="card">
        <h2>{t('Extra lines for this run')}</h2>
        <p className="muted small">{t('A bonus or a deduction for one person, in this run only. Calculate again after changing them.')}</p>
        {r.inputs.length > 0 && (
          <ul className="plain">
            {r.inputs.map((i) => (
              <li key={i.id}>
                {name(i.employeeId)}: {i.kind === 'deduction' ? t('minus') : t('plus')}{' '}
                <strong>{i.amountMinor.toLocaleString('en-US')}</strong> {t('for')} {i.label}
                {editable && (
                  <button className="link" onClick={() => removeInput.mutate(i.id)} aria-label={t('Remove {name}', { name: i.label })}>
                    {t('remove')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {editable && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addInput.mutate();
            }}
          >
            <div className="row">
              <label className="field">
                {t('Person')}
                <select value={who} onChange={(e) => setWho(e.target.value)} required>
                  <option value="">{t('Choose…')}</option>
                  {(employees.data ?? [])
                    .filter((e) => e.active)
                    .map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                </select>
              </label>
              <label className="field">
                {t('Kind')}
                <select value={kind} onChange={(e) => setKind(e.target.value === 'deduction' ? 'deduction' : 'earning')}>
                  <option value="earning">{t('Bonus (plus)')}</option>
                  <option value="deduction">{t('Deduction (minus)')}</option>
                </select>
              </label>
              <label className="field grow">
                {t('What for')}
                <input value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
              </label>
              <label className="field">
                {t('Amount ({currency})', { currency: cur })}
                <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoComplete="off" />
              </label>
              <button
                className="btn"
                type="submit"
                disabled={addInput.isPending || who === '' || label.trim() === '' || minor === null || minor < 1}
              >
                {t('Add')}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
