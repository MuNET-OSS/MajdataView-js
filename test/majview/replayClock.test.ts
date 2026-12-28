import { describe, expect, it } from 'vitest';
import { createReplayClock, recordedClock } from '../../src/core/replayClock';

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

describe('IORecorder frame clock', () => {
  it('keeps a long gap as one frame and gives identical times separate indices', () => {
    const frames = [-1, -0.75, -0.75, 10.25].map((time, index) => ({ time, delta: index / 60 }));
    const clock = recordedClock(frames);
    expect(clock.frameAtOrAfter(-1)).toBe(0);
    expect(clock.frameAtOrAfter(-0.75)).toBe(1);
    expect(clock.frameAtOrAfter(-0.74999)).toBe(3);
    expect(clock.frameAtOrAfter(0)).toBe(3);
    expect(clock.frameAtOrAfter(11)).toBe(4);
    expect([0, 1, 2, 3].map(clock.timeAt)).toEqual([-1, -0.75, -0.75, 10.25]);
    expect(clock.nextAnchor(1)).toBe(2);
    expect(clock.timeAt(4)).toBe(Infinity);
  });

  it.each([60, 120, 144, 60000 / 1001])('does not resample irregular updates near %f Hz', (fps) => {
    const frames = Array.from({ length: 1900 }, (_, i) => ({
      time: Math.fround((i - 57) / fps + Math.sin(i * 3.1) * 0.001), delta: Math.fround(1 / fps),
    })).filter((_, i) => i % 3 !== 0);
    const clock = recordedClock(frames);
    expect(frames.map(({ time }) => clock.timeAt(clock.frameAtOrAfter(time)))).toEqual(frames.map((f) => f.time));
  });
});
