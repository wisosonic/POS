import { useEffect, useId, useRef, useState } from 'react';

// A line chart in plain SVG, built to the data-visualization guide: 2 px lines, hairline recessive grid, a legend for two or more series (the colours are the
// validated categorical slots, never cycled), a crosshair that snaps to the nearest point with ONE tooltip that lists every series, a 2 px surface ring on the
// hover dots, keyboard arrows, and a table view of the same numbers (so nothing is only in a colour or a tooltip).

export type ChartSeries = { key: string; label: string; color: string; values: (number | null)[] };

const SLOTS = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
  'var(--series-7)',
  'var(--series-8)',
];

/**
 * One series per branch, the first eight in the order given, each with its own fixed colour; the rest are folded into ONE grey "Other branches" line (never a ninth
 * hue). `combine` says how the folded branches add up: a sum for a rate or a backlog, the worst for a latency.
 */
export function branchSeries(
  items: { index: number; label: string }[],
  valuesFor: (index: number) => (number | null)[],
  combine: 'sum' | 'max',
): ChartSeries[] {
  const out: ChartSeries[] = items
    .slice(0, 8)
    .map((b, i) => ({ key: String(b.index), label: b.label, color: SLOTS[i]!, values: valuesFor(b.index) }));
  const rest = items.slice(8);
  if (rest.length > 0) {
    const all = rest.map((b) => valuesFor(b.index));
    const length = Math.max(...all.map((v) => v.length));
    const values = Array.from({ length }, (_, i) => {
      const present = all.map((v) => v[i]).filter((x): x is number => typeof x === 'number');
      if (present.length === 0) return null;
      return combine === 'sum' ? present.reduce((n, x) => n + x, 0) : Math.max(...present);
    });
    out.push({ key: 'other', label: `Other branches (${rest.length})`, color: 'var(--series-other)', values });
  }
  return out;
}

const MARGIN = { top: 10, right: 14, bottom: 24, left: 52 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / pow;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * pow;
}

