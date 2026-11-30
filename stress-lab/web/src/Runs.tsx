import { api } from './api';
import { StatusChip, usePoll, VerdictChip } from './components';
import { clock, ms, num, when } from './format';

// Every run the lab has kept, newest first. Open one for its report.

export function Runs({ go }: { go: (to: string) => void }) {
  const first = usePoll(() => api.runs(), 3000, true, []);
  const data = first.data;
  if (first.error && !data) return <div className="banner bad">{first.error}</div>;
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <div className="stack">
      <div>
        <h1>Runs</h1>
        <p className="muted">Every run is kept with its report, until you delete it.</p>
      </div>
      {data.runs.length === 0 ? (
        <div className="card">
          <p>
            No run yet. <a href="#/">Describe a chain and start one.</a>
          </p>
        </div>
      ) : (
        <div className="card scroll">
          <table>
            <thead>
              <tr>
                <th>Run</th>
                <th>Started</th>
                <th>State</th>
                <th>Verdict</th>
                <th className="num">Branches</th>
                <th className="num">Tills</th>
                <th className="num">Sales</th>
                <th className="num">Sales a second</th>
                <th className="num">p95</th>
                <th className="num">Failed</th>
                <th className="num">Took</th>
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r) => (
                <tr
                  key={r.id}
                  className="click"
                  tabIndex={0}
                  onClick={() => go(`/runs/${r.id}`)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') go(`/runs/${r.id}`);
                  }}
                >
                  <td>
                    <a href={`#/runs/${r.id}`} onClick={(e) => e.stopPropagation()}>
                      {r.name}
                    </a>
                  </td>
                  <td>{when(r.startedAt)}</td>
                  <td>
                    <StatusChip status={r.status} />
                  </td>
                  <td>{r.verdict ? <VerdictChip verdict={r.verdict} /> : <span className="muted">–</span>}</td>
                  <td className="num">{r.branches}</td>
                  <td className="num">{num(r.tills)}</td>
                  <td className="num">{num(r.sales)}</td>
                  <td className="num">{num(r.salesPerSecond, 1)}</td>
                  <td className="num">{r.salesP95 ? ms(r.salesP95) : '–'}</td>
                  <td className="num">{num(r.failedRequests)}</td>
                  <td className="num">{r.finishedAt ? clock((r.finishedAt - r.startedAt) / 1000) : '…'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
