import type { ReplayInputs } from './replay';
import { autoNote } from './autoNotes';
import { judgeNotes } from './replayNotes';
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

// Autoplay shares the presentation and score timeline with replay. Keep the
// chart's original start/end times for movement, beat markers and Answer.
export function withAutoplay(chart: ReturnType<typeof compileChart>, fps = 60) {
  if (!Number.isFinite(fps) || fps < 1 || fps > 1000) fps = 60;
  const notes = chart.notes.map((n) => ({
    ...n,
    judgement: n.kind === 'slide' ? autoSlide(n, fps) : autoNote(n, fps),
  }));
  return { ...chart, notes, autoplayFrameRate: fps };
}
