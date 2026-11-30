import { describe, expect, it } from 'vitest';
import { AWAY_SECONDS, ONLINE_SECONDS, TillWatch } from '../../src/modules/terminals/watch';

// When a till was last heard (docs/21 §1): the state comes from how long it has been silent, and a till never heard has been silent since the server started.
describe('US-activity: TillWatch', () => {
  const make = () => {
    let now = 1_000_000;
    const watch = new TillWatch(() => now);
    return { watch, at: (ms: number) => (now = ms), advance: (s: number) => (now += s * 1000), now: () => now };
  };

  it('a till nobody has heard is offline, and has been silent since the server started', () => {
    const t = make();
    expect(t.watch.lastHeard('T1')).toBeNull();
    expect(t.watch.stateOf('T1')).toBe('offline');
    t.advance(90);
    expect(t.watch.silentSeconds('T1')).toBe(90);
  });

  it('is online for 20 seconds after it answers, away until five minutes, then offline', () => {
    const t = make();
    t.watch.heardFrom('T1');
    expect(t.watch.stateOf('T1')).toBe('online');
    t.advance(ONLINE_SECONDS);
    expect(t.watch.stateOf('T1')).toBe('online'); // the boundary is online
    t.advance(1);
    expect(t.watch.stateOf('T1')).toBe('away');
    t.advance(AWAY_SECONDS - ONLINE_SECONDS - 1);
    expect(t.watch.stateOf('T1')).toBe('away');
    t.advance(1);
    expect(t.watch.stateOf('T1')).toBe('offline');
  });

  it('keeps each till apart, and an answer starts the clock again', () => {
    const t = make();
    t.watch.heardFrom('T1');
    t.advance(100);
    t.watch.heardFrom('T2');
    expect(t.watch.stateOf('T1')).toBe('away');
    expect(t.watch.stateOf('T2')).toBe('online');
    t.watch.heardFrom('T1');
    expect(t.watch.stateOf('T1')).toBe('online');
    expect(t.watch.silentSeconds('T1')).toBe(0);
  });

  it('can be asked about a moment other than now (the screens and the tests do)', () => {
    const t = make();
    t.watch.heardFrom('T1');
    expect(t.watch.stateOf('T1', t.now() + 60_000)).toBe('away');
    expect(t.watch.silentSeconds('T1', t.now() + 60_000)).toBe(60);
  });
});
