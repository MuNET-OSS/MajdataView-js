import { createReplayClock, recordedClock, type ReplayClock } from './replayClock';
import { readPlayback, type PlaybackFrame, type PlaybackSettings, type ReplayData } from './playbackRecord';

export type { OnlinePlayRecord, PlaybackFrame, PlaybackInput, PlaybackRandomMap, PlaybackRecord, PlaybackSettings, PlaybackSpawnLead, ReplayData } from './playbackRecord';

export interface ReplayEvent {
  /** State publication or event time, in music seconds. */
  time: number;
  /** Processing order can distinguish frames with identical music times. */
  frameIndex?: number;
  /** Held without a new click, for instance a contact at the start of recording. */
  heldOnly?: boolean;
  /** Mapped music time, independent of the frame that published this click. */
  pressTime?: number;
  inputId: number;
  state: 0 | 1;
}

export interface ReplayPress {
  start: number;
  end: number;
}

export interface ReplayInputs {
  events: ReplayEvent[];
  byInput: ReplayEvent[][];
  presses: ReplayPress[][];
  frames?: readonly PlaybackFrame[];
  settings?: PlaybackSettings;
  /** A synthetic grid is used only by in-memory test traces. */
  frameRate?: number;
  clock?: ReplayClock;
  /** Use recorded presses by default. Set false to judge on the receiving frame. */
  inputTimestampJudge?: boolean;
}

export interface ReplaySampling {
  inputs: number;
  frames: number;
  inputTimestampJudge: boolean;
}

export function replaySampling({ events, frames, inputTimestampJudge = true }: ReplayInputs): ReplaySampling {
  return { inputs: events.length, frames: frames?.length ?? 0, inputTimestampJudge };
}

export interface ReplayJudgement {
  /** Time of the final result on the chart clock, in seconds. */
  time: number;
  /** MajdataPlay JudgeGrade, from Miss (0) through Perfect (7) to TooFast (14). */
  grade: number;
  /** Signed Tap or Hold head error after input and judge offsets. No click means no sample. */
  deltaMs?: number;
  /** Order of ReportResult inside the sampled note pool, for simultaneous hits. */
  order?: number;
  frameIndex?: number;
  headFrameIndex?: number;
  headTime?: number;
  headGrade?: number;
  held?: ReplayPress[];
  /** Delayed first press/release of the body, or null if grace covered every check. */
  bodyTime?: number | null;
  /** First body update requesting the TouchHold riser, when sampled separately. */
  riserStart?: number;
  slideStart?: number;
  slideStartFrameIndex?: number;
  slideProgress?: { time: number; hidden: number; frameIndex?: number }[];
}

// Game compares single-precision deltas in milliseconds. Keep chart and
// display times as doubles, rounding only where the C# judgement code does.
// A fractional &first can change which side of a Single boundary the sum
// lands on. The compiler supplies an override only where they differ.
export const gameNoteTime = (n: { time: number; gameTime?: number }) => n.gameTime ?? Math.fround(n.time);
export const gameJudgeTime = (n: { time: number; gameTime?: number }, inputs: ReplayInputs) =>
  Math.fround(gameNoteTime(n) + (inputs.settings?.judge_offset_sec ?? 0));
export const gameSlideStart = (n: { travel: number; gameTravel?: number }) => n.gameTravel ?? Math.fround(n.travel);
export const gameMilliseconds = (seconds: number) => Math.fround(Math.fround(seconds) * 1000);
const frameMs = gameMilliseconds(1 / 60);
export const frameWindow = (frames: number) => Math.fround(frames * frameMs);

/** First update at or after a contact, with frame zero at the start of the music. */
export function frameAtOrAfter(time: number, fps: number): number {
  // Multiplication can push a time that is exactly on a frame just past it.
  // Compare against the time actually sampled instead of rounding contact times.
  const frame = Math.floor(time * fps);
  return frame / fps < time ? frame + 1 : frame;
}

/** First sampled time satisfying a monotone Game comparison on the single-precision clock. */
export function firstSample(near: number, clock: number | ReplayClock, reached: (seconds: number) => boolean): number {
  if (typeof clock !== 'number' && clock.frames) {
    let lo = 0, hi = clock.frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (reached(clock.frames[mid].time)) hi = mid;
      else lo = mid + 1;
    }
    return clock.timeAt(lo);
  }
  const frame = typeof clock === 'number' ? frameAtOrAfter(near, clock) : clock.frameAtOrAfter(near);
  const timeAt = typeof clock === 'number' ? (index: number) => index / clock : clock.timeAt;
  // Float rounding or a strict inequality can move the transition to either
  // side of the nominal frame. Bracket it without replaying empty frames.
  let lo = frame - 1, hi = frame;
  for (let span = 1; ; span *= 2) {
    if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi)) throw Error('回放判定时间超出可采样范围');
    if (!reached(Math.fround(timeAt(lo))) && reached(Math.fround(timeAt(hi)))) break;
    lo = frame - span;
    hi = frame + span;
  }
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (reached(Math.fround(timeAt(mid)))) hi = mid;
    else lo = mid;
  }
  return timeAt(hi);
}

const sensorBase: Record<string, number> = { A: 0, B: 8, C: 16, D: 17, E: 25 };

export function sensorId(area: string, lane: number): number {
  return area === 'C' ? 16 : sensorBase[area] + lane - 1;
}

