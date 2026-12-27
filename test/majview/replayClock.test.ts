import { describe, expect, it } from 'vitest';
import { createReplayClock, detectReplayClock } from '../../src/core/replayClock';
import type { ReplayEvent } from '../../src/core/replay';

describe('observed Game frames', () => {
  it('retains irregular signed anchors, interpolates idle frames and extends both tails', () => {
    const times = [-0.031, -0.0114, -0.0114, 0.0227, 0.041];
    const clock = createReplayClock(times, 60);
    expect(clock).toMatchObject({ fps: 60, anchored: true });
    expect([-2, -1, 1, 2].map(clock.timeAt)).toEqual([...new Set(times)]);
    expect(clock.timeAt(0)).toBeCloseTo(0.00565, 12);
    expect(clock.timeAt(-8)).toBeCloseTo(-0.131, 12);
    expect(clock.timeAt(8)).toBeCloseTo(0.141, 12);
    expect(clock.frameAtOrAfter(0)).toBe(0);
    for (let i = -250; i <= 250; i++) {
      const at = clock.timeAt(i);
      expect(clock.frameAtOrAfter(at)).toBe(i);
      expect(clock.frameAtOrAfter(at - 1e-9)).toBe(i);
      expect(clock.frameAtOrAfter(at + 1e-9)).toBe(i + 1);
    }
  });

  it('handles large gaps without constructing dense arrays or dropping very close anchors', () => {
    const times = [-2147483.648, 0.00025, 0.00026, 2147483.647];
    const clock = createReplayClock(times, 1000);
    for (const time of times) expect(clock.timeAt(clock.frameAtOrAfter(time))).toBe(time);
    const first = clock.frameAtOrAfter(times[1]);
    expect(clock.frameAtOrAfter(times[2])).toBe(first + 1);
    expect(clock.timeAt(first - 1)).toBeLessThan(times[1]);
    expect(clock.timeAt(first + 2)).toBeGreaterThan(times[2]);
  });

  it('rounds half-frame gaps consistently under translation on either side of zero', () => {
    for (const start of [-120.035, -1, -0.005, 0, 1, 47.311, 1799.332]) {
      for (const [gap, count] of [[0.024999, 1], [0.025, 2], [0.025001, 2], [0.075, 5]]) {
        const end = start + gap;
        const clock = createReplayClock([start, end], 60);
        const first = clock.frameAtOrAfter(start);
        expect(clock.frameAtOrAfter(end) - first).toBe(count);
        expect(clock.timeAt(first + count)).toBe(end);
      }
    }
  });

  it('keeps a fixed-rate grid for explicit rates without anchors', () => {
    for (const fps of [59.94, 60, 120, 144, 240, 1000]) {
      const clock = createReplayClock([], fps);
      expect(clock.anchored).toBe(false);
      for (const index of [-123, -1, 0, 1, 31, 1103, 29191]) {
        const time = index / fps;
        expect(clock.timeAt(index)).toBe(time);
        expect(clock.frameAtOrAfter(time)).toBe(index);
        expect(clock.frameAtOrAfter(time + 1e-7)).toBe(index + 1);
        expect(clock.frameAtOrAfter(time - 1e-7)).toBe(index);
      }
    }
  });

  it('rejects invalid explicit rates and non-monotone samples', () => {
    for (const fps of [NaN, Infinity, 0, -1, 1001]) expect(() => createReplayClock([], fps)).toThrow('帧率');
    for (const times of [[0, -0.01], [0, NaN], [Infinity]]) expect(() => createReplayClock(times, 60)).toThrow('时间');
  });
});

describe('IORecorder frame detection', () => {
  // A nominal display cadence with a phase offset, millisecond jitter, and
  // idle frames missing from the recording.
  const samples = (fps: number) => Array.from({ length: 1900 }, (_, i) =>
    Math.round((i - 57) * 1000 / fps + 3 + Math.sin(i * 3.1)) / 1000,
  ).filter((_, i) => i % 3 !== 0);

  it.each([60, 120, 144, 60000 / 1001])('detects the %f Hz cadence without requantizing input', (fps) => {
    const times = samples(fps);
    const clock = detectReplayClock(times)!;
    expect(clock.fps).toBeCloseTo(fps, 8);
    expect(times.map((t) => clock.timeAt(clock.frameAtOrAfter(t)))).toEqual(times);
  });

  it('accepts repeated contacts in Game scan order and rejects mixed independent timestamps', () => {
    const events = samples(60).flatMap((time, i): ReplayEvent[] => [
      { time, inputId: 130, state: i % 2 ? 0 : 1 },
      { time, inputId: 2, state: 0 },
      { time, inputId: 2, state: 1 },
    ]);
    expect(detectReplayClock(events)?.fps).toBe(60);
    const mixed = [...events];
    mixed.splice(3, 0, { time: events[2].time + 0.002, inputId: 5, state: 1 });
    expect(detectReplayClock(mixed)).toBeUndefined();
    [events[0], events[1]] = [events[1], events[0]];
    expect(detectReplayClock(events)).toBeUndefined();
  });

  it('leaves sparse, disordered and uncorrelated event recordings alone', () => {
    expect(detectReplayClock([1, 2, 3])).toBeUndefined();
    expect(detectReplayClock(samples(60).reverse())).toBeUndefined();
    expect(detectReplayClock([...samples(60), NaN])).toBeUndefined();
    expect(detectReplayClock(samples(60).map((t) => t * 20))).toBeUndefined();
    expect(detectReplayClock(samples(60).map((t) => t * 1.033))).toBeUndefined();
  });
});
