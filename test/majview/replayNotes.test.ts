import { describe, expect, it } from 'vitest';
import { indexReplay, replaySampling, type ReplayEvent, type ReplayInputs } from '../../src/core/replay';
import { createReplayClock } from '../../src/core/replayClock';
import { addReleaseFrames } from '../../src/core/replayNoteFrames';
import { judgeNotes } from '../../src/core/replayNotes';
import { compileChart } from '../../src/core/simai.js';

const tap = (lane = 1, time = 1) => ({ kind: 'tap', lane, time, end: time });
const touch = (area = 'C', lane = 8, time = 1) => ({ ...tap(lane, time), kind: 'touch', area });
const hold = (end = 2.3) => ({ ...tap(), kind: 'hold', end });
const touchHold = (area = 'C', lane = 8, end = 2.45) => ({ ...touch(area, lane), kind: 'touchHold', end });
const down = (inputId: number, time = 1): ReplayEvent => ({ inputId, time, state: 1 });
const up = (inputId: number, time: number): ReplayEvent => ({ inputId, time, state: 0 });
const play = (notes: Parameters<typeof judgeNotes>[0], ...events: ReplayEvent[]) => {
  const results = judgeNotes(notes, indexReplay(events));
  return notes.map((n) => results.get(n)!);
};
const sampled = (fps: number, notes: Parameters<typeof judgeNotes>[0], ...events: ReplayEvent[]) => {
  const results = judgeNotes(notes, indexReplay(events, fps));
  return notes.map((n) => results.get(n)!);
};

