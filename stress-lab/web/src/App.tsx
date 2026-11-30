import { api } from './api';
import { StatusChip, useRoute, usePoll } from './components';
import { NewRun } from './NewRun';
import { RunPage } from './RunPage';
import { Runs } from './Runs';

export function App() {
  const { parts, go } = useRoute();
  const setup = usePoll(() => api.setup(), 4000, true, []);
  const section = parts[0] === 'runs' ? 'runs' : 'new';

  return (
    <div className="shell">
      <header className="top">
        <span className="brand">Stress lab</span>
        <nav className="nav" aria-label="Main">
          <a href="#/" aria-current={section === 'new' ? 'page' : undefined}>
            New run
          </a>
          <a href="#/runs" aria-current={section === 'runs' ? 'page' : undefined}>
            Runs
          </a>
        </nav>
        {setup.data?.activeId ? (
          <a className="running-pill" href={`#/runs/${setup.data.activeId}`} style={{ textDecoration: 'none' }}>
            <StatusChip status="running" />
          </a>
        ) : null}
      </header>
      <main>
        {parts[0] === 'runs' && parts[1] ? (
          <RunPage key={parts[1]} id={parts[1]} go={go} />
        ) : parts[0] === 'runs' ? (
          <Runs go={go} />
        ) : setup.data ? (
          // The form is kept while the page polls the setup in the background: it is only built once.
          <NewRun key="new" setup={setup.data} go={go} />
        ) : setup.error ? (
          <div className="banner bad" role="alert">
            {setup.error}
          </div>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </main>
    </div>
  );
}