function inputIndex(events: ReplayEvent[]) {
  const byInput = Array.from({ length: 256 }, (): ReplayEvent[] => []);
  const presses = Array.from({ length: 256 }, (): ReplayPress[] => []);
  for (const event of events) {
    const { inputId, state, time } = event;
    const changes = byInput[inputId];
    const held = changes.at(-1)?.state ?? 0;
    changes.push(event);
    if (held === state) continue;
    const spans = presses[inputId];
    if (state) spans.push({ start: time, end: Infinity });
    else spans[spans.length - 1].end = time;
  }
  return { events, byInput, presses };
}

/** Restore the recorded frame stream. A repeated click must survive even if
 * it leaves the held state unchanged. Never sort events by physical time. */
export function decodeReplay(data: ReplayData): ReplayInputs {
  const { frames, records, settings } = readPlayback(data);
  const events = records.map(({ frame_index, input_id, state, press_time }): ReplayEvent => ({
    frameIndex: frame_index,
    time: frames[frame_index].time,
    inputId: input_id,
    state: state === 0 ? 0 : 1,
    heldOnly: state === 2,
    pressTime: press_time ?? undefined,
  }));
  return {
    ...inputIndex(events), frames, settings, clock: recordedClock(frames),
    inputTimestampJudge: settings.input_timestamp_judge,
  };
}

/** Construct synthetic input for local frame simulations. Wire recordings use decodeReplay. */
export function indexReplay(source: readonly ReplayEvent[], frameRate?: number, inputTimestampJudge = true): ReplayInputs {
  const last = new Uint8Array(256);
  const events = [...source].sort((a, b) => a.time - b.time).filter(({ inputId, state }) => {
    if (last[inputId] === state) return false;
    last[inputId] = state;
    return true;
  });
  const clock = frameRate === undefined ? undefined : createReplayClock([], frameRate);
  return { ...inputIndex(events), frameRate, clock, inputTimestampJudge };
}

export class ReplayRequestError extends Error {
  readonly status: number;

  constructor(status: number) {
    const reason = status === 400 ? '单次游玩 ID 格式错误'
      : status === 404 ? '找不到该次游玩或没有上传回放'
        : status === 500 ? '服务端无法读取回放数据' : '回放请求失败';
    super(`${reason} (${status})`);
    this.name = 'ReplayRequestError';
    this.status = status;
  }
}

type ReplayRequest = { playRecordId: string; apiBase?: string };

export function replayApiRoot(playRecordId: string, apiBase = '/api') {
  if (!/^[0-9a-f]{24}$/i.test(playRecordId)) throw new ReplayRequestError(400);
  return apiBase.replace(/\/+$/, '');
}

/** A missing API proxy can return the host's HTML entry page with status 200. */
export async function readReplayJson(response: Response) {
  if (response.headers.get('Content-Type')?.toLowerCase().includes('text/html')) {
    throw Error('回放接口返回了网页，请检查 API 地址或反向代理设置');
  }
  try {
    return await response.json();
  } catch (cause) {
    if (cause instanceof SyntaxError) throw Error('回放接口返回了无效的 JSON');
    throw cause;
  }
}

type ScoreIdentity = { id?: string; hasRecord?: boolean; modifications?: unknown[] };

/** A best score can mix several plays. Only an individual score names a recording. */
export function isIndividualPlay(score: ScoreIdentity | null) {
  return typeof score?.id === 'string' && score.id.length > 0
    && score.modifications == null && typeof score.hasRecord === 'boolean';
}

/** Shared by the player and the score check. */
export async function lookupReplay(playRecordId: string, apiBase?: string, signal?: AbortSignal) {
  const base = replayApiRoot(playRecordId, apiBase);
  const result = await fetch(`${base}/maiscore/by-id/${playRecordId}`, { signal });
  if (!result.ok) throw new ReplayRequestError(result.status);
  const score = await readReplayJson(result);
  signal?.throwIfAborted();
  if (!isIndividualPlay(score) || score.id.toLowerCase() !== playRecordId.toLowerCase()) {
    throw Error('请从最佳成绩的 modifications 中选择一次游玩的 play_record_id');
  }
  if (score.hasRecord === false) throw new ReplayRequestError(404);
  if (!score.chartId || !score.levelHash) throw Error('成绩缺少谱面或难度信息');

  const response = await fetch(`${base}/maichart/${encodeURIComponent(score.chartId)}/info`, { signal });
  if (!response.ok) throw Error(`回放谱面加载失败 (${response.status})`);
  const { metadata, resources, levelHashes } = await readReplayJson(response);
  signal?.throwIfAborted();
  const level = Array.isArray(levelHashes) ? levelHashes.indexOf(score.levelHash) : -1;
  if (level < 0) throw Error('当前谱面没有与本次游玩匹配的难度');
  return { base, score, level, metadata, resources };
}

/** GET /api/maiscore/{scoreId}/record expects one play, never an aggregate best score. */
export async function loadReplay(source: string | ReplayRequest, signal?: AbortSignal): Promise<ReplayInputs> {
  let url: string;
  if (typeof source === 'string') url = source;
  else {
    const base = replayApiRoot(source.playRecordId, source.apiBase);
    url = `${base}/maiscore/${source.playRecordId}/record`;
  }
  const response = await fetch(url, { signal });
  if (!response.ok) throw new ReplayRequestError(response.status);
  const data = await readReplayJson(response);
  signal?.throwIfAborted();
  if (typeof source !== 'string' && (typeof data?.play_record_id !== 'string'
    || data.play_record_id.toLowerCase() !== source.playRecordId.toLowerCase())) {
    throw Error('回放与请求的游玩 ID 不一致');
  }
  return decodeReplay(data);
}