describe('Game head judgment on IORecorder timestamps', () => {
  it('counts an observed Hold release through the terminal frame even after a missed head', () => {
    const note = { kind: 'hold', time: 0.8706, end: 1.3184, lane: 3 };
    const frames = [883, 913, 931, 957, 971, 987, 1001, 1030, 1047, 1063, 1081, 1132, 1159, 1172, 1187, 1215, 1246, 1264];
    const input = indexReplay(frames.map((ms, i) => ({
      inputId: ms === 1030 || ms === 1063 ? 2 : 16,
      time: ms / 1000, state: ms === 1030 ? 1 : ms === 1063 ? 0 : i % 2 ? 0 : 1,
    })));
    expect(judgeNotes([note], input).get(note)!.grade).toBe(1);
    const clock = createReplayClock(frames.map(ms => ms / 1000), 60);
    expect(judgeNotes([note], { ...input, clock }).get(note)).toMatchObject({ headGrade: 0, grade: 0 });
  });

  it('preserves a sub-millisecond tap when the original frame time is available', () => {
    const note = tap(8, 1.1006);
    // Integer milliseconds would round both input times to 1001 ms. The earlier one
    // falls just outside the six-frame Fast Great window.
    const times = [1.00055, 1.001];
    expect(times.map(time => Math.round(Math.fround(time) * 1000))).toEqual([1001, 1001]);
    expect(times.map(time => play([note], down(7, time))[0].grade)).toEqual([13, 12]);
  });

  it('uses the observed idle frame for Hold grace even when all recorded edges are identical', () => {
    const note = hold(1.48);
    const io = indexReplay([down(0), up(0, 1.08), down(0, 1.164)]);
    const run = (idle: number) => {
      const clock = createReplayClock([1, 1.08, idle, 1.116, 1.132, 1.148, 1.164], 60);
      return judgeNotes([note], { ...io, clock }).get(note)!;
    };
    // The body opens at 1.1 s. A 0.1 ms difference can add one update
    // to the release timer and push coverage below the 67% threshold.
    expect(run(1.09995)).toMatchObject({ headGrade: 7, grade: 7 });
    expect(run(1.10005)).toMatchObject({ headGrade: 7, grade: 3 });
  });

  it('matches every inclusive tap band in both directions and times out past nine frames', () => {
    for (const direction of [-1, 1]) {
      for (const frames of [1, 2, 3, 4, 5, 6, 9]) {
        const time = direction * frames / 60;
        const grade = 7 - direction * Math.min(frames - 1, 6);
        expect(play([tap(1, 0)], down(128, time))).toEqual([{ time, grade, deltaMs: expect.closeTo(time * 1000, 3) }]);
      }
      expect(play([tap()], down(0, 1 + 0.151 * direction))).toEqual([{ time: 1.15, grade: 0 }]);
    }
  });

  it('uses the larger asymmetric touch window and merges the centre', () => {
    for (const [frames, grade] of [[-9, 7], [9, 7], [10.5, 6], [12, 5], [13, 4], [14, 3], [15, 2], [18, 1]]) {
      const time = frames / 60;
      expect(play([touch('C', 8, 0)], down(16, time))).toEqual([{ time, grade }]);
    }
    expect(play([touch()], down(16, 0.849), up(16, 0.85), down(16, 1.301))).toEqual([{ time: 1.3, grade: 0 }]);
  });

  it('rounds the two clock samples before comparing the Game millisecond thresholds', () => {
    // Reference outputs from NoteDrop.Judge and TouchDrop.Judge on the same physical edges.
    expect(play([tap()], down(128, 0.95))[0].grade).toBe(10);
    expect(play([tap()], down(128, 1.1))[0].grade).toBe(1);
    expect(play([touch()], down(16, 1.2))[0].grade).toBe(4);
    expect(play([tap(1, 5)], down(128, 5.15))[0].grade).toBe(0);
  });

  it('uses chart seconds for negative star heads, upgrades EX only on a hit and skips the path', () => {
    const { notes } = compileChart({ inote_1: '(120){4}1-3[8:1],2x,3x,', first: '-0.25' }, 0);
    const [star, path, ex, missed] = notes;
    const results = judgeNotes(notes, indexReplay([down(0, -0.3), down(129, 0.38)]));
    expect(results.size).toBe(3);
    expect(results.get(star)).toEqual({ time: -0.3, grade: 10, deltaMs: expect.closeTo(-50, 3) });
    expect(results.has(path)).toBe(false);
    expect(results.get(ex)).toEqual({ time: 0.38, grade: 7, deltaMs: expect.closeTo(130, 3) });
    expect(results.get(missed)).toEqual({ time: 0.9, grade: 0 });
  });

  it('consumes each edge once and tries the physical button before a shared A sensor', () => {
    const notes = [touch('A', 1), tap()];
    expect(play(notes, down(0)).map((j) => j.grade)).toEqual([0, 7]);
    expect(play(notes, down(0), down(128)).map((j) => j.grade)).toEqual([7, 7]);
    expect(play(notes, down(128), down(136), down(33)).map((j) => j.grade)).toEqual([0, 7]);
  });

  it('enqueues ordinary notes before same-lane slide heads at each timing point', () => {
    const { notes } = compileChart({ inote_1: '(120){4}1b-5[4:1]/1,2-6[4:1]/2h[4:1],', first: '1' }, 0);
    const [star, , ordinary, nextStar, , long] = notes;
    const results = judgeNotes(notes, indexReplay([down(128), down(129, 1.5)]));
    expect(results.get(ordinary)?.grade).toBe(7);
    expect(results.get(long)?.headGrade).toBe(7);
    expect(results.get(star)?.grade).toBe(0);
    expect(results.get(nextStar)?.grade).toBe(0);
    expect(notes[0]).toBe(star);
  });

  it('keeps the slide relation of an @ head while treating a forced star as an ordinary tap', () => {
    const { notes } = compileChart({ inote_1: '(120){4}1b@-5[4:1]/1$,', first: '1' }, 0);
    const [head, , ordinary] = notes;
    expect(head).toMatchObject({ kind: 'star', slideHead: true, brk: true });
    expect(ordinary).toMatchObject({ kind: 'tap', star: true });
    for (const fps of [undefined, 120]) {
      const results = judgeNotes(notes, indexReplay([down(128)], fps));
      expect(results.get(ordinary)?.grade).toBe(7);
      expect(results.get(head)?.grade).toBe(0);
    }
  });

  it.each(['b', 'm'])('spawns both copies of a folded head before the intervening %s head', (modifier) => {
    const { notes } = compileChart({ first: 1, inote_1: `(120){4}1-5[4:1]/1${modifier}-3[4:1]/1-5[4:1],E` }, 0);
    const heads = notes.filter((n) => n.kind === 'star');
    expect(heads.map((n) => n.slideOrder)).toEqual([0, 1, 0]);
    for (const fps of [undefined, 120]) {
      const results = judgeNotes(notes, indexReplay([down(0), down(128), up(0, 1.08), up(128, 1.08)], fps));
      // The two 1-5 heads consume the button and sensor. The Break times
      // out, or the mine is avoided, before the tracks report separately.
      expect(heads.map((n) => results.get(n)?.grade)).toEqual([7, modifier === 'm' ? 7 : 0, 7]);
      if (fps) expect(results.get(heads[1])?.time).toBe((modifier === 'm' ? 127 : 139) / fps);
    }
  });

  it('respects lane FIFO and release / re-press pairs within one millisecond', () => {
    const notes = [tap(1, 1.1), tap(), tap(1, 1.2)];
    const [second, first, third] = play(notes, down(0, 1.1), up(0, 1.1), down(0, 1.1));
    expect(first).toEqual({ time: 1.1, grade: 1, deltaMs: expect.closeTo(100, 3) });
    expect(second).toEqual({ time: 1.1, grade: 7, deltaMs: 0 });
    expect(third.grade).toBe(0);
    expect(play([tap(), tap(1, 1.2)], down(0, 1.2)).map((j) => j.grade)).toEqual([0, 7]);
  });

  it('does not count a held contact as a second press or substitute a function button', () => {
    const results = play([tap(8), tap(8, 2), touch('D', 8, 3), touch('E', 8, 4)],
      down(135), down(136, 2), down(24, 3), down(32, 4));
    expect(results.map((j) => j.grade)).toEqual([7, 0, 7, 7]);
  });

  it('advances a hold queue at the head even while the previous body is still active', () => {
    const notes = [hold(), tap(1, 1.25), touchHold('B', 1), touch('B', 1, 1.25)];
    const results = play(notes, down(128), down(8), down(0, 1.25), up(8, 1.25), down(8, 1.25));
    expect(results.map((j) => j.grade)).toEqual([7, 7, 7, 7]);
    expect(results[2].held).toEqual([{ start: 1, end: 2.45 }]);
  });
});

