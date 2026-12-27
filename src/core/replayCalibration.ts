import { gameNoteTime, indexReplay, type ReplayInputs, type ReplayJudgement } from './replay';
import { headGrade, judgeNotes } from './replayNotes';
import { noteLoadOrder } from './timeline.js';
import type { compileChart } from './simai.js';

type Note = ReturnType<typeof compileChart>['notes'][number];
type Results = Map<Note, ReplayJudgement>;
export type TapCounts = Readonly<Record<string, number>>;

/** Timing evidence for a v1 reconstruction. Never contains per-note grades or scores. */
export interface ReplayTiming {
  offsetMs: number;
  tapSpeed: number;
  /** One time for the entire input frame, including its releases and simultaneous presses. */
  frames: { recorded: number; estimated: number }[];
}

export const gradeNames = [
  'miss', 'lateGood', 'lateGreat3rd', 'lateGreat2nd', 'lateGreat', 'latePerfect3rd', 'latePerfect2nd',
  'perfect', 'fastPerfect2nd', 'fastPerfect3rd', 'fastGreat', 'fastGreat2nd', 'fastGreat3rd', 'fastGood', 'tooFast',
] as const;

const f32 = Math.fround;
const isTap = (n: Note) => !n.brk && (n.kind === 'tap' || n.kind === 'star');
const emptyCounts = () => Array<number>(gradeNames.length).fill(0);

/** Estimate only a common lead/lag, at the resolution of the recording.
 * Use the first available press per lane for the coarse search. The real
 * NoteManager below still decides whether a same-frame handoff succeeded. */
function estimateOffset(notes: Note[], inputs: ReplayInputs, target: number[]) {
  const queues = Array.from({ length: 8 }, () => [] as number[]);
  for (const { inputId, time, state } of inputs.events) {
    const lane = inputId >= 128 ? inputId - 128 : inputId;
    if (state && lane < 8) queues[lane].push(f32(time));
  }
  const heads = notes.filter((n) => n.kind === 'tap' || n.kind === 'star' || n.kind === 'hold').sort(noteLoadOrder);
  const counts = emptyCounts(), cursors = new Uint32Array(8);
  let offset = 0, best = Infinity;
  // Six Game timing frames in either direction. Prefer zero in a tie.
  for (let ms = -100; ms <= 100; ms++) {
    counts.fill(0);
    cursors.fill(0);
    const delta = f32(ms / 1000);
    for (const n of heads) {
      const lane = n.lane - 1, presses = queues[lane], time = f32(n.time + delta);
      while (presses[cursors[lane]] < f32(time - 0.15)) cursors[lane]++;
      const pressed = presses[cursors[lane]];
      const hit = pressed <= f32(time + 0.15);
      if (hit) cursors[lane]++;
      if (isTap(n)) counts[hit ? headGrade(n, f32(pressed - time)) : 0]++;
    }
    const distance = counts.reduce((sum, value, i) => sum + Math.abs(value - target[i]), 0);
    if (distance < best || (distance === best && Math.abs(ms) < Math.abs(offset))) {
      best = distance;
      offset = ms;
    }
  }
  return offset;
}

function tapCounts(taps: Note[], results: Results) {
  const counts = emptyCounts();
  for (const n of taps) counts[results.get(n)!.grade]++;
  return counts;
}

// IORecorder stores Math.Round((double)ThisFrameSec * 1000). A tap less
// than half a millisecond from a grade boundary may have fallen on either
// side. A new hit, a release or a move to another frame is never inferred.
function boundaryTime(n: Note, recorded: number, to: number, direction: number) {
  const target = gameNoteTime(n);
  const at = (step: number) => f32(recorded + direction * step);
  const grade = (step: number) => headGrade(n, f32(at(step) - target));
  let lo = 0, hi = 0.0005;
  if (grade(hi) !== to) return;
  for (let i = 0; i < 12; i++) {
    const mid = (lo + hi) / 2;
    if (grade(mid) === to) hi = mid;
    else lo = mid;
  }
  const estimated = at((hi + 0.0005) / 2);
  if (Math.abs(estimated * 1000 - Math.round(recorded * 1000)) < 0.5) return estimated;
}

/** Adjacent grade windows are ordered by time. The cumulative discrepancy
 * at a boundary gives the number of ambiguous frames crossing that boundary.
 * Pick the closest ones, then run the complete engine again to verify that
 * the frame as a whole (including all other inputs) is consistent. */
