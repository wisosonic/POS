// A small seeded random generator (mulberry32): the same seed gives the same choices, so a run can be repeated.
export type Rng = {
  next: () => number;
  int: (min: number, max: number) => number;
  pick: <T>(items: readonly T[]) => T;
  /** A pick with weights (any units). */
  weighted: <T>(items: readonly (readonly [T, number])[]) => T;
  /** The wait until the next event of a process that averages `perSecond` events a second (exponential). */
  exp: (perSecond: number) => number;
  /** A generator of its own, derived from this one's seed and a name, so two parts of a run do not disturb each other's sequence. */
  fork: (name: string) => Rng;
};

const hash = (text: string): number => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
};

export function rng(seed: number): Rng {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const self: Rng = {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    pick: (items) => items[Math.floor(next() * items.length)]!,
    weighted: (items) => {
      let x = next() * items.reduce((n, [, w]) => n + w, 0);
      for (const [value, w] of items) if ((x -= w) < 0) return value;
      return items[items.length - 1]![0];
    },
    exp: (perSecond) => -Math.log(1 - next()) / perSecond,
    fork: (name) => rng((seed ^ hash(name)) >>> 0),
  };
  return self;
}
