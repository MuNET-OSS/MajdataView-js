import { expect, it } from 'vitest';
import fixture from '../fixtures/replay/game-playback.json';
import { decodeReplay, gameJudgeTime, gameNoteTime, type ReplayData } from '../../src/core/replay';
import { compileReplay, replayTiming } from '../../src/core/replayChart';
import { restoredArrows } from '../../src/core/slideMotion.js';
import { holdBodyTime } from '../../src/core/holdMotion.js';
import { replayAppearance, scoreAt, scoreTimeline, soundEvents } from '../../src/core/timeline.js';
import { recording, type Contact } from './recording';

function play(notes: string, data: ReplayData, first = '1') {
  return compileReplay({ first, inote_1: '(120){4}' + notes }, 0, decodeReplay(data));
}

// Output of MajdataPlay.Tests.Game.Notes.PlayMode.PlaybackRecordingTests.
// Only the setting differs between the two SDK payloads.
it.each([true, false])('replays the three-note Unity fixture (input clock %s)', (enabled) => {
  const data = structuredClone(fixture) as ReplayData;
  data.playback_record.settings.input_timestamp_judge = enabled;
  const chart = play(',,1,2h[4:2],,,3b,,E', data, '0');
  expect(chart.replay.frames).toHaveLength(65);
  expect(chart.replay.events).toHaveLength(6);
  expect(chart.notes.map((n) => n.judgement.frameIndex)).toEqual([17, 40, 48]);
  expect(chart.notes.map((n) => n.judgement.grade)).toEqual([enabled ? 7 : 4, 7, 7]);
  expect(scoreAt(scoreTimeline(chart.notes), 3)).toMatchObject({ dxScore: enabled ? 9 : 7, combo: 3 });
});

it('uses independent audio/display and judgment offsets, without applying &first twice', () => {
  const input = recording([[1.04, 128, 1, 1.039]], {
    audio_offset_sec: 0.017828422, display_offset_sec: 0.004875, judge_offset_sec: 0.026,
  });
  const chart = play('1,', input, '1.0000001');
  const f = Math.fround;
  const arrival = f(f(f(1.0000001) + f(0.017828422)) - f(0.004875));
  expect(gameNoteTime(chart.notes[0])).toBe(arrival);
  expect(gameJudgeTime(chart.notes[0], chart.replay)).toBe(f(arrival + f(0.026)));
  expect(chart.notes[0].judgement.grade).toBe(7);
  expect(replayTiming(chart).points).toEqual([{ time: chart.notes[0].time, deltaMs: expect.closeTo(0.0465, 3), band: 'critical' }]);
});

it.each([true, false])('uses the same click clock and offsets as the head grade (input clock %s)', (enabled) => {
  const chart = play('1x/2b,', recording([[1.06, 128, 1, 1.01], [1.06, 1, 1, 1.05]], {
    judge_offset_sec: 0.02, touch_panel_offset_sec: 0.012, input_timestamp_judge: enabled,
  }));
  expect(replayTiming(chart)).toEqual({
    start: 0, end: 1, points: [
      { time: 1, deltaMs: expect.closeTo(enabled ? -10 : 40, 3), band: 'critical' },
      { time: 1, deltaMs: expect.closeTo(enabled ? 18 : 28, 3), band: 'perfect' },
    ],
  });
});

it.each(['classic', 'modern'] as const)('keeps just the Hold head delta when an early release changes the %s grade', (mode) => {
  const hold = (end: number) => play('1h[4:2],', recording([[1.06, 128, 1, 0.992], [end, 128, 0]], { judge_mode: mode }));
  const early = hold(1.2), full = hold(2);
  expect(early.notes[0].judgement.grade).not.toBe(full.notes[0].judgement.grade);
  const head = { time: 1, deltaMs: expect.closeTo(-8, 3) };
  expect(replayTiming(early)).toEqual({ start: 0, end: 2, points: [{ ...head, band: 'good' }] });
  expect(replayTiming(full)).toEqual({ start: 0, end: 2, points: [{ ...head, band: 'critical' }] });
});

it('keeps a real zero and a star head but skips Touch, TouchHold, tracks, mines, misses and a recovered Hold', () => {
  const chart = play('B1/Ch[4:1],1-5[4:1]/2m,3h[4:2]/4,', recording([
    [-0.5, 8, 1], [-0.5, 16, 1], [0, 128, 1], [0, 129, 1], [0.8, 130, 1],
  ]), '-0.5');
  expect(chart.notes.find(n => n.kind === 'hold')!.judgement).toMatchObject({ headGrade: 0, grade: 1 });
  expect(replayTiming(chart)).toEqual({ start: -0.5, end: 1.5, points: [{ time: 0, deltaMs: 0, band: 'critical' }] });
});

