import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { Icon, StatusChip, usePoll, VerdictChip } from './components';
import { when } from './format';
import { LivePanel, PhaseSteps, ReportView, type LivePoint } from './ReportView';
import type { Config, Series } from './types';

// One run: while it goes, a live view (polled once a second) with a Stop button; when it has ended, its report. A stopped run still has a real report.

export function RunPage({ id, go }: { id: string; go: (to: string) => void }) {
  const [running, setRunning] = useState(true);
  const { data, error } = usePoll(() => api.run(id), 1000, running, [id]);
  const [series, setSeries] = useState<Series | null>(null);
  const [history, setHistory] = useState<LivePoint[]>([]);
  const [stopping, setStopping] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const lastT = useRef(-1);

  const status = data?.summary.status;
  useEffect(() => {
    setRunning(status === undefined || status === 'running');
  }, [status]);

  // The picture of what is happening now, built from what each poll says.
  const t = data?.live?.traffic;
  useEffect(() => {
    if (!t || t.elapsedSeconds === lastT.current) return;
    lastT.current = t.elapsedSeconds;
    setHistory((h) => [
      ...h.slice(-600),
      {
        t: t.elapsedSeconds,
        byBranch: Object.fromEntries(
          t.byBranch.map((b) => [b.index, { rate: b.perSecond, p95: b.p95 > 0 ? b.p95 : null, outbox: b.outbox }]),
        ),
        cpu: t.cpuPercent,
        mem: t.freeMemoryGB,
      },
    ]);
  }, [t]);

  // The per-second figures exist once the run has ended.
  useEffect(() => {
    if (!data?.report) return;
    let alive = true;
    api
      .series(id)
      .then((s) => alive && setSeries(s))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id, data?.report]);

  const stop = async () => {
    setStopping(true);
    try {
      await api.stop(id);
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Could not stop the run.');
      setStopping(false);
    }
  };
  const remove = async () => {
    if (!window.confirm('Delete this run and its report?')) return;
    try {
      await api.remove(id);
      go('/runs');
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'Could not delete the run.');
    }
  };
  const again = (config: Config | null) => {
    if (!config) return;
    try {
      sessionStorage.setItem('lab.config', JSON.stringify(config));
    } catch {
      /* storage blocked: the form opens with its defaults */
    }
    go('/');
  };

  if (error && !data) return <div className="banner bad">{error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  const { summary, live, report, config } = data;
  const branches =
    (config ?? report?.config)?.branches.map((b, i) => ({
      index: i + 1,
      code: `B${String(i + 1).padStart(2, '0')}`,
      kind: b.kind,
      tills: b.tills,
    })) ?? [];

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div>
          <p className="small">
            <a href="#/runs">← All runs</a>
          </p>
          <h1>{summary.name}</h1>
          <div className="row">
            <StatusChip status={summary.status} />
            {summary.verdict ? <VerdictChip verdict={summary.verdict} /> : null}
            <span className="muted small">
              {when(summary.startedAt)} · {summary.branches} branches, {summary.tills} tills
            </span>
          </div>
        </div>
        <div className="row">
          {summary.status === 'running' ? (
            <button type="button" className="danger" disabled={stopping} onClick={stop}>
              <Icon name="stop" /> {stopping ? 'Stopping…' : 'Stop the run'}
            </button>
          ) : (
            <button type="button" onClick={remove}>
              Delete this run
            </button>
          )}
        </div>
      </div>
      {problem ? (
        <div className="banner bad" role="alert">
          {problem}
        </div>
      ) : null}
      {summary.status === 'running' && stopping ? (
        <div className="banner" role="status">
          Stopping: the traffic ends now, then the chain still catches up and is checked, so the report is real.
        </div>
      ) : null}

      {live ? (
        <>
          <section className="card">
            <h2>Where it is</h2>
            <PhaseSteps live={live} report={null} />
          </section>
          <LivePanel live={live} history={history} branches={branches} />
        </>
      ) : null}

      {!live && summary.status === 'running' ? (
        <div className="banner warn">
          This run is marked as running, but the lab is not running it any more (the lab was closed). It was stopped.
        </div>
      ) : null}

      {report ? <ReportView report={report} series={series} onAgain={() => again(config ?? report.config)} /> : null}
    </div>
  );
}
