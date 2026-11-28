import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError, post } from '../lib/api';
import { IMPORT_TEMPLATE, importActionText } from '../lib/format';

type Row = {
  row: number;
  action: 'create' | 'update' | 'unchanged' | 'error';
  name: string;
  barcode: string;
  changes: string[];
  errors: string[];
  warnings: string[];
};
type Result = {
  dryRun: boolean;
  applied: boolean;
  summary: { create: number; update: number; unchanged: number; errors: number };
  ignoredColumns: string[];
  newLookups: { kind: string; name: string }[];
  rows: Row[];
};

const MAX_SHOWN = 200;

/**
 * Products from a spreadsheet saved as CSV (docs/12 §19). Nothing is guessed and nothing is half-written: the file is checked first and shows
 * every row's result; a file with any problem cannot be applied; applying is one step for the whole chain, and applying the same file again
 * changes nothing.
 */
export function CatalogImport() {
  const queryClient = useQueryClient();
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [createMissing, setCreateMissing] = useState(false);
  const [checked, setChecked] = useState<{ csv: string; createMissing: boolean; result: Result } | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const [error, setError] = useState('');
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : 'The file could not be checked.');

  const check = useMutation({
    mutationFn: () => post<Result>('/products/import', { csv, dryRun: true, createMissing }),
    onSuccess: (result) => {
      setError('');
      setDone(null);
      setChecked({ csv, createMissing, result });
    },
    onError: fail,
  });
  const apply = useMutation({
    mutationFn: () => post<Result>('/products/import', { csv, dryRun: false, createMissing }),
    onSuccess: async (result) => {
      setError('');
      setChecked(null);
      setDone(result);
      // The products, and any category, brand or supplier the file made, are new: whatever the other tabs showed is out of date.
      await queryClient.invalidateQueries({ queryKey: ['products'] });
      await queryClient.invalidateQueries({ queryKey: ['catalog-list'] });
    },
    onError: fail,
  });

  async function pick(file: File | undefined) {
    if (!file) return;
    setCsv(await file.text());
    setFileName(file.name);
    setChecked(null);
    setDone(null);
    setError('');
  }
  function template() {
    const url = URL.createObjectURL(new Blob([IMPORT_TEMPLATE], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'products-template.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  // Applying is only possible for exactly the file and the choice that were checked, and only when the check found no problem.
  const current = checked && checked.csv === csv && checked.createMissing === createMissing ? checked.result : null;
  const changes = current ? current.summary.create + current.summary.update : 0;
  const canApply = !!current && current.summary.errors === 0 && changes > 0;
  const shown = current ? current.rows.filter((r) => !onlyProblems || r.errors.length > 0 || r.warnings.length > 0) : [];

  return (
    <section className="card stack">
      <p className="muted">
        Save your spreadsheet as CSV. The first row names the columns: <code>name</code> is needed, then any of{' '}
        <code>barcode, price, cost, currency, category, brand, unit, supplier, stock_alert, receipt_name</code>. A product is found by its
        barcode. An empty cell leaves a product as it is. Units are never created here.
      </p>
      <div className="row">
        <label className="field">
          The CSV file
          <input type="file" accept=".csv,text/csv" onChange={(e) => void pick(e.target.files?.[0])} />
        </label>
        <button className="btn" onClick={template}>
          Download a template
        </button>
      </div>
      <label className="field">
        {fileName ? `Or change the text of ${fileName}` : 'Or paste the CSV here'}
        <textarea
          rows={6}
          value={csv}
          onChange={(e) => {
            setCsv(e.target.value);
            setDone(null);
          }}
          spellCheck={false}
          aria-label="CSV text"
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} /> Create categories, brands and
        suppliers that are not there yet
      </label>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      <div className="row">
        <button className="btn primary" disabled={!csv.trim() || check.isPending} onClick={() => check.mutate()}>
          Check the file
        </button>
        <button
          className="btn"
          disabled={!canApply || apply.isPending}
          onClick={() => {
            if (window.confirm(`Apply this file? ${changes} product${changes === 1 ? '' : 's'} will change for every shop in the chain.`))
              apply.mutate();
          }}
        >
          Apply to the whole chain
        </button>
      </div>
      <p className="muted small">Nothing is written until you apply. A file with any problem cannot be applied: fix it and check again.</p>

      {done && (
        <div className="banner ok" data-testid="import-done">
          Done: {done.summary.create} new, {done.summary.update} changed, {done.summary.unchanged} already as the file says. Every connected
          branch receives the changes.
        </div>
      )}

      {checked && !current && <div className="banner warn">The file or the choice above changed since it was checked. Check it again.</div>}
      {current && (
        <div className="stack" data-testid="import-result">
          <div className="row">
            <span className="pill ok">{current.summary.create} new</span>
            <span className="pill">{current.summary.update} changed</span>
            <span className="pill">{current.summary.unchanged} unchanged</span>
            <span className={current.summary.errors ? 'pill bad' : 'pill'}>{current.summary.errors} with a problem</span>
          </div>
          {current.summary.errors > 0 && (
            <div className="banner warn">Some rows have a problem, so nothing can be applied yet. They are listed below.</div>
          )}
          {current.ignoredColumns.length > 0 && <p className="muted small">Columns not used: {current.ignoredColumns.join(', ')}</p>}
          {current.newLookups.length > 0 && (
            <p className="small">Will be created: {current.newLookups.map((l) => `${l.kind} "${l.name}"`).join(', ')}</p>
          )}
          <label className="check">
            <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} /> Show only rows with a
            problem or a warning
          </label>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th className="num">Row</th>
                  <th>What happens</th>
                  <th>Product</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, MAX_SHOWN).map((r) => (
                  <tr key={r.row} className={r.action === 'error' ? 'off' : ''} data-testid="import-row">
                    <td className="num">{r.row}</td>
                    <td>{importActionText(r.action)}</td>
                    <td>
                      <strong>{r.name}</strong> <code>{r.barcode}</code>
                    </td>
                    <td>
                      {r.errors.map((e) => (
                        <div key={e} className="pill bad">
                          {e}
                        </div>
                      ))}
                      {r.warnings.map((w) => (
                        <div key={w} className="muted small">
                          {w}
                        </div>
                      ))}
                      {r.changes.length > 0 && <div className="small">{r.changes.join('; ')}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length > MAX_SHOWN && (
            <p className="muted small">
              Showing the first {MAX_SHOWN} of {shown.length} rows.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
