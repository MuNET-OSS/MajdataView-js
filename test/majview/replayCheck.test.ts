import { afterEach, expect, it, vi } from 'vitest';
import { chart, replay } from '../../example/replay';
import { checkOnlinePlay, checkPlay, compareTrace, replayFromInputs } from '../../scripts/replay-check';
import { recording, type Contact } from './recording';
import { decodeReplay } from '../../src/core/replay';
import reference120 from '../fixtures/replay/game-120.json';

const id = '123456789abcdef012345678';
const score = {
  id, hasRecord: true, chartId: 'chart', levelHash: reference120.levelHash, comboState: 0, dxScore: 28,
  acc: { dx: 84.49615384615385, classic: 84.61538461538461 },
};
const info = {
  levelHashes: [null, score.levelHash], resources: { maidata: { url: '/maidata.txt' }, track: { url: '/track.mp3' } },
};
afterEach(() => vi.unstubAllGlobals());

it('matches Game at 120 Hz and catches timing drift even when the final score matches', () => {
  // Frozen C# results for the synthetic example, indexed in chart order.
  const sampled = checkPlay(score, 0, chart, decodeReplay(replay));
  expect(sampled.report.scoreMatched).toBe(true);
  expect(compareTrace(sampled.trace, reference120).first).toBeNull();
  const altered = structuredClone(sampled.trace);
  altered.notes[1].frameIndex!++;
  expect(compareTrace(sampled.trace, altered).first).toBe(1);
  const moved = structuredClone(sampled.trace);
  moved.notes[0].time += 2 ** -22; // Next representable Single after 2.5.
  expect(compareTrace(sampled.trace, moved).first).toBe(0);
  const nextFrame = structuredClone(sampled.trace);
  nextFrame.notes[7].slideProgress![0].frameIndex!++;
  expect(compareTrace(sampled.trace, nextFrame).first).toBe(7);
});

it('compares a single play, loads only IO and chart text, and omits player information', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...score, playerId: 'private' }))
    .mockResolvedValueOnce(Response.json(info))
    .mockResolvedValueOnce(Response.json({ play_record_id: id, ...replay }))
    .mockResolvedValueOnce(new Response(chart.replace('inote_1', 'inote_2')));
  vi.stubGlobal('fetch', request);
  const { report, trace } = await checkOnlinePlay(id, 'https://test.example/api');
  expect(request.mock.calls.map(([url]) => String(url))).toEqual([
    'https://test.example/api/maiscore/by-id/' + id, 'https://test.example/api/maichart/chart/info',
    'https://test.example/api/maiscore/' + id + '/record', 'https://test.example/maidata.txt',
  ]);
  expect(report).toMatchObject({ scoreMatched: true, inputs: 48, notes: 12, slides: 2, maxCombo: 8, lastCombo: 8 });
  expect(trace.notes[3]).toMatchObject({ grade: 0, combo: 0, dxScore: 7 });
  expect(trace.notes[7].slideProgress?.at(-1)?.hidden).toBe(19);
  expect(JSON.stringify({ report, trace })).not.toMatch(/playerId|private|inputId|play_record_id/);
});

it('compares the original note indices and individual arrow transitions even with equal totals', () => {
  const { trace } = checkPlay(score, 0, chart, decodeReplay(replay));
  const reference = structuredClone(trace);
  expect(compareTrace(trace, reference).first).toBeNull();
  reference.notes[7].slideProgress![1].hidden++;
  reference.notes[8].time += 0.01;
  reference.notes[9].combo++;
  reference.notes[10].grade++;
  reference.notes[10].headGrade = 0;
  reference.notes[10].dxScore--;
  expect(compareTrace(trace, reference)).toEqual({
    first: 7, different: { grade: 1, headGrade: 1, time: 1, slideProgress: 1, combo: 1, dxScore: 1 },
  });
  expect(() => compareTrace(trace, { ...reference, levelHash: 'other' })).toThrow('难度');
});

it('checks the submitted score independently of any reference trace', () => {
  const play = (changes: Partial<typeof score>) => checkPlay({ ...score, ...changes }, 0, chart, decodeReplay(replay));
  expect(play({ dxScore: 29 }).report.scoreMatched).toBe(false);
  expect(play({ comboState: 1 }).report.scoreMatched).toBe(false);
  expect(play({ acc: { ...score.acc, dx: 100 } }).report.scoreMatched).toBe(false);
  expect(() => play({ hasRecord: undefined })).toThrow('单次游玩');
});

it('rejects an exported recording from a different play before reading any game files', async () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  await expect(checkOnlinePlay(id, 'https://test.example/api',
    { play_record_id: '23456789abcdef0123456789', ...replay })).rejects.toThrow('ID');
  expect(request).not.toHaveBeenCalled();
});

it('accepts an exported recording and fetches only its score, metadata and chart', async () => {
  const request = vi.fn().mockResolvedValueOnce(Response.json(score)).mockResolvedValueOnce(Response.json(info))
    .mockResolvedValueOnce(new Response(chart.replace('inote_1', 'inote_2')));
  vi.stubGlobal('fetch', request);
  const { report } = await checkOnlinePlay(id, 'https://test.example/api', { play_record_id: id, ...replay });
  expect(report).toMatchObject({ frames: replay.playback_record.frames.length, scoreMatched: true });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request.mock.calls.some(([url]) => String(url).endsWith('/record'))).toBe(false);
});

