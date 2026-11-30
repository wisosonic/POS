import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from './api';
import { Icon, NumberField } from './components';
import { num } from './format';
import type { Config, Issue, Load, Setup } from './types';

// Where a chain is described (docs/20 §2): the branches and their tills, the catalog, how busy the tills are, the checks around the run. The right-hand panel says what
// the description asks of this PC, as it is typed, using the lab's own preview, so the screen and the server never disagree.

const MIX_LABELS: { key: keyof Config['traffic']['mix']; label: string }[] = [
  { key: 'cashExact', label: 'Exact cash' },
  { key: 'cashChange', label: 'Cash with change' },
  { key: 'usd', label: 'Paid in USD' },
  { key: 'walletSplit', label: 'Split with a wallet' },
  { key: 'omt', label: 'OMT' },
  { key: 'credit', label: 'Partly on account' },
];

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const code = (i: number) => `B${String(i + 1).padStart(2, '0')}`;

export function NewRun({ setup, go }: { setup: Setup; go: (to: string) => void }) {
  const [config, setConfig] = useState<Config>(() => {
    try {
      const saved = sessionStorage.getItem('lab.config');
      if (saved) {
        sessionStorage.removeItem('lab.config');
        return JSON.parse(saved) as Config;
      }
    } catch {
      /* storage blocked: start from the defaults */
    }
    return clone(setup.defaults);
  });
  const [load, setLoad] = useState<Load | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [several, setSeveral] = useState({ count: 3, tills: 5, kind: 'sale' as 'sale' | 'stock' });

  // What the description asks for, asked of the lab a moment after the last change.
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(() => {
      api
        .preview(config)
        .then((r) => {
          if (!alive) return;
          setLoad(r.load);
          setIssues([]);
          setProblem(null);
        })
        .catch((e: unknown) => {
          if (!alive) return;
          setLoad(null);
          if (e instanceof ApiError && e.issues.length > 0) {
            setIssues(e.issues);
            setProblem(null);
          } else setProblem(e instanceof Error ? e.message : String(e));
        });
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [config]);

  const set = (change: (c: Config) => void) =>
    setConfig((c) => {
      const next = clone(c);
      change(next);
      return next;
    });
  const issueFor = (prefix: string) => issues.filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`));
  const mixTotal = useMemo(() => Object.values(config.traffic.mix).reduce((n, v) => n + v, 0), [config.traffic.mix]);
  const blocked = setup.missing.length > 0 || setup.activeId !== null;

  const start = async () => {
    setStarting(true);
    setProblem(null);
    try {
      const r = await api.start(config);
      go(`/runs/${r.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.issues.length > 0) setIssues(e.issues);
      else setProblem(e instanceof Error ? e.message : String(e));
      setStarting(false);
    }
  };

  return (
    <div className="stack">
      <div>
        <h1>New run</h1>
        <p className="muted">
          Describe the chain, then start it. The lab builds real servers on this PC (HQ and every branch), simulates the tills, and writes a
          report.
        </p>
      </div>

      {setup.missing.length > 0 ? (
        <div className="banner bad" role="alert">
          <strong>The lab cannot start a chain yet.</strong>
          <ul>
            {setup.missing.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {setup.activeId ? (
        <div className="banner warn" role="status">
          A run is going. <a href={`#/runs/${setup.activeId}`}>Open it</a> to watch it or stop it; a new one can start when it has ended.
        </div>
      ) : null}

      <div className="grid-2">
        <div className="stack">
          <section className="card">
            <h2>Starting points</h2>
            <div className="row">
              {setup.presets.map((p) => (
                <button key={p.key} type="button" onClick={() => setConfig(clone(p.config))}>
                  {p.config.name ?? p.key}
                </button>
              ))}
            </div>
            <p className="hint" style={{ marginTop: 8 }}>
              A starting point only fills the form; change anything after it.
            </p>
            <label className="field" style={{ marginTop: 12, maxWidth: 360 }}>
              Name of this run
              <input
                type="text"
                value={config.name ?? ''}
                maxLength={80}
                placeholder="optional"
                onChange={(e) => set((c) => void (c.name = e.target.value || undefined))}
              />
            </label>
          </section>

          <section className="card">
            <h2>The chain</h2>
            <p className="muted small">
              A <strong>sale</strong> branch has tills that sell. A <strong>stock</strong> branch is a warehouse: it has no tills and takes
              part through HQ.
            </p>
            <div className="branches" role="list">
              {config.branches.map((b, i) => (
                <div className="branch-row" role="listitem" key={i}>
                  <span className="code">{code(i)}</span>
                  <select
                    aria-label={`Kind of ${code(i)}`}
                    value={b.kind}
                    onChange={(e) =>
                      set((c) => {
                        c.branches[i]!.kind = e.target.value as 'sale' | 'stock';
                        if (e.target.value === 'stock') c.branches[i]!.tills = 0;
                        else if (c.branches[i]!.tills === 0) c.branches[i]!.tills = 5;
                      })
                    }
                  >
                    <option value="sale">Sale branch</option>
                    <option value="stock">Stock branch</option>
                  </select>
                  {b.kind === 'sale' ? (
                    <input
                      type="number"
                      aria-label={`Tills in ${code(i)}`}
                      value={b.tills}
                      min={1}
                      max={setup.limits.tillsPerBranch}
                      onChange={(e) => set((c) => void (c.branches[i]!.tills = Number(e.target.value)))}
                    />
                  ) : (
                    <span className="muted small">no tills</span>
                  )}
                  <span className="spacer" />
                  <button
                    type="button"
                    className="small"
                    disabled={config.branches.length <= 1}
                    onClick={() => set((c) => void c.branches.splice(i, 1))}
                    aria-label={`Remove ${code(i)}`}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            {issueFor('branches').map((i) => (
              <p key={i.path + i.message} className="small" style={{ color: 'var(--bad)' }}>
                {i.message}
              </p>
            ))}
            <div className="row" style={{ marginTop: 12 }}>
              <button
                type="button"
                disabled={config.branches.length >= setup.limits.branches}
                onClick={() => set((c) => void c.branches.push({ kind: 'sale', tills: 5 }))}
              >
                Add a sale branch
              </button>
              <button
                type="button"
                disabled={config.branches.length >= setup.limits.branches}
                onClick={() => set((c) => void c.branches.push({ kind: 'stock', tills: 0 }))}
              >
                Add a stock branch
              </button>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <span className="muted small">Add several:</span>
              <input
                type="number"
                aria-label="How many branches to add"
                style={{ width: 80 }}
                min={1}
                max={setup.limits.branches}
                value={several.count}
                onChange={(e) => setSeveral({ ...several, count: Number(e.target.value) })}
              />
              <select
                aria-label="Kind of the branches to add"
                style={{ width: 150 }}
                value={several.kind}
                onChange={(e) => setSeveral({ ...several, kind: e.target.value as 'sale' | 'stock' })}
              >
                <option value="sale">sale branches</option>
                <option value="stock">stock branches</option>
              </select>
              {several.kind === 'sale' ? (
                <>
                  <span className="muted small">of</span>
                  <input
                    type="number"
                    aria-label="Tills in each added branch"
                    style={{ width: 80 }}
                    min={1}
                    max={setup.limits.tillsPerBranch}
                    value={several.tills}
                    onChange={(e) => setSeveral({ ...several, tills: Number(e.target.value) })}
                  />
                  <span className="muted small">tills</span>
                </>
              ) : null}
              <button
                type="button"
                onClick={() =>
                  set((c) => {
                    const room = setup.limits.branches - c.branches.length;
                    for (let k = 0; k < Math.min(room, Math.max(0, several.count)); k++)
                      c.branches.push({ kind: several.kind, tills: several.kind === 'sale' ? Math.max(1, several.tills) : 0 });
                  })
                }
              >
                Add
              </button>
            </div>
          </section>

          <section className="card">
            <h2>The catalog</h2>
            <div className="fields">
              <NumberField
                label="Products at HQ"
                value={config.catalog.products}
                min={20}
                max={setup.limits.products}
                hint="Every branch pulls all of them through the real sync."
                onChange={(n) => set((c) => void (c.catalog.products = n))}
                invalid={issueFor('catalog.products').length > 0}
              />
              <NumberField
                label="Customers per sale branch"
                value={config.catalog.customers}
                min={0}
                max={setup.limits.customers}
                hint="One in five buys on account."
                onChange={(n) => set((c) => void (c.catalog.customers = n))}
                invalid={issueFor('catalog.customers').length > 0}
              />
            </div>
          </section>

          <section className="card">
            <h2>The traffic</h2>
            <div className="fields">
              <NumberField
                label="How long it runs (seconds)"
                value={config.traffic.durationSeconds}
                min={10}
                max={setup.limits.durationSeconds}
                onChange={(n) => set((c) => void (c.traffic.durationSeconds = n))}
                invalid={issueFor('traffic.durationSeconds').length > 0}
              />
              <NumberField
                label="Ramp-up (seconds)"
                value={config.traffic.rampUpSeconds}
                min={0}
                max={600}
                hint="The tills join one after another over this time."
                onChange={(n) => set((c) => void (c.traffic.rampUpSeconds = n))}
                invalid={issueFor('traffic.rampUpSeconds').length > 0}
              />
              <NumberField
                label="Sales a minute, per till"
                value={config.traffic.salesPerMinutePerTill}
                min={0.1}
                max={1200}
                step={0.5}
                hint="A busy real till makes 2 to 4."
                onChange={(n) => set((c) => void (c.traffic.salesPerMinutePerTill = n))}
                invalid={issueFor('traffic.salesPerMinutePerTill').length > 0}
              />
              <NumberField
                label="Returns (% of sales)"
                value={config.traffic.returnsPercent}
                min={0}
                max={20}
                step={0.5}
                onChange={(n) => set((c) => void (c.traffic.returnsPercent = n))}
              />
              <NumberField
                label="Manager opens the dashboard every (s)"
                value={config.traffic.managerDashboardEverySeconds}
                min={0}
                max={600}
                hint="0 = never."
                onChange={(n) => set((c) => void (c.traffic.managerDashboardEverySeconds = n))}
              />
              <NumberField
                label="Manager runs an all-history report every (s)"
                value={config.traffic.managerReportEverySeconds}
                min={0}
                max={600}
                hint="0 = never. The heavy ones."
                onChange={(n) => set((c) => void (c.traffic.managerReportEverySeconds = n))}
              />
              <NumberField
                label="HQ staff read the chain reports every (s)"
                value={config.traffic.hqReadEverySeconds}
                min={0}
                max={600}
                hint="0 = never."
                onChange={(n) => set((c) => void (c.traffic.hqReadEverySeconds = n))}
              />
              <NumberField
                label="Every program takes a backup every (s)"
                value={config.traffic.backupEverySeconds}
                min={0}
                max={86400}
                hint="0 = never. HQ and every branch at the same moment, while the tills sell."
                onChange={(n) => set((c) => void (c.traffic.backupEverySeconds = n))}
              />
            </div>
            <h3 style={{ marginTop: 16 }}>How sales are paid</h3>
            <p className="hint">Any units: they are shares of each other.</p>
            <div className="fields">
              {MIX_LABELS.map((m) => (
                <NumberField
                  key={m.key}
                  label={m.label}
                  value={config.traffic.mix[m.key]}
                  min={0}
                  max={100}
                  hint={mixTotal > 0 ? `${Math.round((config.traffic.mix[m.key] / mixTotal) * 100)}% of sales` : undefined}
                  onChange={(n) => set((c) => void (c.traffic.mix[m.key] = n))}
                />
              ))}
            </div>
            {issueFor('traffic').map((i) => (
              <p key={i.path + i.message} className="small" style={{ color: 'var(--bad)' }}>
                {i.message}
              </p>
            ))}
          </section>

          <section className="card">
            <h2>Around the run</h2>
            <div className="fields">
              <NumberField
                label="Most to wait for the branches to catch up (s)"
                value={config.limits.drainSeconds}
                min={5}
                max={600}
                hint="After the traffic stops, until every branch has sent everything to HQ."
                onChange={(n) => set((c) => void (c.limits.drainSeconds = n))}
              />
              <NumberField
                label="Seed"
                value={config.seed}
                min={1}
                max={2_000_000_000}
                hint="The same seed repeats the same products and choices."
                onChange={(n) => set((c) => void (c.seed = n))}
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={config.limits.keepData}
                onChange={(e) => set((c) => void (c.limits.keepData = e.target.checked))}
              />
              Keep the databases after the run (they can be large; the logs are always kept)
            </label>
          </section>
        </div>

        <aside className="stack">
          <section className="card preview" aria-live="polite">
            <h2>What this asks for</h2>
            {load ? (
              <>
                <dl>
                  <div>
                    <dt>Tills</dt>
                    <dd>{num(load.tills)}</dd>
                  </div>
                  <div>
                    <dt>Servers</dt>
                    <dd>{num(load.servers)}</dd>
                  </div>
                  <div>
                    <dt>Sales a second</dt>
                    <dd>{num(load.salesPerSecond, 1)}</dd>
                  </div>
                  <div>
                    <dt>Requests a second</dt>
                    <dd>{num(load.requestsPerSecond, 1)}</dd>
                  </div>
                </dl>
                <p className="muted small">
                  About {num(load.expectedSales)} sales over {config.traffic.durationSeconds} s, from {load.saleBranches} sale and{' '}
                  {load.stockBranches} stock branches. This PC has {setup.machine.cores} cores and {setup.machine.memoryGB} GB.
                </p>
                {load.warnings.map((w) => (
                  <div className="banner warn small" key={w} style={{ marginTop: 8 }}>
                    <Icon name="warn" /> {w}
                  </div>
                ))}
              </>
            ) : issues.length > 0 ? (
              <div className="banner bad small" role="alert">
                <strong>Fix this first:</strong>
                <ul>
                  {issues.map((i) => (
                    <li key={i.path + i.message}>
                      {i.path ? <span className="mono">{i.path}</span> : null} {i.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="muted">{problem ?? 'Working it out…'}</p>
            )}
            <button
              type="button"
              className="primary"
              style={{ marginTop: 12, width: '100%', justifyContent: 'center' }}
              disabled={!load || blocked || starting}
              onClick={start}
            >
              <Icon name="play" /> {starting ? 'Starting…' : 'Start the run'}
            </button>
            {problem && load ? (
              <p className="small" style={{ color: 'var(--bad)', marginTop: 8 }} role="alert">
                {problem}
              </p>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  );
}
