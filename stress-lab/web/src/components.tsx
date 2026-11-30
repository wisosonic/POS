import { useEffect, useState, type ReactNode } from 'react';
import type { RunStatus, Verdict } from './types';

// Small pieces the pages share.

const PATHS: Record<string, string> = {
  check: 'M5 12l5 5 9-10',
  warn: 'M12 4l9 16H3zM12 10v4M12 17.5v.5',
  cross: 'M6 6l12 12M18 6L6 18',
  clock: 'M12 7v5l3 2M12 3a9 9 0 100 18 9 9 0 000-18z',
  stop: 'M7 7h10v10H7z',
  play: 'M8 5l11 7-11 7z',
  dot: 'M12 8a4 4 0 100 8 4 4 0 000-8z',
};
export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** A verdict is never colour alone: an icon and a word go with it. */
export function VerdictChip({ verdict }: { verdict: Verdict | null }) {
  if (!verdict) return <span className="chip">No verdict</span>;
  if (verdict === 'pass')
    return (
      <span className="chip good">
        <Icon name="check" /> Pass
      </span>
    );
  if (verdict === 'degraded')
    return (
      <span className="chip warn">
        <Icon name="warn" /> Degraded
      </span>
    );
  return (
    <span className="chip bad">
      <Icon name="cross" /> Fail
    </span>
  );
}

export function StatusChip({ status }: { status: RunStatus }) {
  if (status === 'running')
    return (
      <span className="chip info">
        <Icon name="play" /> Running
      </span>
    );
  if (status === 'failed')
    return (
      <span className="chip bad">
        <Icon name="cross" /> Could not run
      </span>
    );
  if (status === 'stopped')
    return (
      <span className="chip warn">
        <Icon name="stop" /> Stopped
      </span>
    );
  if (status === 'queued')
    return (
      <span className="chip">
        <Icon name="clock" /> Queued
      </span>
    );
  return (
    <span className="chip">
      <Icon name="check" /> Finished
    </span>
  );
}

export function Tile({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'good' | 'warn' | 'bad' }) {
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className="value" style={tone ? { color: `var(--${tone})` } : undefined}>
        {value}
      </div>
      {sub ? <div className="sub">{sub}</div> : null}
    </div>
  );
}

/** A number box that lets you clear it and type again: the value is passed on whenever the text is a number. */
export function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  hint,
  invalid,
  id,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
  invalid?: boolean;
  id?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    // The value changed from outside (a preset, "run again"): show it, unless what is typed already means the same.
    setText((t) => (Number(t) === value && t.trim() !== '' ? t : String(value)));
  }, [value]);
  return (
    <label className="field">
      {label}
      <input
        id={id}
        type="number"
        inputMode="decimal"
        value={text}
        min={min}
        max={max}
        step={step}
        aria-invalid={invalid || undefined}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== '' && Number.isFinite(n)) onChange(n);
        }}
        onBlur={() => setText(String(value))}
      />
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

/** The hash route: #/ is the new run, #/runs the list, #/runs/<id> one run. */
export function useRoute(): { parts: string[]; go: (to: string) => void } {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [parts, setParts] = useState<string[]>(read);
  useEffect(() => {
    const on = () => setParts(read());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return {
    parts,
    go: (to) => {
      window.location.hash = to;
    },
  };
}

/** Runs `load` now and then again every `everyMs` while `active`; keeps the last answer. */
export function usePoll<T>(
  load: () => Promise<T>,
  everyMs: number,
  active: boolean,
  deps: unknown[],
): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const run = async () => {
      try {
        const d = await load();
        if (alive) {
          setData(d);
          setError(null);
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      }
      if (alive && active) timer = window.setTimeout(run, everyMs);
    };
    void run();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // `load` is not a dependency on purpose: the caller lists what it depends on in `deps`.
  }, [...deps, active, everyMs, tick]);
  return { data, error, reload: () => setTick((t) => t + 1) };
}
