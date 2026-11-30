import { useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { Tile } from './components';
import { clock, ms, num, OP_NAMES, phaseName, when } from './format';
import { branchSeries, LineChart, type ChartSeries } from './LineChart';
import type { Check, Live, Report, Series } from './types';

// The report of a finished run, and the live view of a running one (docs/20 §3). Charts follow the dataviz guide; every number a chart shows is also in a table.

const label = (b: { code: string; kind: 'sale' | 'stock'; tills: number }) =>
  `${b.code} (${b.kind === 'sale' ? `${b.tills} tills` : 'stock'})`;

export function PhaseSteps({ live, report }: { live: Live | null; report: Report | null }) {
  const phases = live?.phases ?? report?.phases ?? [];
  return (
    <ol className="steps" aria-label="Phases of the run">
      {phases.map((p, i) => {
        const now = !p.endedAt && live?.status === 'running';
        const seconds = ((p.endedAt ?? Date.now()) - p.startedAt) / 1000;
        return (
          <li key={`${p.name}-${i}`} className={now ? 'now' : 'done'} aria-current={now ? 'step' : undefined}>
            {phaseName(p.name)}
            {p.detail ? <span className="hint"> · {p.detail}</span> : null} · {clock(seconds)}
          </li>
        );
      })}
    </ol>
  );
}

export function LivePanel({
  live,
  history,
  branches,
}: {
  live: Live;
  history: LivePoint[];
  branches: { index: number; code: string; kind: 'sale' | 'stock'; tills: number }[];
}) {
  const t = live.traffic;
  const sale = branches.filter((b) => b.kind === 'sale');
  const xs = history.map((h) => h.t);
  const rate = branchSeries(
    sale.map((b) => ({ index: b.index, label: label(b) })),
    (i) => history.map((h) => h.byBranch[i]?.rate ?? null),
    'sum',
  );
  const p95 = branchSeries(
    sale.map((b) => ({ index: b.index, label: label(b) })),
    (i) => history.map((h) => h.byBranch[i]?.p95 ?? null),
    'max',
  );
  return (
    <section className="card stack">
      <h2>Right now</h2>
      {!t ? (
        <p className="muted">
          {phaseName(live.phase)}
          {live.detail ? ` — ${live.detail}` : ''}. The traffic starts when the chain is ready.
        </p>
      ) : (
        <>
          <div>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span>
                {clock(t.elapsedSeconds)} of {clock(t.targetSeconds)}
              </span>
              <span className="muted small">{live.phase === 'running' ? 'traffic running' : phaseName(live.phase)}</span>
            </div>
            <div
              className="bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={t.targetSeconds}
              aria-valuenow={Math.min(t.elapsedSeconds, t.targetSeconds)}
            >
              <div style={{ width: `${Math.min(100, (t.elapsedSeconds / t.targetSeconds) * 100)}%` }} />
            </div>
          </div>
          <div className="tiles">
            <Tile
              label="Sales made"
              value={num(t.sales.ok)}
              sub={t.sales.failed > 0 ? `${t.sales.failed} failed` : 'none failed'}
              tone={t.sales.failed > 0 ? 'bad' : undefined}
            />
            <Tile label="Sales a second (last 10 s)" value={num(t.recent.perSecond, 1)} />
            <Tile label="A sale takes (p95, last 10 s)" value={ms(t.recent.p95)} />
            <Tile
              label="This PC: processor"
              value={t.cpuPercent === null ? '–' : `${num(t.cpuPercent)}%`}
              sub={t.freeMemoryGB === null ? undefined : `${num(t.freeMemoryGB, 1)} GB memory free`}
            />
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Branch</th>
                  <th className="num">Sales a second</th>
                  <th className="num">p95</th>
                  <th className="num">Failed (10 s)</th>
                  <th className="num">Waiting to go to HQ</th>
                </tr>
              </thead>
              <tbody>
                {t.byBranch.map((b) => (
                  <tr key={b.index}>
                    <td>{b.code}</td>
                    <td className="num">{num(b.perSecond, 1)}</td>
                    <td className="num">{ms(b.p95)}</td>
                    <td className="num">{b.failed}</td>
                    <td className="num">{b.outbox === null ? '–' : num(b.outbox)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="stack">
            <LineChart
              title="Sales a second"
              subtitle="Each point is the last 10 seconds, per branch."
              xs={xs}
              series={rate}
              format={(v) => num(v, 1)}
              xLabel={clock}
            />
            <LineChart
              title="How long a sale takes"
              subtitle="95th percentile of the last 10 seconds."
              xs={xs}
              series={p95}
              format={ms}
              xLabel={clock}
            />
          </div>
        </>
      )}
    </section>
  );
}

export type LivePoint = {
  t: number;
  byBranch: Record<number, { rate: number; p95: number | null; outbox: number | null }>;
  cpu: number | null;
  mem: number | null;
};

function Charts({ report, series }: { report: Report; series: Series }) {
  const sale = report.byBranch.filter((b) => b.kind === 'sale');
  const all = report.byBranch;
  const xs = series.sales.map((r) => r.t);
  const w = series.bucketSeconds || 1; // a run saved before the window size was kept used one second
  const rate: ChartSeries[] = [
    ...branchSeries(
      sale.map((b) => ({ index: b.index, label: label(b) })),
      (i) => series.sales.map((r) => (r.byBranch[i]?.ok ?? 0) / w),
      'sum',
    ),
  ];
  if (sale.length > 1)
    rate.push({
      key: 'all',
      label: 'All branches',
      color: 'var(--text-muted)',
      values: series.sales.map((r) => sale.reduce((n, b) => n + (r.byBranch[b.index]?.ok ?? 0), 0) / w),
    });
  const p95 = branchSeries(
    sale.map((b) => ({ index: b.index, label: label(b) })),
    (i) => series.sales.map((r) => ((r.byBranch[i]?.ok ?? 0) > 0 ? r.byBranch[i]!.p95 : null)),
    'max',
  );
  const sx = series.sync.map((s) => s.t);
  const backlog = branchSeries(
    all.map((b) => ({ index: b.index, label: label(b) })),
    (i) => series.sync.map((s) => s.branches[i]?.outbox ?? null),
    'sum',
  );
  const st = series.system.map((s) => s.t);
  return (
    <section className="card stack">
      <h2>Over time</h2>
      <LineChart
        title="Sales a second"
        subtitle={`What each branch delivered, in windows of ${w} s.`}
        xs={xs}
        series={rate}
        format={(v) => num(v, 1)}
        xLabel={clock}
      />
      <LineChart
        title="How long a sale takes"
        subtitle="95th percentile in each window; a gap means no sale finished."
        xs={xs}
        series={p95}
        format={ms}
        xLabel={clock}
      />
      <LineChart
        title="Records waiting to go to HQ"
        subtitle="Per branch, sampled every 5 seconds. It rises when HQ is slower than the tills and falls when the branch catches up."
        xs={sx}
        series={backlog}
        format={(v) => num(v)}
        xLabel={clock}
      />
      <div className="grid-charts" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        <LineChart
          title="This PC: processor"
          subtitle="The whole PC, load generator and every server together."
          xs={st}
          series={[{ key: 'cpu', label: 'Processor in use', color: 'var(--series-1)', values: series.system.map((s) => s.cpuPercent) }]}
          format={(v) => `${num(v)}%`}
          xLabel={clock}
          height={180}
        />
        <LineChart
          title="This PC: free memory"
          xs={st}
          series={[{ key: 'mem', label: 'Free memory', color: 'var(--series-3)', values: series.system.map((s) => s.freeMemoryGB) }]}
          format={(v) => `${num(v, 1)} GB`}
          xLabel={clock}
          height={180}
        />
      </div>
    </section>
  );
}

function LongRun({ report }: { report: Report }) {
  const w = report.watch;
  if (!w || report.load.trafficSeconds < 300) return null;
  const d = report.drift;
  const judged = report.load.trafficSeconds >= 1800; // the same half hour as the lab's own rule (src/engine/watch.ts)
  const mbOrDash = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${num(n, 1)} MB`);
  return (
    <section className="card">
      <h2>
        Over a long run{' '}
        <span className={`chip ${judged ? (w.findings.length || w.pauses.length ? 'bad' : 'good') : ''}`}>
          {!judged ? 'too short to judge' : w.findings.length || w.pauses.length ? 'something drifted' : 'steady'}
        </span>
      </h2>
      <p className="hint">
        Memory and database size of every program, measured every {w.everySeconds} s ({w.samples} samples). The baseline is the memory once
        the traffic had settled; a program that keeps growing after that, or a sale that gets slower hour by hour, shows here. Runs shorter
        than half an hour are not judged.
      </p>
      {d ? (
        <p>
          Sales, 95th percentile: <strong>{ms(d.firstP95)}</strong> in the first stretch, <strong>{ms(d.lastP95)}</strong> in the last (each{' '}
          {Math.round(d.windowSeconds / 60)} min).
        </p>
      ) : null}
      {w.pauses.length > 0 ? (
        <p className="banner warn">
          The PC (or the lab) stood still {w.pauses.length} time(s):{' '}
          {w.pauses.map((p) => `${Math.round(p.seconds / 60)} min at ${Math.round(p.atSeconds / 60)} min in`).join('; ')}.
        </p>
      ) : null}
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>Program</th>
              <th className="num">Memory, settled</th>
              <th className="num">Memory, end</th>
              <th className="num">Growth</th>
              <th className="num">Most</th>
              <th className="num">Database, start</th>
              <th className="num">Database, end</th>
              <th className="num">Write-ahead file, most</th>
            </tr>
          </thead>
          <tbody>
            {w.programs.map((p) => (
              <tr key={p.name}>
                <td>{p.name === 'hq' ? 'HQ' : p.name}</td>
                <td className="num">{mbOrDash(p.rssBaselineMB)}</td>
                <td className="num">{mbOrDash(p.rssEndMB)}</td>
                <td className="num">{p.rssGrowthPercent === null ? '–' : `${num(p.rssGrowthPercent, 1)}%`}</td>
                <td className="num">{mbOrDash(p.rssMaxMB)}</td>
                <td className="num">{mbOrDash(p.dbStartMB)}</td>
                <td className="num">{mbOrDash(p.dbEndMB)}</td>
                <td className="num">{mbOrDash(p.walMaxMB)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Checks({ checks }: { checks: Check[] }) {
  const failed = checks.filter((c) => !c.ok);
  const passed = checks.filter((c) => c.ok);
  const scopes = [...new Set(passed.map((c) => c.scope))];
  return (
    <section className="card">
      <h2>
        The money checks{' '}
        <span className={`chip ${failed.length ? 'bad' : 'good'}`}>
          {passed.length} passed, {failed.length} failed
        </span>
      </h2>
      {failed.length > 0 ? (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Where</th>
                <th>What was asked</th>
                <th>What was found</th>
              </tr>
            </thead>
            <tbody>
              {failed.map((c, i) => (
                <tr key={i}>
                  <td>{c.scope}</td>
                  <td>{c.name}</td>
                  <td>{c.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">Every check passed.</p>
      )}
      {passed.length > 0 ? (
        <details style={{ marginTop: 12 }}>
          <summary>The {passed.length} checks that passed</summary>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>Where</th>
                  <th>What was asked</th>
                  <th>What was found</th>
                </tr>
              </thead>
              <tbody>
                {scopes.flatMap((s) =>
                  passed
                    .filter((c) => c.scope === s)
                    .map((c, i) => (
                      <tr key={`${s}-${i}`}>
                        <td>{c.scope}</td>
                        <td>{c.name}</td>
                        <td>{c.detail}</td>
                      </tr>
                    )),
                )}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </section>
  );
}

function Logs({ id, programs }: { id: string; programs: string[] }) {
  const [which, setWhich] = useState<string | null>(null);
  const [text, setText] = useState('');
  useEffect(() => {
    if (which === null) return;
    let alive = true;
    api
      .log(id, which === 'run' ? undefined : which)
      .then((t) => alive && setText(typeof t === 'string' ? t : JSON.stringify(t)))
      .catch((e: unknown) => alive && setText(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [id, which]);
  const names = ['run', ...programs];
  return (
    <section className="card">
      <h2>Logs</h2>
      <div className="tabs">
        {names.map((n) => (
          <button key={n} type="button" className="small" aria-pressed={which === n} onClick={() => setWhich(which === n ? null : n)}>
            {n === 'run' ? 'The lab’s own log' : n}
          </button>
        ))}
      </div>
      {which ? (
        <pre className="log">{text || '(nothing printed)'}</pre>
      ) : (
        <p className="hint">Pick one to read the end of it. Passwords and tokens never reach a log.</p>
      )}
    </section>
  );
}

export function ReportView({ report, series, onAgain }: { report: Report; series: Series | null; onAgain: () => void }) {
  const failed = report.checks.filter((c) => !c.ok).length;
  const target = report.load.target;
  const tone = report.verdict === 'pass' ? 'good' : report.verdict === 'degraded' ? 'warn' : report.verdict === 'fail' ? 'bad' : undefined;
  const programs = useMemo(() => ['hq', ...report.config.branches.map((_, i) => `branch-${i + 1}`)], [report.config.branches]);
  const s = report.totals.sales;
  return (
    <div className="stack">
      <section className="card stack">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div className="row">
            <span className="muted small">
              {when(report.startedAt)} · took {clock((report.finishedAt - report.startedAt) / 1000)}
            </span>
          </div>
          <button type="button" onClick={onAgain}>
            Run this chain again
          </button>
        </div>
        {report.error ? (
          <div className="banner bad" role="alert">
            <strong>The run could not go on:</strong> {report.error.split('\n')[0]}
            {report.errorLog ? <pre className="log">{report.errorLog}</pre> : null}
          </div>
        ) : null}
        {report.verdictReasons.length > 0 && !report.error ? (
          <div className={`banner ${report.verdict === 'fail' ? 'bad' : 'warn'}`}>
            <strong>{report.verdict === 'fail' ? 'Why it failed' : 'Why it is not a pass'}</strong>
            <ul>
              {report.verdictReasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {report.verdict === 'pass' ? (
          <div className="banner good">Everything held: nothing lost or doubled, the branches caught up, and the money adds up.</div>
        ) : null}
        <div className="tiles">
          <Tile label="Sales made" value={num(s.ok)} sub={`${num(report.load.expectedSales)} asked for`} tone={tone} />
          <Tile label="Sales a second" value={num(report.totals.salesPerSecond, 1)} sub={`${num(target.salesPerSecond, 1)} asked for`} />
          <Tile label="A sale takes (p50)" value={ms(s.p50)} />
          <Tile label="A sale takes (p95)" value={ms(s.p95)} sub={`p99 ${ms(s.p99)} · slowest ${ms(s.max)}`} />
          <Tile
            label="Requests that failed"
            value={num(report.totals.failedRequests)}
            sub={`of ${num(report.totals.requests)}`}
            tone={report.totals.failedRequests > 0 ? 'bad' : undefined}
          />
          <Tile
            label="Caught up with HQ"
            value={report.catchUp.caughtUp ? `${num(report.catchUp.seconds, 1)} s` : 'Not in time'}
            sub={`limit ${report.catchUp.limitSeconds} s`}
            tone={report.catchUp.caughtUp ? undefined : 'warn'}
          />
          <Tile
            label="Money checks"
            value={failed === 0 ? 'All passed' : `${failed} failed`}
            sub={`${report.checks.length} asked`}
            tone={failed ? 'bad' : 'good'}
          />
        </div>
      </section>

      <section className="card">
        <h2>Phases</h2>
        <PhaseSteps live={null} report={report} />
      </section>

      {series ? <Charts report={report} series={series} /> : null}

      <section className="card">
        <h2>Each branch</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Branch</th>
                <th>Kind</th>
                <th className="num">Tills</th>
                <th className="num">Sales</th>
                <th className="num">Sales a second</th>
                <th className="num">p50</th>
                <th className="num">p95</th>
                <th className="num">p99</th>
                <th className="num">Failed</th>
                <th className="num">Most waiting for HQ</th>
              </tr>
            </thead>
            <tbody>
              {report.byBranch.map((b) => (
                <tr key={b.index}>
                  <td>{b.code}</td>
                  <td>{b.kind === 'sale' ? 'Sale' : 'Stock'}</td>
                  <td className="num">{b.tills || '–'}</td>
                  <td className="num">{b.kind === 'sale' ? num(b.sales.ok) : '–'}</td>
                  <td className="num">{b.kind === 'sale' ? num(b.salesPerSecond, 1) : '–'}</td>
                  <td className="num">{b.kind === 'sale' ? ms(b.sales.p50) : '–'}</td>
                  <td className="num">{b.kind === 'sale' ? ms(b.sales.p95) : '–'}</td>
                  <td className="num">{b.kind === 'sale' ? ms(b.sales.p99) : '–'}</td>
                  <td className="num">{b.kind === 'sale' ? num(b.sales.failed) : '–'}</td>
                  <td className="num">{num(b.maxOutbox)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Each kind of request</h2>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Request</th>
                <th className="num">Sent</th>
                <th className="num">Failed</th>
                <th className="num">p50</th>
                <th className="num">p95</th>
                <th className="num">p99</th>
                <th className="num">Slowest</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(report.byOp).map(([op, v]) => (
                <tr key={op}>
                  <td>{OP_NAMES[op] ?? op}</td>
                  <td className="num">{num(v!.count)}</td>
                  <td className="num">{num(v!.failed)}</td>
                  <td className="num">{ms(v!.p50)}</td>
                  <td className="num">{ms(v!.p95)}</td>
                  <td className="num">{ms(v!.p99)}</td>
                  <td className="num">{ms(v!.max)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <LongRun report={report} />

      <Checks checks={report.checks} />

      {report.errors.length > 0 ? (
        <section className="card">
          <h2>Requests that failed</h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>What</th>
                  <th className="num">How many</th>
                  <th>The first answer</th>
                </tr>
              </thead>
              <tbody>
                {report.errors.map((e) => (
                  <tr key={e.key}>
                    <td>{e.key}</td>
                    <td className="num">{num(e.count)}</td>
                    <td className="mono small">{e.example || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="card">
        <h2>This PC and the settings</h2>
        <p className="muted small">
          {report.machine.cpu} · {report.machine.cores} cores · {report.machine.memoryGB} GB · {report.machine.os} · Node{' '}
          {report.machine.node}. Processor in use: average {report.machine.cpuAveragePercent}%, peak {report.machine.cpuPeakPercent}%; least
          free memory {report.machine.freeMemoryMinGB} GB. The load generator and every server share it.
        </p>
        <details>
          <summary>The configuration this run used</summary>
          <pre className="log">{JSON.stringify(report.config, null, 2)}</pre>
        </details>
      </section>

      <Logs id={report.id} programs={programs} />
    </div>
  );
}