it('only runs the secondary gate on mapped clicks, with the panel delay subtracted for sensors', () => {
  const contacts: Contact[] = [[0.86, 0, 1, 0.86], [0.86, 1, 1, null], [0.86, 130, 1, 0.86]];
  const recorded = recording(contacts, { touch_panel_offset_sec: 0.03 });
  const grades = () => play('1/2/3,', recorded).notes.map((n) => n.judgement.grade);
  expect(grades()).toEqual([0, 13, 13]);
  recorded.playback_record.settings.input_timestamp_judge = false;
  expect(grades()).toEqual([13, 13, 13]);
});

it('preserves repeated clicks and never treats an already-held zone as a click', () => {
  const data = recording([[1, 128, 1], [1, 128, 1], [1, 128, 0], [1, 1, 2]]);
  const chart = play('1/1/2,', data);
  expect(chart.notes.map((n) => n.judgement.grade)).toEqual([7, 7, 0]);
  expect(chart.replay.presses[128]).toEqual([{ start: 1, end: 1 }]);
});

it('uses the final held state and the individual deltas even for updates at the same music time', () => {
  const data = recording([[1, 128, 1], [1.2, 128, 0], [1.25, 128, 1]]);
  const frames = data.playback_record.frames.slice();
  // Five released frames. Only the first four are inside the two-frame grace period.
  for (let i = 220; i < 225; i++) frames[i] = { time: 1.2, delta: 0.01 };
  data.playback_record.frames = frames;
  const grade = () => play('1h[4:2],', data).notes[0].judgement.grade;
  expect(grade()).toBe(6);
  frames[224].delta = 0.5;
  expect(grade()).toBe(1);
  frames[220].delta = frames[221].delta = frames[222].delta = frames[223].delta = 0;
  expect(grade()).toBe(7);
});

it('checks Classic hold releases separately from Modern body coverage', () => {
  const contacts: Contact[] = [[1, 128, 1], [1.82, 128, 0]];
  const classic = play('1h[4:2],', recording(contacts, { judge_mode: 'classic' }));
  const modern = play('1h[4:2],', recording(contacts));
  expect(classic.notes[0].judgement).toMatchObject({ grade: 13, time: Math.fround(1.82) });
  expect(modern.notes[0].judgement).toMatchObject({ grade: 7, time: 2 });
});

it('applies mirror before rotation and maps each random timing independently', () => {
  const data = recording([], { mirror: 'lr', rotation: 1 });
  const mirror = play('1/D1/E2/B8,2,1p4[4:1],', data);
  expect(mirror.notes.slice(0, 5).map((n) => n.lane)).toEqual([1, 2, 1, 2, 8]);
  expect(mirror.notes.find((n) => n.kind === 'slide')?.slidePath.code).toBe('1Q0K6');
  const areas = Array.from({ length: 33 }, (_, i) => i);
  [areas[0], areas[4]] = [areas[4], areas[0]];
  data.playback_record.settings.random_maps = [
    { point_index: 0, areas }, { point_index: 1, areas: Array.from({ length: 33 }, (_, i) => i) },
  ];
  const rotated = play('1-5[4:1],1,', data);
  expect(rotated.notes.map((n) => n.lane)).toEqual([5, 5, 1]);
  expect(rotated.notes.find((n) => n.kind === 'slide')?.slidePath.code).toBe('5K1');
  expect(() => play('1,', data)).toThrow('时点');
});

it('uses the recorded button-ring policy for Touch and only the affected sensor', () => {
  const contacts: Contact[] = [[1, 128, 1], [1, 132, 1]];
  const run = (button_ring_for_touch: boolean) => play('A1/B5,', recording(contacts, { button_ring_for_touch }));
  expect(run(false).notes.map((n) => n.judgement.grade)).toEqual([0, 0]);
  expect(run(true).notes.map((n) => n.judgement.grade)).toEqual([7, 0]);
});

it('samples a held slide on recorded frames and ends only after subtracting the actual wait deltas', () => {
  const contacts: Contact[] = [[1.5, 0, 1], [1.6, 8, 1], [1.9, 16, 1], [2.15, 12, 1], [2.35, 4, 1]];
  const data = recording(contacts);
  const frames = data.playback_record.frames.slice();
  data.playback_record.frames = frames;
  const result = () => play('1?-5[2:1],', data).notes[0].judgement;
  const ordinary = result();
  frames[337].delta = 0.2;
  expect(result()).toMatchObject({ grade: 7, frameIndex: 338, time: Math.fround(2.38) });
  expect(ordinary.frameIndex).toBeGreaterThan(338);
  data.playback_record.frames = frames.slice(0, 338);
  expect(result).toThrow('滑轨');
});

// Two 60 Hz Play Mode captures have the same input. Slow Touch admits the
// next group before A1/A3 return their slots, so B3 inherits B2's grade.
it('reuses Touch slots in the order determined by the recorded lead', () => {
  const contacts: Contact[] = [
    [1, 0, 1], [1, 2, 1], [1.05, 0, 0], [1.05, 2, 0],
    [2.15, 8, 1, 2.14500022], [2.15, 9, 1, 2.14900017],
  ];
  function grades(touch_sec: number) {
    const data = recording(contacts, { spawn_leads: [{ hs: 1, touch_sec }] }, 60);
    return play('{2}A1/A3,B1/B2/B3,', data, '0.997').notes.map((n) => n.judgement.grade);
  }
  expect(grades(1.12405908)).toEqual([7, 7, 7, 6, 6]);
  expect(grades(0.468566746)).toEqual([7, 7, 7, 6, 7]);
});