describe('Game touch groups', () => {
  it('requires a strict majority and shares the crossing grade through connected neighbours', () => {
    // A8, D1, E1 and B1 are connected across the 8/1 seam. A4 is isolated.
    const notes = [touch('A', 8), touch('D', 1), touch('E', 1), touch('B', 1), touch('A', 4)];
    const presses = [down(7), down(17, 1.1)];
    expect(play(notes, ...presses).map((j) => j.grade)).toEqual([7, 7, 0, 0, 0]);
    const judged = play(notes, ...presses, down(25, 1.2));
    expect(judged.map((j) => j.grade)).toEqual([7, 7, 4, 4, 0]);
    expect(judged[3].time).toBe(1.2);
  });

  it('groups only simultaneous heads and evaluates hold bodies separately', () => {
    const notes = [touch('B', 8), touch('B', 1), touchHold(), touch('B', 2, 1.001)];
    const judged = play(notes, down(15), down(8));
    expect(judged[2]).toMatchObject({ time: 2.45, grade: 1, headTime: 1, headGrade: 7 });
    expect(judged[3].grade).toBe(0);
  });

  it('shares a held majority and removes shorter members at their own tails', () => {
    const notes = [touchHold(), touchHold('B', 2), touchHold('B', 3, 2)];
    const [center, second, third] = play(notes, down(16), down(10));
    expect(center.grade).toBe(7);
    expect(third.grade).toBe(7);
    // B3 exits at 2s. C alone is no longer enough to sustain B2.
    expect(second).toEqual({ time: 2.45, grade: 6, headTime: 1, headGrade: 7, held: [{ start: 1, end: 2 }] });
  });

  it('does not connect adjacent A spokes directly or use a mine as a connecting touch', () => {
    const notes = [touch('A', 8), touch('A', 1), touch('E', 1), { ...touch('D', 1), mine: true }];
    expect(play(notes, down(7), down(25)).map((j) => j.grade)).toEqual([7, 7, 7, 7]);
    const separate = [touch('A', 8), touch('A', 1), touch('D', 8), { ...touch('D', 1), mine: true }];
    expect(play(separate, down(7), down(24)).map((j) => j.grade)).toEqual([7, 0, 7, 7]);
  });
});

