import { describe, expect, it } from 'vitest';
import { indexReplay, type ReplayEvent } from '../../src/core/replay';
import { applyReplayTiming, estimateReplayTiming, gradeNames } from '../../src/core/replayCalibration';
import { withReplay } from '../../src/core/replayChart';
import { createReplayClock } from '../../src/core/replayClock';
import { judgeNotes } from '../../src/core/replayNotes';
import { compileChart } from '../../src/core/simai.js';

const histogram = (counts: number[]) => Object.fromEntries(gradeNames.map((name, i) => [name, counts[i]]));

// Synthetic 60 Hz mouse frames. Every twelfth update hits A1, the other
// pairs supply idle-lane contacts. Only the first hit straddles a boundary.
function sample(offsetMs: number) {
  const events: ReplayEvent[] = [];
  const notes = [];
  for (let i = 0; i < 1152; i++) {
    const time = Math.round(i * 1000 / 60 + Math.sin(i * 2.78) + 2) / 1000;
    events.push({ time, inputId: i % 12 < 2 ? 0 : 16, state: i % 2 ? 0 : 1 });
    if (i % 12) continue;
    const target = i ? time - (i / 12 * 13 % 199 - 99) / 1000 : time - offsetMs / 1000 - 0.0165;
    notes.push({ kind: 'tap', lane: 1, time: target, end: target });
  }
  const chart = { ...compileChart({ inote_1: '(120){4}1,' }, 0), notes };
  return { chart, events };
}

describe('reconstructing incomplete v1 timing', () => {
  // Extracted Game TapDrop / NoteManager results for the generated chart.
  // The first contact occurred at 2.38 ms and was recorded as 2 ms.
  it.each([
    [7, [0, 0, 4, 8, 7, 8, 9, 15, 8, 8, 8, 9, 8, 4, 0]],
    [-11, [0, 4, 8, 8, 8, 8, 8, 15, 8, 9, 9, 9, 2, 0, 0]],
    [0, [0, 0, 7, 8, 8, 7, 9, 16, 7, 7, 9, 9, 9, 0, 0]],
  ] as const)('infers a %d ms offset and reproduces the input bytes without reading a score', (offsetMs, counts) => {
    const { chart, events } = sample(offsetMs);
    const input = indexReplay(events);
    const original = structuredClone(events);
    const reference = histogram([...counts]);
    const calibrated = withReplay(chart, input, reference);
    expect(calibrated.timing).toMatchObject({ offsetMs, tapSpeed: 7.5 });
    expect(calibrated.timing!.frames).toHaveLength(1);
    expect(calibrated.notes[0].judgement.grade).toBe(6);
    const replay = applyReplayTiming(chart.notes, input, calibrated.timing!);
    const results = judgeNotes(replay.notes, replay.inputs);
    expect(replay.notes.map(n => results.get(n)!.grade)).toEqual(calibrated.notes.map(n => n.judgement.grade));
    expect(gradeNames.map((_, i) => calibrated.notes.filter(n => n.judgement.grade === i).length)).toEqual(counts);
    expect(replay.inputs.events.map(e => ({ ...e, time: Math.round(Math.fround(e.time) * 1000) / 1000 }))).toEqual(original);
    expect(calibrated.replay.events).toEqual(original);
    expect(withReplay(calibrated, input).notes).toEqual(withReplay(chart, input).notes);
    expect(withReplay(calibrated, input, reference).notes).toEqual(calibrated.notes);
  });

  it('keeps original IO if evidence is absent, invalid, incompatible or already satisfied', () => {
    const { chart, events } = sample(7);
    const input = indexReplay(events);
    const run = (counts: number[]) => estimateReplayTiming(chart.notes, input, histogram(counts));
    const raw = withReplay(chart, input);
    const counts = gradeNames.map((_, i) => raw.notes.filter(n => n.judgement.grade === i).length);
    expect(raw.timing).toBeUndefined();
    expect(run(counts)).toBeUndefined();
    expect(run(counts.slice(1))).toBeUndefined();
    expect(run([NaN, ...counts.slice(1)])).toBeUndefined();
    expect(run([1, ...counts.slice(1)])).toBeUndefined();
    expect(run(gradeNames.map((_, i) => i === 7 ? chart.notes.length : 0))).toBeUndefined();
    expect(withReplay(chart, indexReplay(events, 60), histogram(counts)).timing).toBeUndefined();
    const fine = indexReplay(events.map(e => ({ ...e, time: e.time + 0.00012 })));
    expect(estimateReplayTiming(chart.notes, fine, histogram(counts))).toBeUndefined();
  });

  it('combines a fractional chart offset with the inferred clock using Single addition', () => {
    const first = 0.123456789, offsetMs = -13;
    const chart = compileChart({ first, inote_1: '(201){8}1-5[2:1],2,' }, 0);
    const { notes } = applyReplayTiming(chart.notes, indexReplay([]), { offsetMs, tapSpeed: 8, frames: [] }, first);
    const gameOffset = Math.fround(Math.fround(first) + Math.fround(offsetMs / 1000));
    expect(notes[0].gameTime).toBe(gameOffset);
    expect(notes.find(n => n.kind === 'slide')!.gameTravel).toBe(Math.fround(60 / 201 + gameOffset));
    expect(chart.notes[0].time).toBe(first);
  });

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
});