it('compares all fifteen Fast/Late grades separately and catches a one-ULP score mismatch', () => {
  const empty = {
    miss: 0, lateGood: 0, lateGreat3rd: 0, lateGreat2nd: 0, lateGreat: 0, latePerfect3rd: 0, latePerfect2nd: 0,
    perfect: 0, fastPerfect2nd: 0, fastPerfect3rd: 0, fastGreat: 0, fastGreat2nd: 0, fastGreat3rd: 0, fastGood: 0, tooFast: 0,
  };
  const detail = {
    tap: { ...empty, miss: 1, perfect: 3, fastGreat: 1 }, break: { ...empty, perfect: 1, lateGood: 1 },
    slide: { ...empty, perfect: 2 }, hold: { ...empty, perfect: 2 }, touch: { ...empty, perfect: 1 },
  };
  const events = decodeReplay(replay);
  const { report, trace } = checkPlay({ ...score, detail, judge_style: 0 }, 0, chart, events);
  expect(report.detailMatched).toBe(true);
  expect(report.byType.break).toMatchObject({ critical: 1, good: 1, dxScore: 3 });
  detail.tap.fastGreat = 0;
  detail.tap.lateGreat = 1;
  const acc = { dx: report.computed.dx + 2 ** -46, classic: report.computed.classic };
  const mismatch = checkPlay({ ...score, detail, acc }, 0, chart, events);
  expect(mismatch.trace).toEqual(trace);
  expect(mismatch.report).toMatchObject({ scoreMatched: true, exactScoreMatched: false, detailMatched: false });
  expect(mismatch.report.detailDifferences).toEqual([
    { category: 'tap', grade: 'lateGreat', recorded: 1, computed: 0 },
    { category: 'tap', grade: 'fastGreat', recorded: 0, computed: 1 },
  ]);
  expect(checkPlay(score, 0, chart, events).report.detailMatched).toBeNull();
});

it('runs entirely offline and does not let the submitted score or counts influence any note', () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  const events = decodeReplay(replay);
  const offline = replayFromInputs(0, chart, events);
  const target = { ...score, dxScore: 0, comboState: 4, acc: { dx: 0, classic: 0 }, judge_style: 0,
    detail: { tap: { perfect: 999 } } };
  const checked = checkPlay(target, 0, chart, events);
  expect(offline.trace).toStrictEqual(checked.trace);
  expect(checked.report).toMatchObject({ ...offline.report, detailMatched: false, exactScoreMatched: false });
  expect(offline.report).not.toHaveProperty('recorded');
  const dx = Object.values(offline.report.byType).reduce((sum, row) => sum + row.dxScore, 0);
  expect(dx).toEqual(offline.report.computed.dxScore);
  expect(() => checkPlay({ ...score, levelHash: 'b'.repeat(64) }, 0, chart, events)).toThrow('难度哈希');
  expect(() => replayFromInputs(7, chart, events)).toThrow('难度索引');
  expect(request).not.toHaveBeenCalled();
});

it('does not shift the clock to satisfy even a complete and plausible Tap histogram', () => {
  const text = '&first=0.9\n&inote_1=(150){8}' + '1,'.repeat(96);
  const contacts = Array.from({ length: 96 * 12 }, (_, i): Contact => [
    0.92 + i / 60, i % 12 < 2 ? 0 : 16, i % 2 ? 0 : 1,
  ]);
  const events = decodeReplay(recording(contacts, {}, 60, 21));
  const raw = replayFromInputs(0, text, events);
  const tap = {
    miss: 0, lateGood: 0, lateGreat3rd: 0, lateGreat2nd: 0, lateGreat: 0, latePerfect3rd: 0, latePerfect2nd: 0,
    perfect: 96, fastPerfect2nd: 0, fastPerfect3rd: 0, fastGreat: 0, fastGreat2nd: 0, fastGreat3rd: 0, fastGood: 0, tooFast: 0,
  };
  const checked = checkPlay({ ...score, levelHash: raw.trace.levelHash, detail: { tap }, judge_style: 0,
    dxScore: 288, acc: { dx: 100, classic: 100 }, comboState: 3 }, 0, text, events);
  expect(checked.trace).toStrictEqual(raw.trace);
  expect(checked.report.frames).toBe(1321);
  expect(checked.report.computed.dxScore).toBe(192);
  expect(checked.report.scoreMatched).toBe(false);
});

it('uses the mapped time only when enabled in the recording', () => {
  const text = '&first=1.012\n&inote_1=(120){4}1,';
  const run = (enabled: boolean) => replayFromInputs(0, text,
    decodeReplay(recording([[1.07, 0, 1, 1.012]], { input_timestamp_judge: enabled })));
  const pressed = run(true), observed = run(false);
  expect(pressed.report).toMatchObject({ inputTimestampJudge: true, computed: { dxScore: 3 } });
  expect(observed.report).toMatchObject({ inputTimestampJudge: false, computed: { dxScore: 1 } });
  expect(observed.trace.notes[0].time).toBe(pressed.trace.notes[0].time);
});