export function LineChart({
  title,
  subtitle,
  xs,
  series,
  format,
  xLabel,
  height = 220,
}: {
  title: string;
  subtitle?: string;
  xs: number[];
  series: ChartSeries[];
  format: (v: number) => string;
  xLabel: (x: number) => string;
  height?: number;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const descId = useId();

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(280, el.clientWidth)));
    ro.observe(el);
    setWidth(Math.max(280, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  // A value that is not a finite number is a gap, never a coordinate.
  const clean = (v: number | null | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  series = series.map((s) => ({ ...s, values: s.values.map(clean) }));
  const hasData = xs.length > 1 && series.some((s) => s.values.some((v) => v !== null));
  const max = niceMax(Math.max(0, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null))));
  const w = width - MARGIN.left - MARGIN.right;
  const h = height - MARGIN.top - MARGIN.bottom;
  const x0 = xs[0] ?? 0;
  const x1 = xs[xs.length - 1] ?? 1;
  const sx = (x: number) => MARGIN.left + (x1 === x0 ? 0 : ((x - x0) / (x1 - x0)) * w);
  const sy = (v: number) => MARGIN.top + h - (v / max) * h;
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * max);
  const xTickCount = Math.max(2, Math.min(7, Math.floor(w / 90)));
  const xTicks = Array.from({ length: xTickCount }, (_, i) => x0 + ((x1 - x0) * i) / (xTickCount - 1));

  const pathOf = (values: (number | null)[]) => {
    let d = '';
    let pen = false;
    values.forEach((v, i) => {
      if (v === null || i >= xs.length) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${sx(xs[i]!).toFixed(1)},${sy(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const nearest = (clientX: number, rect: DOMRect) => {
    const x = x0 + ((clientX - rect.left - MARGIN.left) / w) * (x1 - x0);
    let lo = 0;
    let hi = xs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid]! < x) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(xs[lo - 1]! - x) <= Math.abs(xs[lo]! - x)) lo--;
    return lo;
  };

  const tipLeft = hover === null ? 0 : sx(xs[hover]!);
  const flip = tipLeft > width * 0.6;
  const step = Math.max(1, Math.ceil(xs.length / 40));

  return (
    <div className="chart" ref={wrap}>
      <div className="chart-head">
        <div>
          <h3 style={{ margin: 0, color: 'var(--text)' }}>{title}</h3>
          {subtitle ? <div className="hint">{subtitle}</div> : null}
        </div>
        <button type="button" className="link small" onClick={() => setTable((t) => !t)} aria-pressed={table}>
          {table ? 'Show the chart' : 'Show as a table'}
        </button>
      </div>
      {series.length >= 2 ? (
        <div className="legend">
          {series.map((s) => (
            <span key={s.key}>
              <i className="key" style={{ color: s.color }} />
              {s.label}
            </span>
          ))}
        </div>
      ) : null}
      {!hasData ? (
        <div className="muted small" style={{ padding: '24px 0' }}>
          Nothing to draw yet.
        </div>
      ) : table ? (
        <div className="scroll" style={{ maxHeight: height + 60 }}>
          <table>
            <thead>
              <tr>
                <th>Time</th>
                {series.map((s) => (
                  <th key={s.key} className="num">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {xs.map((x, i) =>
                i % step === 0 ? (
                  <tr key={x}>
                    <td>{xLabel(x)}</td>
                    {series.map((s) => (
                      <td key={s.key} className="num">
                        {s.values[i] === null || s.values[i] === undefined ? '–' : format(s.values[i]!)}
                      </td>
                    ))}
                  </tr>
                ) : null,
              )}
            </tbody>
          </table>
        </div>
      ) : (
        <>
          <svg
            width={width}
            height={height}
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-labelledby={descId}
            tabIndex={0}
            onPointerMove={(e) => setHover(nearest(e.clientX, e.currentTarget.getBoundingClientRect()))}
            onPointerLeave={() => setHover(null)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') setHover((h0) => Math.min(xs.length - 1, (h0 ?? -1) + 1));
              else if (e.key === 'ArrowLeft') setHover((h0) => Math.max(0, (h0 ?? xs.length) - 1));
              else if (e.key === 'Escape') setHover(null);
            }}
            onBlur={() => setHover(null)}
          >
            <title
              id={descId}
            >{`${title}. ${series.map((s) => s.label).join(', ')}. Use the arrow keys to read each point, or show it as a table.`}</title>
            {yTicks.map((t) => (
              <g key={t}>
                <line
                  x1={MARGIN.left}
                  x2={width - MARGIN.right}
                  y1={sy(t)}
                  y2={sy(t)}
                  stroke={t === 0 ? 'var(--axis)' : 'var(--grid)'}
                  strokeWidth={1}
                />
                <text x={MARGIN.left - 8} y={sy(t) + 4} textAnchor="end" fontSize={11} fill="var(--text-muted)">
                  {format(t)}
                </text>
              </g>
            ))}
            {xTicks.map((t) => (
              <text key={t} x={sx(t)} y={height - 6} textAnchor="middle" fontSize={11} fill="var(--text-muted)">
                {xLabel(t)}
              </text>
            ))}
            {series.map((s) => (
              <path
                key={s.key}
                d={pathOf(s.values)}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}
            {hover !== null ? (
              <g>
                <line x1={sx(xs[hover]!)} x2={sx(xs[hover]!)} y1={MARGIN.top} y2={MARGIN.top + h} stroke="var(--axis)" strokeWidth={1} />
                {series.map((s) =>
                  s.values[hover] === null || s.values[hover] === undefined ? null : (
                    <circle
                      key={s.key}
                      cx={sx(xs[hover]!)}
                      cy={sy(s.values[hover]!)}
                      r={4.5}
                      fill={s.color}
                      stroke="var(--surface)"
                      strokeWidth={2}
                    />
                  ),
                )}
              </g>
            ) : null}
          </svg>
          {hover !== null ? (
            <div className="tooltip" style={{ top: 44, ...(flip ? { right: width - tipLeft + 12 } : { left: tipLeft + 12 }) }}>
              <div className="t">{xLabel(xs[hover]!)}</div>
              {series.map((s) => (
                <div className="r" key={s.key}>
                  <span>
                    <i className="key" style={{ color: s.color }} />
                    {s.label}
                  </span>
                  <b>{s.values[hover] === null || s.values[hover] === undefined ? '–' : format(s.values[hover]!)}</b>
                </div>
              ))}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