describe('Modern hold body and tail', () => {
  it('scores occupancy between the ignored head and tail at every coverage threshold', () => {
    // The one-second checked region starts at 1.10 for Hold and 1.25 for TouchHold.
    for (const [fraction, grade] of [[1, 7], [0.67, 6], [0.669, 3], [0.33, 3], [0.329, 1], [0, 1]]) {
      expect(play([hold()], down(128), up(128, 1.1 + fraction))[0].grade).toBe(grade);
      expect(play([touchHold()], down(16), up(16, 1.25 + fraction))[0].grade).toBe(grade);
    }
  });

  it('retains head direction and uses the head alone for short holds', () => {
    expect(play([hold()], down(0, 0.99), up(0, 1.8))[0].grade).toBe(8);
    expect(play([hold()], down(0, 0.87))[0].grade).toBe(10);
    expect(play([hold(1.2)], down(0, 0.87), up(0, 0.9))[0].grade).toBe(13);
    expect(play([hold(1.05)])[0]).toMatchObject({ time: 1.15, grade: 0, headTime: 1.15, headGrade: 0 });
    expect(play([touchHold('A', 1, 1.3)], down(128))[0].grade).toBe(0);
  });

  it('combines sensor and button spans, forgives a two-frame gap and preserves larger gaps', () => {
    const [result] = play([hold()], down(128), down(0, 1.2), up(128, 1.3), up(0, 1.4),
      down(128, 1.4 + 2 / 60), up(128, 1.6), down(0, 1.7));
    expect(result).toEqual({
      time: 2.3, grade: 6, headTime: 1, headGrade: 7, deltaMs: 0,
      held: [{ start: 1, end: 1.6 }, { start: 1.7, end: 2.3 }],
    });
  });

  it('can recover a missed head as LateGood, but only from five percent coverage', () => {
    expect(play([hold()], down(128, 2.05))[0]).toMatchObject({ headGrade: 0, grade: 1 });
    expect(play([hold()], down(128, 2.051))[0].grade).toBe(0);
    expect(play([hold()], down(128, 0.5))[0]).toMatchObject({ headGrade: 0, grade: 1 });
    expect(play([hold()])[0]).toMatchObject({ grade: 0, held: [] });
  });

  it('keeps the original notes and open-ended input spans intact for repeated seeks', () => {
    const notes = [Object.freeze(hold()), Object.freeze(tap(1, 2.2))];
    const inputs = indexReplay([down(128), down(0, 2.2)]);
    const result = judgeNotes(notes, inputs);
    expect(result.get(notes[0])?.held).toEqual([{ start: 1, end: 2.3 }]);
    expect(result.get(notes[1])?.grade).toBe(7);
    expect(inputs.presses[128]).toEqual([{ start: 1, end: Infinity }]);
    expect(judgeNotes(notes, inputs)).toEqual(result);
  });
});

