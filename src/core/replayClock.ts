import type { PlaybackFrame } from './replay';

/** Frame indices are signed. Times are in seconds on the gameplay clock. */
export interface ReplayClock {
  readonly frames?: readonly PlaybackFrame[];
  readonly fps: number;
  readonly anchored: boolean;
  timeAt(index: number): number;
  /** First frame after index at which the interpolated frame duration can change. */
  nextAnchor(index: number): number;
  frameAtOrAfter(time: number): number;
}

/** Index the original updates, including ties and silent frames. A recording
 * ends at its last real update. It has no artificial head or tail samples. */
export function recordedClock(frames: readonly PlaybackFrame[]): ReplayClock {
  return {
    frames, anchored: true, fps: 0,
    timeAt: (i) => frames[i]?.time ?? (i < 0 ? -Infinity : Infinity),
    nextAnchor: (i) => i + 1,
    frameAtOrAfter(time) {
      let lo = 0, hi = frames.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (frames[mid].time < time) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    },
  };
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
