import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeReplay, firstSample, frameAtOrAfter, indexReplay, loadReplay, sensorId, type ReplayData } from '../../src/core/replay';

import { recording } from './recording';

const data = recording([[1, 128, 1, 0.977], [1.05, 128, 0]]);
const press = { frame_index: 200, input_id: 128, state: 1, press_time: 0.977 };
const decoded = decodeReplay(data);

describe('recorded Game updates', () => {
  it('locates strict and inclusive sample boundaries on the Game clock', () => {
    const target = Math.fround(30.1);
    expect(firstSample(30.1, 120, (t) => t >= target)).toBe(30.1);
    expect(firstSample(30.1, 120, (t) => t > target)).toBe(3613 / 120);
    expect(firstSample(60, 120, (t) => t >= 59)).toBe(59);
    expect(firstSample(60, 120, (t) => t >= 61)).toBe(61);
    expect(() => firstSample(Infinity, 120, () => false)).toThrow('时间');
    expect(() => firstSample(1, 120, () => false)).toThrow('时间');
  });

  it('samples exact frame boundaries without shifting the recorded click times', () => {
    for (const rate of [59.94, 60, 120, 144, 240, 1000]) {
      for (const frame of [-123, -1, 0, 1, 31, 1103, 29191]) {
        const at = frame / rate;
        expect(frameAtOrAfter(at, rate)).toBe(frame);
        expect(frameAtOrAfter(at - 1e-7, rate)).toBe(frame);
        expect(frameAtOrAfter(at + 1e-7, rate)).toBe(frame + 1);
      }
    }
    const events = decoded.events;
    expect(indexReplay(events, 120)).toMatchObject({ events, frameRate: 120 });
    for (const rate of [NaN, Infinity, 0, -1, 1001]) expect(() => indexReplay(events, rate)).toThrow('帧率');
  });

  it('indexes real updates, preserving empty frames, duplicates, release order and unmapped clicks', () => {
    const play = recording([[1, 128, 1, 1.002], [1, 128, 1, 0.95], [1, 128, 0],
      [1.01, 128, 1, null], [1.01, 32, 2]]);
    const frames = play.playback_record.frames.slice();
    frames[201] = { time: 1, delta: 0 };
    play.playback_record.frames = frames;
    const inputs = decodeReplay(play);
    expect(inputs.clock!.frameAtOrAfter(1)).toBe(200);
    expect(inputs.clock!.timeAt(201)).toBe(1);
    expect(firstSample(1, inputs.clock!, (time) => time > 1)).toBe(Math.fround(1.02));
    expect(firstSample(1, inputs.clock!, (time) => time > 7)).toBe(Infinity);
    expect(inputs.events.map((e) => e.frameIndex)).toEqual([200, 200, 200, 201, 201]);
    expect(inputs.byInput[128].map((e) => e.pressTime)).toEqual([Math.fround(1.002), Math.fround(0.95), undefined, undefined]);
    expect(inputs.events.at(-1)?.heldOnly).toBe(true);
    expect(inputs.presses[128]).toEqual([{ start: 1, end: 1 }, { start: 1, end: Infinity }]);
    expect(inputs.presses[32]).toEqual([{ start: 1, end: Infinity }]);
  });

  it('never substitutes an estimated clock or old input format', () => {
    expect(decodeReplay(recording([])).frames).toHaveLength(801);
    for (const bad of [[press], new Uint8Array(6), { records: [press] }, { playback_record: { version: 1 } }])
      expect(() => decodeReplay(bad as unknown as ReplayData)).toThrow();
  });

  it('maps the eight physical lanes and merged centre independently of screen rotation', () => {
    expect(['A', 'B', 'C', 'D', 'E'].map((area) => sensorId(area, 1))).toEqual([0, 8, 16, 17, 25]);
    expect(['A', 'B', 'C', 'D', 'E'].map((area) => sensorId(area, 8))).toEqual([7, 15, 16, 24, 32]);
  });

});

describe('replay loading', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts only structured JSON and passes cancellation to fetch', async () => {
    const controller = new AbortController();
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(data))
      .mockResolvedValueOnce(new Response(new Uint8Array(6), { headers: { 'Content-Type': 'application/octet-stream' } }));
    vi.stubGlobal('fetch', fetch);
    expect((await loadReplay('/play.json', controller.signal)).events).toEqual(decoded.events);
    expect(fetch).toHaveBeenCalledWith('/play.json', { signal: controller.signal });
    await expect(loadReplay('/play.bin')).rejects.toThrow('JSON');
  });

  it('rejects HTTP errors and responses completed after cancellation', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json(data)));
    await expect(loadReplay('/missing')).rejects.toThrow('404');
    const late = loadReplay('/late', controller.signal);
    controller.abort();
    await expect(late).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('mmfcapi GET /api/maiscore/{scoreId}/record', () => {
  const playRecordId = '123456789abcdef012345678';
  afterEach(() => vi.unstubAllGlobals());

  it('checks identity, preserves proxy prefixes and does not consume score fields', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({
      ...data, play_record_id: playRecordId, dxScore: -1, detail: { tap: { perfect: 9 } },
    }));
    vi.stubGlobal('fetch', request);
    const play = await loadReplay({ playRecordId: playRecordId.toUpperCase(), apiBase: '/api3/api/' });
    expect(play.events).toEqual(decoded.events);
    expect(play).not.toHaveProperty('detail');
    expect(request).toHaveBeenCalledWith('/api3/api/maiscore/' + playRecordId.toUpperCase() + '/record', { signal: undefined });
  });

  it('requires play_record_id even when the response has valid input events', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(data)));
    await expect(loadReplay({ playRecordId })).rejects.toThrow('ID');
  });

  it('never interprets an aggregate or an unrelated play as the requested replay', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(Response.json({ modifications: [{ play_record_id: playRecordId, type: 31 }] }))
      .mockResolvedValueOnce(Response.json({ play_record_id: '000000000000000000000000', ...data }));
    vi.stubGlobal('fetch', request);
    await expect(loadReplay({ playRecordId: 'bad/id' })).rejects.toMatchObject({ status: 400 });
    expect(request).not.toHaveBeenCalled();
    await expect(loadReplay({ playRecordId })).rejects.toThrow('ID');
    await expect(loadReplay({ playRecordId })).rejects.toThrow('ID');
  });

  it.each([400, 404, 500])('exposes HTTP %i without falling back to autoplay', async (status) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status })));
    await expect(loadReplay({ playRecordId })).rejects.toMatchObject({ name: 'ReplayRequestError', status });
  });
});