describe('Game mines', () => {
  it('limits lane mines to three frames and touch mines to the early window', () => {
    const lane = { ...tap(), mine: true };
    const center = { ...touch(), mine: true };
    expect(play([lane], down(128, 0.95))[0]).toEqual({ time: 0.95, grade: 14 });
    expect(play([lane], down(128, 1.05))[0]).toEqual({ time: 1.05, grade: 0 });
    expect(play([lane], down(128, 1.051))[0]).toEqual({ time: 1.05, grade: 7 });
    expect(play([center], down(16))[0]).toEqual({ time: 1, grade: 14 });
    expect(play([center], down(16, 1.001))[0]).toEqual({ time: 1, grade: 7 });
  });

  it('ends hold mines on the first active contact, even if another note consumed the press', () => {
    const lane = { ...hold(), mine: true };
    const center = { ...touchHold(), mine: true };
    expect(play([lane], down(0, 0.98))[0]).toMatchObject({ time: 0.98, grade: 14 });
    expect(play([lane, tap(1, 1.5)], down(128, 1.5)).map((j) => j.grade)).toEqual([0, 7]);
    expect(play([lane], down(0, 0.7))[0]).toMatchObject({ time: 1.05, grade: 0 });
    expect(play([center], down(16, 2.4))[0]).toMatchObject({ time: 2.4, grade: 0, held: [{ start: 1, end: 2.4 }] });
    expect(play([lane])[0]).toMatchObject({ time: 2.3, grade: 7, held: [{ start: 1.05, end: 2.3 }] });
  });
});

