// Reuses the player pipeline without loading Pixi, audio, PV or player profiles.
import {
  decodeReplay, isIndividualPlay, loadReplay, lookupReplay, replaySampling,
  type OnlinePlayRecord, type ReplayInputs, type ReplayJudgement,
} from '../src/core/replay';
import { createHash } from 'node:crypto';
import { replayBreakdown, scoreCategories as categories } from '../src/core/replayScore';
import { compileReplay } from '../src/core/replayChart';
import { readMaidata } from '../src/core/simai.js';
import { scoreAt, scoreTimeline } from '../src/core/timeline.js';

export { decodeReplay };

const gradeNames = [
  'miss', 'lateGood', 'lateGreat3rd', 'lateGreat2nd', 'lateGreat', 'latePerfect3rd', 'latePerfect2nd',
  'perfect', 'fastPerfect2nd', 'fastPerfect3rd', 'fastGreat', 'fastGreat2nd', 'fastGreat3rd', 'fastGood', 'tooFast',
] as const;
interface Score {
  id: string;
  hasRecord: boolean;
  levelHash: string;
  acc: { dx: number; classic: number };
  dxScore: number;
  comboState: number;
  detail?: Partial<Record<typeof categories[number], Record<string, number>>> | null;
  judge_style?: number | null;
}
type Step = Pick<ReplayJudgement, 'frameIndex' | 'grade' | 'time' | 'headGrade' | 'slideProgress'> & {
  kind: string;
  combo: number;
  dxScore: number;
};
type Trace = { levelHash: string; notes: Step[] };

export function compareTrace(actual: Trace, expected: Trace) {
  if (actual.levelHash !== expected.levelHash || actual.notes.length !== expected.notes?.length) {
    throw Error('参考结果的难度哈希或音符数量不匹配');
  }
  const different = { grade: 0, headGrade: 0, time: 0, slideProgress: 0, combo: 0, dxScore: 0 };
  let first: number | null = null;
  // Compare the exact Single that Game serialized, including one-ULP changes.
  const sameSample = (a: number, b: number) => Number.isFinite(b) && Math.fround(a) === Math.fround(b);
  for (const [i, a] of actual.notes.entries()) {
    const b = expected.notes[i];
    if (a.kind !== b?.kind) throw Error('参考结果的音符种类不匹配，索引 ' + i);
    const mismatch = (key: keyof typeof different) => { first ??= i; different[key]++; };
    for (const key of ['grade', 'headGrade', 'combo', 'dxScore'] as const) {
      if (a[key] !== b[key]) mismatch(key);
    }
    if (!sameSample(a.time, b.time) || (b.frameIndex !== undefined && a.frameIndex !== b.frameIndex)) mismatch('time');
    const left = a.slideProgress ?? [], right = b.slideProgress ?? [];
    if (left.length !== right.length || left.some((e, j) =>
      e.hidden !== right[j].hidden || !sameSample(e.time, right[j].time)
      || (right[j].frameIndex !== undefined && e.frameIndex !== right[j].frameIndex))) mismatch('slideProgress');
  }
  return { first, different };
}

/** No score, metadata, or network access. The chart selects the note times and
 * the input stream supplies every press, release and observed frame. */
export function replayFromInputs(
  level: number, text: string, inputs: ReplayInputs,
) {
  if (!Number.isInteger(level) || level < 0 || level > 6) throw Error('难度索引应为 0 到 6 的整数');
  const fields = readMaidata(text) as Record<string, string>;
  const { notes, warnings } = compileReplay(fields, level, inputs);
  const timeline = scoreTimeline(notes);
  const final = scoreAt(timeline, timeline.length);
  // MajSimai's level identity excludes line comments and whitespace.
  const inote = fields['inote_' + (level + 1)].replace(/\|\|[^\n]*/g, '').replace(/\s+/g, '');
  const levelHash = createHash('sha256').update(inote).digest('hex');
  const trace: Trace = { levelHash, notes: new Array(notes.length) };
  const { counts, grades, byType } = replayBreakdown(notes);
  let slides = 0, arrowChanges = 0;
  for (const { index, time, score: { combo, dxScore } } of timeline) {
    const { kind, judgement } = notes[index];
    const { grade, frameIndex, headGrade, slideProgress } = judgement;
    trace.notes[index] = { kind, time, frameIndex, grade, headGrade, slideProgress, combo, dxScore };
    if (kind === 'slide') slides++;
    arrowChanges += slideProgress?.length ?? 0;
  }
  const computed = { dxScore: final.dxScore, comboState: final.comboState, dx: final.deluxe, classic: final.classic };
  const report = {
    ...replaySampling(inputs), notes: notes.length, slides, arrowChanges, grades, byType,
    warnings: warnings.length, lastCombo: final.combo, maxCombo: final.maxCombo, computed,
  };
  return { trace, counts, report };
}

/** Compare only after the entire input-only run, including its score, has finished. */
export function checkPlay(
  score: Score, level: number, text: string, inputs: ReplayInputs,
) {
  const { trace, counts, report } = replayFromInputs(level, text, inputs);
  if (!isIndividualPlay(score) || !score.levelHash ||
    !Number.isSafeInteger(score.dxScore) || !Number.isInteger(score.comboState) ||
    !Number.isFinite(score.acc?.dx) || !Number.isFinite(score.acc?.classic)) throw Error('缺少单次游玩的完整成绩');
  if (trace.levelHash !== score.levelHash.toLowerCase()) throw Error('谱面文本与单次成绩的难度哈希不匹配');
  const recorded = { dxScore: score.dxScore, comboState: score.comboState, dx: score.acc.dx, classic: score.acc.classic };
  const { computed } = report;
  const scoreMatched = recorded.dxScore === computed.dxScore && recorded.comboState === computed.comboState &&
    Math.abs(recorded.dx - computed.dx) < 1e-8 && Math.abs(recorded.classic - computed.classic) < 1e-8;
  const exactScoreMatched = scoreMatched && recorded.dx === computed.dx && recorded.classic === computed.classic;
  const detailDifferences = score.detail == null ? undefined : categories.flatMap((category, i) =>
    gradeNames.flatMap((grade, j) => {
      const recorded = score.detail?.[category]?.[grade], computed = counts[i][j];
      return recorded === computed ? [] : [{ category, grade, recorded, computed }];
    }));
  const detailMatched = detailDifferences ? detailDifferences.length === 0 : null;
  return {
    trace,
    report: { ...report, recorded, scoreMatched, exactScoreMatched, detailMatched, detailDifferences },
  };
}

/** Use a saved /record response when the score and chart APIs are available separately. */
export async function checkOnlinePlay(
  id: string, apiBase: string,
  recording?: OnlinePlayRecord,
) {
  if (!/^https?:\/\//i.test(apiBase)) throw Error('命令行需要完整的 HTTP 或 HTTPS API 地址');
  if (recording !== undefined && (typeof recording?.play_record_id !== 'string'
    || recording.play_record_id.toLowerCase() !== id.toLowerCase())) throw Error('游玩 ID 不一致');
  const signal = AbortSignal.timeout(60_000);
  const { base, level, score, resources } = await lookupReplay(id, apiBase, signal);
  const inputs = recording ? decodeReplay(recording) : await loadReplay({ playRecordId: id, apiBase: base }, signal);
  if (!resources?.maidata?.url) throw Error('缺少回放谱面');
  const response = await fetch(new URL(resources.maidata.url, base + '/'), { signal });
  if (!response.ok) throw Error('谱面文本读取失败 (' + response.status + ')');
  return checkPlay(score, level, await response.text(), inputs);
}