it('changes same-lane handoff only when admission or capacity changes the visit order', () => {
  const contacts: Contact[] = [
    [1, 0, 1], [1, 2, 1], [1.05, 0, 0], [1.05, 2, 0],
    [124 / 60, 1, 1, 2.053], [124 / 60, 1, 1, 2.058],
  ];
  function grades(ring_sec: number) {
    const data = recording(contacts, { spawn_leads: [{ hs: 1, ring_sec }] }, 60);
    return play('{2}1/3,{16}2,2,', data, '0.997').notes.map((n) => n.judgement.grade);
  }
  expect(grades(1.24887514)).toEqual([7, 7, 4, 10]);
  expect(grades(0.59394455)).toEqual([7, 7, 4, 0]);
  const limited = recording([[1, 128, 1], [1, 128, 1]], { pool_capacities: [1, 0, 0, 0] });
  expect(play('1/1,', limited).notes.map((n) => n.judgement.grade)).toEqual([7, 0]);
});

it('applies the fade-in lead to stars and paths, including the path-only clamp', () => {
  const data = recording([], { spawn_leads: [{ hs: -2, ring_sec: 0.12, slide_sec: 7 }] });
  const chart = play('<HS*-2>1-5[4:1],', data);
  expect(chart.notes.map(replayAppearance)).toEqual([-6, -5]);
  expect(play('<HS*0>1,', recording([])).notes.map(replayAppearance)).toEqual([-Infinity]);
});

it('uses the global offset and the actual slide-folding order for contested clicks', () => {
  const run = (unfold_slides: boolean) => compileReplay({
    first: '1', first_1: '2', inote_1: '(120){2}1x-5[4:1]/1b,',
  }, 0, decodeReplay(recording([[1.09, 128, 1]], { unfold_slides })));
  expect(run(false).notes.map((n) => n.time)).toEqual([1, 1, 1]);
  expect(run(true).notes.map((n) => n.judgement.grade)).toEqual([7, 0, 0]);
  expect(run(false).notes.map((n) => n.judgement.grade)).toEqual([0, 0, 2]); // 90 ms, LateGreat3rd
});

it('keeps separate source points distinct even at equal or reversed music times', () => {
  const input = recording([[1, 128, 1], [1.02, 8, 1], [1.02, 9, 1], [1.02, 10, 1], [1.09, 129, 1]]);
  const simultaneous = play('{128}1`B1/B2,B3/B4,', input);
  expect(simultaneous.notes.map((n) => n.judgement.grade)).toEqual([7, 7, 7, 7, 0]);
  const reversed = play('{256}1`2,2x,', input);
  expect(reversed.notes.find((n) => n.ex)?.judgement.grade).toBe(0);
  expect(reversed.notes.find((n) => n.lane === 2 && !n.ex)?.judgement.grade).toBeGreaterThan(0);
});

it('merges judge sounds only within a single update, even if clock values coincide', () => {
  const data = recording([[1, 128, 1], [1, 129, 1], [1.005, 130, 1], [1.01, 131, 1]], {}, 200);
  const frames = data.playback_record.frames.slice();
  frames[402] = { ...frames[402], time: frames[401].time };
  data.playback_record.frames = frames;
  const chart = play('1/2/3/4,', data);
  expect(chart.notes.map((n) => n.judgement.frameIndex)).toEqual([400, 400, 401, 402]);
  const events = soundEvents(chart);
  expect(events.filter((e) => e.name === 'judge').map((e) => e.time)).toEqual([1, Math.fround(1.005), Math.fround(1.005)]);
  expect(events.filter((e) => e.name === 'answer')).toEqual([{ name: 'answer', time: 1, length: 0 }]);
});

it('uses the actual first hold body check and next slide update for visual feedback', () => {
  const hold = play('1h[4:2],', recording([[1, 128, 1]], { judge_offset_sec: 0.006875 })).notes[0];
  expect(holdBodyTime(hold, undefined)).toBe(Math.fround(1.11));
  const data = recording([[1.45, 8, 1]], {}, 100);
  const frames = data.playback_record.frames.slice();
  frames.splice(246, 3);
  data.playback_record.frames = frames;
  const chart = play('1?-5[2:1],', data, '1.5');
  const note = chart.notes[0];
  expect(note.judgement.slideStartFrameIndex).toBe(245);
  const hidden = note.judgement.slideProgress![0];
  expect(hidden.frameIndex).toBe(245);
  expect(hidden.hidden).toBeGreaterThan(0);
  expect(restoredArrows(note, 1.48, 10, undefined, chart.replay.frames)).toBe(0);
  expect(restoredArrows(note, 1.50, 10, undefined, chart.replay.frames)).toBe(hidden.hidden);
});
