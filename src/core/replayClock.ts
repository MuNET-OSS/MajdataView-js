import type { ReplayEvent } from './replay';

/** Frame indices are signed. Times are in seconds on the gameplay clock. */
export interface ReplayClock {
  readonly fps: number;
  readonly anchored: boolean;
  timeAt(index: number): number;
  /** First frame after index at which the interpolated frame duration can change. */
  nextAnchor(index: number): number;
  frameAtOrAfter(time: number): number;
}

function lowerBound(values: number[], value: number) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function frameSpan(from: number, to: number, fps: number) {
  // Exact half frames round up. Subtracting two timestamps can put the same
  // 25 ms interval just below 1.5 frames at 60 Hz later in the recording.
  const error = Number.EPSILON * fps * (Math.abs(from) + Math.abs(to));
  return Math.max(1, Math.round((to - from) * fps + error));
}

/** Keep each observed frame at its exact time. Only idle frames are estimated.
 * Store one index per anchor so a long pause never allocates a frame per tick.
 * With no anchors the grid starts at zero, as in a fixed-rate Game trace. */
export function createReplayClock(anchors: readonly number[], fps: number): ReplayClock {
  if (!Number.isFinite(fps) || fps < 1 || fps > 1000) throw Error('回放判定帧率须在 1 到 1000 Hz 之间');
  const times: number[] = [], indices: number[] = [];
  for (const time of anchors) {
    const prev = times.at(-1);
    if (!Number.isFinite(time) || (prev !== undefined && time < prev)) throw Error('回放帧时间须有限且递增');
    if (time === prev) continue;
    const index = prev === undefined ? Math.round(time * fps) || 0
      : indices.at(-1)! + frameSpan(prev, time, fps);
    if (!Number.isSafeInteger(index)) throw Error('回放判定时间超出可采样范围');
    times.push(time);
    indices.push(index);
  }
  const anchored = times.length > 0;
  if (!anchored) {
    times.push(0);
    indices.push(0);
  }
  const last = times.length - 1;

  // 'right' is the position of the first anchor at or after this sample.
  function sample(index: number, right: number) {
    if (indices[right] === index) return times[right];
    if (!right) return times[0] + (index - indices[0]) / fps;
    if (right > last) return times[last] + (index - indices[last]) / fps;
    const left = right - 1;
    const fraction = (index - indices[left]) / (indices[right] - indices[left]);
    return times[left] + (times[right] - times[left]) * fraction;
  }

  return {
    fps, anchored,
    nextAnchor(index) {
      return anchored ? indices[lowerBound(indices, index + 1)] ?? Infinity : Infinity;
    },
    timeAt(index) {
      return sample(index, lowerBound(indices, index));
    },
    frameAtOrAfter(time) {
      const right = lowerBound(times, time);
      if (times[right] === time) return indices[right];
      const left = Math.max(0, right - 1);
      const rate = !right || right > last ? fps
        : (indices[right] - indices[left]) / (times[right] - times[left]);
      // Compare against the actual sample so an exact boundary cannot be
      // moved to the next frame by the multiplication rounding upward.
      const index = indices[left] + Math.round((time - times[left]) * rate);
      return sample(index, right) < time ? index + 1 : index;
    },
  };
}

// Check common display / Game update rates and their fractional video rates.
// IORecorder may instead contain independently timestamped physical clicks.
// In ambiguous recordings keep the event clock.
const rates = [24, 25, 30, 40, 48, 50, 60, 72, 75, 80, 90, 100, 120, 144, 165, 180, 200, 240, 300, 360,
  ...[24, 30, 60, 120, 240].map((rate) => rate * 1000 / 1001)];

/** Detect recordings whose state changes were all sampled on Game updates.
 * Multiple changes on the same update must follow IORecorder.Record order
 * (buttons, then sensors, permitting release / re-press on the same input). */
export function detectReplayClock(source: readonly ReplayEvent[] | readonly number[]): ReplayClock | undefined {
  const times: number[] = [];
  let order = -1, minGap = Infinity;
  for (const item of source) {
    const time = typeof item === 'number' ? item : item.time;
    const position = typeof item === 'number' ? 0 : item.inputId ^ 128;
    const prev = times.at(-1);
    if (!Number.isFinite(time) || (prev !== undefined && time < prev)) return;
    if (time !== prev) {
      if (prev !== undefined) minGap = Math.min(minGap, time - prev);
      times.push(time);
    } else if (position < order) return;
    order = position;
  }
  // Require enough independent frames, many consecutive observations and
  // no sub-frame bursts. This rejects sparse beat grids and rate harmonics.
  if (times.length < 64) return;
  let best = 0, confidence = 0.6;
  for (const fps of rates) {
    if (minGap * fps < 0.5 || minGap * fps > 1.5) continue;
    let adjacent = 0;
    for (let i = 1; i < times.length; i++) {
      if ((times[i] - times[i - 1]) * fps < 1.5) adjacent++;
    }
    if (adjacent < times.length / 10) continue;
    // Circular concentration measures phase locking without assuming that
    // the first rendered frame coincided with music time zero.
    let x = 0, y = 0;
    for (const time of times) {
      const phase = 2 * Math.PI * fps * time;
      x += Math.cos(phase);
      y += Math.sin(phase);
    }
    const concentration = Math.hypot(x, y) / times.length;
    if (concentration > confidence) {
      best = fps;
      confidence = concentration;
    }
  }
  return best ? createReplayClock(times, best) : undefined;
}
