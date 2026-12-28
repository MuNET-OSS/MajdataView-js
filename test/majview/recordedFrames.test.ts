import { expect, it } from 'vitest';
import fixture from '../fixtures/replay/game-playback.json';
import { decodeReplay, gameJudgeTime, gameNoteTime, type ReplayData } from '../../src/core/replay';
import { compileReplay } from '../../src/core/replayChart';
import { scoreAt, scoreTimeline } from '../../src/core/timeline.js';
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