function resolveRounding(taps: Note[], results: Results, counts: number[], target: number[]) {
  if (counts[0] !== target[0] || counts[14] !== target[14]) return;
  const times = new Map<number, number>();
  let balance = 0;
  for (let i = 1; i < 13; i++) {
    balance += counts[i] - target[i];
    if (!balance) continue;
    const from = balance > 0 ? i : i + 1;
    const direction = -Math.sign(balance);
    const candidates = [];
    for (const n of taps) {
      const { grade, time } = results.get(n)!;
      if (grade !== from || n.ex || n.mine) continue;
      const estimated = boundaryTime(n, time, from - direction, direction);
      if (estimated !== undefined) candidates.push({ time, estimated, distance: Math.abs(time - estimated) });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    if (candidates.length < Math.abs(balance)) return;
    for (const { time, estimated } of candidates.slice(0, Math.abs(balance))) {
      if (times.has(time)) return;
      times.set(time, estimated);
    }
  }
  return Array.from(times, ([recorded, estimated]) => ({ recorded, estimated }));
}

/** Re-run an inferred clock with no access to the server response. Keep
 * the published chart and the original IO unchanged for seeking and edits. */
export function applyReplayTiming(notes: Note[], inputs: ReplayInputs, timing: ReplayTiming, first = 0) {
  const delta = f32(timing.offsetMs / 1000);
  // AddOffset receives the sum of two Singles, before adding to the
  // unshifted double-precision timing points (GamePlayManager.LoadNotes).
  const gameOffset = f32(f32(first) + delta);
  const shifted = !delta ? notes : notes.map(n => ({
    ...n, time: n.time + delta, end: n.end + delta, gameTime: f32(n.time - first + gameOffset),
    ...(n.kind === 'slide' && { travel: n.travel + delta, gameTravel: f32(n.travel - first + gameOffset) }),
  }));
  const times = new Map(timing.frames.map(f => [f.recorded, f.estimated]));
  const corrected = times.size ? indexReplay(inputs.events.map(e =>
    times.has(e.time) ? { ...e, time: times.get(e.time)! } : e)) : inputs;
  return { notes: shifted, inputs: { ...corrected, tapSpeed: timing.tapSpeed } };
}

/** Only the Tap histogram constrains the missing clock. Hold, Slide, Touch,
 * Break, combo, DX score and both accuracies are independent checks.
 * Incomplete evidence leaves the input-only simulation intact. */
export function estimateReplayTiming(notes: Note[], inputs: ReplayInputs, reference: TapCounts, first = 0): ReplayTiming | undefined {
  if (!inputs.clock?.anchored || inputs.frameRate !== undefined || notes.some(n => n.mine)
    || inputs.events.some(e => Math.round(e.time * 1000) / 1000 !== e.time)) return;
  const taps = notes.filter(isTap);
  const target = gradeNames.map(key => reference[key]);
  if (taps.length < 64 || target.some(n => !Number.isSafeInteger(n) || n < 0 || n > taps.length)
    || target.reduce((sum, n) => sum + n, 0) !== taps.length || target[0] === taps.length) return;

  const original = tapCounts(taps, judgeNotes(notes, inputs));
  if (original.every((count, i) => count === target[i])) return;
  const offsetMs = estimateOffset(notes, inputs, target);
  const { notes: shifted } = applyReplayTiming(notes, inputs, { offsetMs, tapSpeed: 7.5, frames: [] }, first);
  const shiftedTaps = shifted.filter(isTap);
  // TapSpeed affects pool reuse, even with identical timing windows.
  // Try the desktop default first, then nearby GameOptions steps of 0.25.
  for (let step = 0; step <= 20; step++) {
    const tapSpeed = 7.5 + Math.ceil(step / 2) * (step % 2 ? 0.25 : -0.25);
    const results = judgeNotes(shifted, { ...inputs, tapSpeed });
    const frames = resolveRounding(shiftedTaps, results, tapCounts(shiftedTaps, results), target);
    if (!frames) continue;
    const timing = { offsetMs, tapSpeed, frames };
    if (!frames.length) return offsetMs || step ? timing : undefined;
    const check = applyReplayTiming(notes, inputs, timing, first);
    if (check.inputs.clock?.fps !== inputs.clock.fps) continue;
    const computed = tapCounts(check.notes.filter(isTap), judgeNotes(check.notes, check.inputs));
    if (computed.every((count, i) => count === target[i])) return timing;
  }
}
