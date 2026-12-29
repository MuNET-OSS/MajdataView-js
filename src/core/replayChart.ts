import type { ReplayInputs, ReplayJudgement } from './replay';
import { autoNote } from './autoNotes';
import { judgeNotes } from './replayNotes';
import { gradeBand } from './replayScore';
import { autoSlide, judgeSlide } from './replaySlide';
import { compileChart } from './simai.js';

/** Compile a play once from the original chart and its own captured settings. */
export function compileReplay(fields: Record<string, string>, level: number, replay: ReplayInputs) {
  return withReplay(compileChart(fields, level, replay.settings), replay);
}

// The chart already carries the applied audio/display offsets and placements.
// Only the judgment engine consumes judge and touch-panel offsets.
export function withReplay(chart: ReturnType<typeof compileChart>, replay: ReplayInputs) {
  const results = judgeNotes(chart.notes, replay);
  const notes = chart.notes.map((n) => ({
    ...n,
    judgement: n.kind === 'slide' ? judgeSlide(n, replay) : results.get(n)!,
  }));
  return { ...chart, notes, replay };
}

export interface ReplayTiming {
  /** Chart seconds from the first note (or zero) to the last note's end. */
  start: number;
  end: number;
  /** The error is from the head click. The band is the note's final result, including Hold coverage. */
  points: { time: number; deltaMs: number; band: ReturnType<typeof gradeBand> }[];
}

export function replayTiming(chart: { notes: readonly { time: number; judgement: ReplayJudgement }[]; last: number }): ReplayTiming {
  const points: ReplayTiming['points'] = [];
  let start = 0;
  for (const { time, judgement } of chart.notes) {
    start = Math.min(start, time);
    if (judgement.deltaMs !== undefined) {
      points.push({ time, deltaMs: judgement.deltaMs, band: gradeBand(judgement.grade) });
    }
  }
  return { start, end: chart.last, points };
}

// Autoplay shares the presentation and score timeline with replay. Keep the
// chart's original start/end times for movement, beat markers and Answer.
// 'guide' changes only the displayed arrows. The Game frame trace remains
// available for judgement, feedback, and frame-by-frame comparisons.
export function withAutoplay(chart: ReturnType<typeof compileChart>, fps = 60, slideErase: 'game' | 'guide' = 'game') {
  if (!Number.isFinite(fps) || fps < 1 || fps > 1000) fps = 60;
  const notes = chart.notes.map((n) => ({
    ...n,
    judgement: n.kind === 'slide' ? autoSlide(n, fps) : autoNote(n, fps),
  }));
  return { ...chart, notes, autoplayFrameRate: fps, slideErase };
}