// Reference cases from the Game OnPreUpdate / End methods driven with a
// fixed-rate clock and IORecorder press times. Returned times stay in seconds.
describe('sampled Game updates', () => {
  it('adds the Single chart offset before rounding tap, hold and touch targets', () => {
    const { notes } = compileChart({ first: '1.502', inote_1: '(120){4},1/2h[16:1]/B1,,,,E' }, 0);
    const [tap, long, touch] = sampled(120, notes,
      down(129, 1.952), down(128, 2.052), up(128, 2.102), up(129, 2.152), down(8, 2.202), up(8, 2.242));
    // Game's target is 2.00199986f. Rounding 2.002 directly would score
    // 5, 10 and 5, despite the same input timestamps and sampling frames.
    expect(notes.map((n) => n.time)).toEqual([2.002, 2.002, 2.002]);
    expect(tap).toMatchObject({ time: 247 / 120, grade: 4 });
    expect(long).toMatchObject({ headTime: 235 / 120, headGrade: 9, time: 256 / 120, grade: 9 });
    expect(touch).toMatchObject({ time: 265 / 120, grade: 4 });
  });

  it('uses the same offset when admitting fast notes to their pools', () => {
    const { notes } = compileChart({ first: '1.2', inote_1: '(150){16},<HS*8>1/B1,E' }, 0);
    const results = sampled(5, notes, down(128, 1.2), down(8, 1.2), up(128, 1.21), up(8, 1.21));
    // Both notes enter the pool at 1.2 s, after the frame consumes clicks.
    expect(results.map((r) => [r.time, r.grade])).toEqual([[1.6, 0], [1.8, 0]]);
  });

  it('uses physical click time for the grade and the update time for the result', () => {
    expect(sampled(60, [tap(1, 0)], down(128, -0.017))[0]).toMatchObject({ grade: 8, time: -1 / 60 });
    expect(sampled(59.94, [tap()], down(128))[0]).toMatchObject({ grade: 7, time: 60 / 59.94 });
    // TooLateCheck runs before the press is read. The same click fits at 1 kHz.
    const late = (fps: number) => sampled(fps, [tap(1, 1.007)], down(128, 1.155))[0];
    expect(late(120)).toMatchObject({ time: 139 / 120, grade: 0 });
    expect(late(1000)).toMatchObject({ time: 1.155, grade: 1 });
  });

  it('tries all button presses before the A sensor within a frame', () => {
    const notes = [tap(), touch('A', 1)];
    const events = [down(0, 1.001), down(128, 1.008)];
    expect(sampled(120, notes, ...events).map((r) => r.grade)).toEqual([7, 7]);
    expect(play(notes, ...events).map((r) => r.grade)).toEqual([7, 0]);
    // A click outside the mapped window is consumed, allowing the second contact.
    const [result] = sampled(120, [tap(1, 1.004)], down(128, 0.851), up(128, 0.851), down(128, 0.856));
    expect(result).toMatchObject({ time: 103 / 120, grade: 13 });
  });

  it('settles simultaneous hits in the order of recycled note pool slots', () => {
    const notes = [tap(1, 0), tap(2, 0), tap(3, 2), tap(4, 2)];
    const results = sampled(120, notes, down(128, 0), down(129, 0), down(130, 2), down(131, 2));
    expect(results.map((r) => r.order)).toEqual([0, 1, 3, 2]);
  });

  it('admits the next pair one frame before the previous pair frees its slots', () => {
    // At 144 Hz NoteLoader's float lead spawns both lane-3 taps on frame
    // 10475. Rounding only the final lead delays them until frame 10476,
    // reversing their visit order and leaving the A3 press unused.
    const notes = [tap(1, 72.75), tap(2, 72.75), tap(3, 73.487), tap(3, 73.487)];
    const results = sampled(144, notes, down(128, 72.75), down(129, 72.75), down(130, 73.487), down(2, 73.487));
    expect(results.map((r) => r.grade)).toEqual([7, 7, 7, 7]);
    expect(results[3].time).toBe(10583 / 144);
  });

  it('allows a mine avoidance to advance the queue before a pending hold head', () => {
    const notes = [touchHold('A', 1, 2), touch('A', 1, 1.05), { ...touch('A', 1, 1.1), mine: true }];
    const [long, short, mine] = sampled(120, notes, down(0, 1.2), up(0, 1.22));
    expect(mine).toMatchObject({ grade: 7, order: 0 });
    expect(short).toMatchObject({ grade: 6, order: 1, time: 1.2 });
    expect(long).toMatchObject({ grade: 0, headGrade: 0, time: 2 });
  });

  it('uses the next update for earlier group members, where a timeout can win', () => {
    const notes = [touch('B', 1), touch('B', 2), touch('B', 3)];
    const group = (time: number) => sampled(120, notes, down(9, 1.225), down(10, time));
    expect(group(1.283)[0]).toMatchObject({ time: 155 / 120, grade: 1 });
    expect(group(1.296).map((j) => j.grade)).toEqual([0, 3, 1]);
  });

  it('rechecks body group membership as earlier slots end', () => {
    const notes = [touchHold(), touchHold('B', 2), touchHold('B', 3, 2)];
    const [center, second, third] = sampled(120, notes, down(16), down(10));
    expect([center.grade, second.grade, third.grade]).toEqual([7, 6, 7]);
    expect(second).toMatchObject({ headTime: 121 / 120, held: [{ start: 121 / 120, end: 2.05 }] });
  });

  it('samples every scored body frame and gives releases the Game feedback grace period', () => {
    const press = [down(128), up(128, 1.77)];
    expect(play([hold()], ...press)[0].grade).toBe(6);
    for (const [fps, last] of [[60, 110], [120, 218], [240, 434], [1000, 1804]]) {
      expect(sampled(fps, [hold()], ...press)[0]).toMatchObject({
        headTime: 1, headGrade: 7, grade: 3, time: 2.3, held: [{ start: (fps + 1) / fps, end: last / fps }],
      });
    }
    const [result] = sampled(120, [hold()], down(128), up(128, 1.4), down(0, 1.44), up(0, 1.7), down(0, 1.77));
    expect(result.held).toEqual([{ start: 121 / 120, end: 209 / 120 }, { start: 213 / 120, end: 2.3 }]);
  });

  it('jumps across long empty ranges and rejects unsafe frame indices', () => {
    const [first, second] = sampled(1000, [hold(3600), tap(2, 1e6)], down(129, 1e6));
    expect(first).toMatchObject({ grade: 0, time: 3600 });
    expect(second).toMatchObject({ grade: 7, time: 1e6 });
    expect(() => sampled(1000, [hold(Infinity)])).toThrow();
    expect(() => sampled(1000, [tap(1, Number.MAX_SAFE_INTEGER)])).toThrow();
  });

  it('preserves single-precision release time when skipping unchanged frames', () => {
    for (const fps of [59.94, 60, 120, 240, 1000]) {
      const step = Math.fround(1 / fps);
      let direct = 0;
      for (const count of [1, 3, 27, 91, 512, 10000]) {
        const skipped = addReleaseFrames(direct, step, count);
        for (let i = 0; i < count; i++) direct = Math.fround(direct + step);
        expect(skipped).toBe(direct);
      }
    }
  });
});

