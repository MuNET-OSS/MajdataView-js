import { describe, expect, it } from 'vitest';
import { readPlayback, type ReplayData } from '../../src/core/playbackRecord';

const data: ReplayData = {
  playback_record: {
    version: 1,
    settings: {
      audio_offset_sec: 0.017828422, display_offset_sec: -0.01,
      judge_offset_sec: 0.0041, touch_panel_offset_sec: 0.01, input_timestamp_judge: false,
      judge_mode: 'classic', mirror: 'ud', rotation: 2, slide_skipping: false,
      subdivide_slide_judge_grade: true, button_ring_for_touch: true,
    },
    frames: [{ time: -0.001, delta: 0.017 }, { time: 0, delta: 0 }, { time: 0, delta: 0.001 }],
    records: [
      { frame_index: 0, input_id: 0, state: 2 },
      { frame_index: 0, input_id: 128, state: 1, press_time: -0.008 },
      { frame_index: 1, input_id: 128, state: 1 },
      { frame_index: 2, input_id: 0, state: 0, press_time: null },
    ],
  },
};
const r = data.playback_record;
const areas = Array.from({ length: 33 }, (_, i) => i);
const map = { point_index: 0, areas };
const record = (changes: object) => ({ playback_record: { ...r, ...changes } } as ReplayData);
const settings = (changes: object) => record({ settings: { ...r.settings, ...changes } });
const event = (changes: object) => record({ records: [{ ...r.records[1], ...changes }] });

describe('snake_case playback record', () => {
  it('round-trips C# Single numbers and keeps changes in publication order', () => {
    const decoded = readPlayback(data);
    expect(decoded.settings.audio_offset_sec).toBe(0.017828421667218208);
    expect(decoded.settings.display_offset_sec).toBe(Math.fround(-0.01));
    expect(decoded.frames.map((f) => f.time)).toEqual([Math.fround(-0.001), 0, 0]);
    expect(decoded.frames.map((f) => f.delta)).toEqual([Math.fround(0.017), 0, Math.fround(0.001)]);
    expect(decoded.records.map((e) => e.state)).toEqual([2, 1, 1, 0]);
    expect(decoded.records[1].press_time).toBe(Math.fround(-0.008));
    expect(decoded.records[2].press_time).toBeUndefined();
    expect(r.records[1].press_time).toBe(-0.008);
    expect(readPlayback(record({ records: [] })).records).toEqual([]);
    expect(readPlayback(settings({ random_maps: [map], continuous_slide_path: true })).settings.random_maps).toEqual([map]);
  });

  it('checks the recorded capacities and sparse leads at Single precision', () => {
    const leads = [{ hs: 1, touch_sec: 0 }, { hs: -2, ring_sec: 0.32, slide_sec: -0.05 }];
    const options = { unfold_slides: true, pool_capacities: [0, 48, 64, 4096], spawn_leads: leads };
    const decoded = readPlayback(settings(options)).settings;
    expect(decoded.unfold_slides).toBe(true);
    expect(decoded.pool_capacities).toEqual(options.pool_capacities);
    expect(decoded.spawn_leads).toEqual([leads[0], { hs: -2, ring_sec: Math.fround(0.32), slide_sec: Math.fround(-0.05) }]);
    expect(readPlayback(settings({ spawn_leads: null, pool_capacities: null })).settings.spawn_leads).toBeUndefined();
    for (const pool_capacities of [[], [0, 0, 0], [0, 0, -1, 2], [0, 1.5, 2, 3], [1, 1, 1, 4097], Array(4)]) {
      expect(() => readPlayback(settings({ pool_capacities }))).toThrow();
    }
    for (const spawn_leads of [
      [], Array(16385), [null], [leads[0], { hs: 1.00000001, ring_sec: 0 }], [{ hs: 0, touch_sec: 1 }],
      [{ hs: 1e50, ring_sec: 1 }], [{ hs: 1 }], [{ hs: 1, touch_sec: 0, slide_sec: 1 }],
      [{ hs: 1, touch_sec: -1 }], [{ hs: 1, ring_sec: NaN }], [{ hs: 1, ring_sec: 1, slide_sec: -86401 }],
      [{ hs: 1, ring_sec: '1' }], [{ hs: 1, ring_sec: 1, slideSec: 1 }],
    ]) expect(() => readPlayback(settings({ spawn_leads }))).toThrow();
    expect(() => readPlayback(settings({ unfold_slides: 1 }))).toThrow();
  });

  it('rejects obsolete formats, unsupported versions, missing members and unknown nested fields', () => {
    for (const invalid of [null, false, {}, [], new Uint8Array(6), { records: r.records }, { playback_record: null },
      record({ version: 2 }), record({ version: '1' }), record({ dxScore: 1 }), record({ records: null }),
      record({ settings: null }), settings({ judge_mode: undefined }), settings({ input_timestamp_judge: 1 }),
      settings({ mirror: 'lrMirror' }), settings({ rotation: -1 }), settings({ rotation: 8 }), settings({ rotation: 0.5 }),
      settings({ judge_offset_sec: NaN }), settings({ display_offset_sec: Infinity }), settings({ audio_offset_sec: '0' }),
      settings({ continuous_slide_path: null }), settings({ tap_speed: 7.5 }), event({ pressTime: 1 }),
      record({ frames: [{ time: 1, delta: 0, extra: 1 }] }),
    ]) expect(() => readPlayback(invalid as ReplayData)).toThrow();
  });

  it('bounds the timeline and distinguishes the held state from a mapped click', () => {
    for (const invalid of [
      record({ frames: [] }), record({ frames: Array(262145) }), record({ records: Array(131073) }),
      record({ frames: [null] }), record({ frames: [r.frames[1], r.frames[0]] }),
      record({ frames: [{ time: -90000, delta: 0 }] }), record({ frames: [{ time: 0, delta: -1 }] }),
      record({ records: [null] }), record({ records: [r.records[2], r.records[0]] }),
      event({ frame_index: -1 }), event({ frame_index: 0.5 }), event({ frame_index: 3 }),
      event({ input_id: 136 }), event({ input_id: 33 }), event({ input_id: -1 }), event({ state: true }),
      event({ input_id: 127 }), event({ state: 0 }), event({ state: 2 }), event({ state: 3 }), event({ press_time: '0' }),
    ]) expect(() => readPlayback(invalid)).toThrow();
  });

  it('validates the four independent sensor permutations and the order of map changes', () => {
    for (const random_maps of [
      [], [null], [map, map], [{ ...map, point_index: 1 }], [map, { ...map, point_index: 1.5 }],
      [{ ...map, areas: areas.slice(1) }], [{ ...map, areas: areas.with(16, 1) }],
      [{ ...map, areas: areas.with(0, 1) }], [{ ...map, areas: areas.with(8, 7).with(7, 8) }],
    ]) expect(() => readPlayback(settings({ random_maps }))).toThrow();
  });
});