describe('Game InputTimestampJudge', () => {
  it('defaults older frame traces without a timing option to the recorded press', () => {
    const note = tap(1, 1.014);
    const { events, byInput, presses, clock, frameRate } = indexReplay([down(128, 1.025)], 60);
    const legacy: ReplayInputs = { events, byInput, presses, clock, frameRate };
    expect(judgeNotes([note], legacy).get(note)?.grade).toBe(7);
    expect(replaySampling(legacy).inputTimestampJudge).toBe(true);

    const disabled = { ...legacy, inputTimestampJudge: false };
    expect(judgeNotes([note], disabled).get(note)?.grade).toBe(6);
    expect(replaySampling(disabled).inputTimestampJudge).toBe(false);
  });

  it.each([0, 128])('can judge a press on channel %i on the processing frame while keeping the event time', (id) => {
    const notes = [tap(1, 1.012), { ...tap(1, 2.012), kind: 'hold', end: 2.212 }];
    const source = [down(id, 1.059), up(id, 1.15), down(id, 2.059)];
    const atPress = indexReplay(source, 60);
    const atFrame = indexReplay(source, 60, false);
    const on = judgeNotes(notes, atPress);
    const off = judgeNotes(notes, atFrame);
    expect(notes.map(n => on.get(n)!.grade)).toEqual([5, 5]);
    expect(notes.map(n => off.get(n)!.grade)).toEqual([4, 4]);
    expect(off.get(notes[1])!.headGrade).toBe(4);
    expect(off.get(notes[0])!.time).toBe(on.get(notes[0])!.time);
    expect(atFrame.events).toEqual(source);
    expect(atFrame.presses).toEqual(atPress.presses);
    expect(atFrame.events[0].time).toBe(1.059);
  });

  it('can check a delayed mapped click on a synchronized observation trace', () => {
    const n = tap(6, 2.70439553);
    const event = { ...down(5, 2.766), pressTime: 2.747 };
    const clock = createReplayClock([2.747, event.time], 60);
    const run = (enabled: boolean) => judgeNotes([n], { ...indexReplay([event], undefined, enabled), clock }).get(n);
    expect(run(true)).toMatchObject({ time: 2.766, grade: 5 });
    expect(run(false)).toMatchObject({ time: 2.766, grade: 4 });
  });

  it('uses the frame gate in both modes and the second, physical-press gate only when enabled', () => {
    const a = tap(), b = tap(2, 2);
    // Received at 0.8667 and 2.1667. First click was early, second arrived too late.
    const play = (flag: boolean) => judgeNotes([a, b], indexReplay([down(0, 0.845), down(1, 2.149)], 30, flag));
    expect(play(true).get(a)?.grade).toBe(0);
    expect(play(false).get(a)?.grade).toBe(13);
    for (const flag of [false, true]) expect(play(flag).get(b)?.grade).toBe(0);
  });

  it('does not shift held intervals or invent latency when the recorded times anchor every frame', () => {
    const n = hold();
    const events = [down(0, 1.043), up(0, 1.59), down(0, 1.72), up(0, 2.28)];
    const clock = createReplayClock(events.map(e => e.time), 60);
    const play = (flag: boolean) => judgeNotes([n], { ...indexReplay(events, undefined, flag), clock }).get(n);
    expect(play(false)).toEqual(play(true));
  });
});

it('uses processing time for touch heads when timestamp judgement is disabled', () => {
  const n = touch();
  const event = down(16, 0.845);
  expect(judgeNotes([n], indexReplay([event], 30)).get(n)?.grade).toBe(0);
  expect(judgeNotes([n], indexReplay([event], 30, false)).get(n)?.grade).toBe(7);
});
