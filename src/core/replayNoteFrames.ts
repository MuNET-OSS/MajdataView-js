import { firstSample, type ReplayEvent, type ReplayInputs } from './replay';
import type { ReplayClock } from './replayClock';
import { replayAppearance } from './timeline.js';

/** The final held state and the consumable press edges of one Game update. */
export class NoteFrame {
  readonly down = new Uint8Array(256);
  private readonly previous = new Uint8Array(8);
  private readonly clicks = new Map<number, { events: ReplayEvent[]; cursor: number }>();
  private event = 0;
  index = 0;
  time = 0;
  skipped = 0;
  delta = 0;
  next = Infinity;

  private readonly inputs: ReplayInputs;
  private readonly clock: ReplayClock;

  constructor(inputs: ReplayInputs, clock: ReplayClock) {
    this.inputs = inputs;
    this.clock = clock;
  }

  advance(time: number, index = this.clock.frameAtOrAfter(time)) {
    const frames = this.inputs.frames;
    this.delta = frames ? frames[index].delta
      : f32(this.clock.anchored ? time - this.clock.timeAt(index - 1) : 1 / this.clock.fps);
    this.skipped = frames ? 0 : index - this.index - 1;
    for (let i = 0; i < 8; i++) this.previous[i] = this.down[i];
    this.index = index;
    this.time = time;
    this.next = Infinity;
    this.clicks.clear();
    const { events } = this.inputs;
    while (this.event < events.length) {
      const e = events[this.event];
      const at = e.frameIndex ?? this.clock.frameAtOrAfter(e.time);
      if (at > index) {
        this.next = this.clock.timeAt(at);
        break;
      }
      this.event++;
      this.down[e.inputId] = e.state;
      if (!e.state || e.heldOnly || at < index) continue;
      let queue = this.clicks.get(e.inputId);
      if (!queue) {
        queue = { events: [], cursor: 0 };
        this.clicks.set(e.inputId, queue);
      }
      queue.events.push(e);
    }
  }

  // ButtonRingForTouch merges held states on the outer ring for this
  // update only. The previous-frame sensor status remains unmerged.
  sensorDown(id: number) {
    return !!this.down[id] || (id < 8 && !!this.inputs.settings?.button_ring_for_touch && !!this.down[128 + id]);
  }

  wasSensorDown(id: number) {
    return !!this.previous[id];
  }

  click(id: number, from = -Infinity, to = Infinity) {
    const queue = this.clicks.get(id);
    const offset = id < 128 ? this.inputs.settings?.touch_panel_offset_sec ?? 0 : 0;
    while (queue && queue.cursor < queue.events.length) {
      const e = queue.events[queue.cursor++];
      const mapped = this.inputs.frames ? e.pressTime : e.pressTime ?? e.time;
      // TryGetClickJudgeTime only runs the extra window check when mapping
      // succeeds. The receiving frame has already passed the note's check.
      if (this.inputs.inputTimestampJudge === false || mapped === undefined) return f32(f32(this.time) - offset);
      const at = f32(f32(mapped) - offset);
      if (at >= from && at <= to) return at;
    }
  }

  wake(time = this.clock.timeAt(this.index + 1)) {
    if (!this.inputs.frames && time > this.time && time < this.next) this.next = time;
  }
}

type TimedNote = { kind: string; time: number; speed?: number };
type Visit = (frame: NoteFrame) => boolean;
const f32 = Math.fround;
const poolOf: Record<string, number> = { tap: 0, star: 0, hold: 1, touch: 2, touchHold: 3 };

// Game adds DeltaTime to a float each released body frame. Within a binary
// exponent the rounded increment is constant, so we can skip the rest of
// that interval in one operation without moving a 5%, 33% or 67% boundary.
export function addReleaseFrames(seconds: number, step: number, count: number) {
  while (count > 0) {
    seconds = f32(seconds + step);
    count--;
    const increment = f32(seconds + step) - seconds;
    if (!increment) break;
    const boundary = 2 ** (Math.floor(Math.log2(seconds)) + 1);
    const skip = Math.min(count, Math.floor((boundary - seconds) / increment));
    seconds += increment * skip;
    count -= skip;
  }
  return seconds;
}

/** GamePlayManager updates the active slots before admitting new notes. A
 * completed slot is the next one rented, so members of a Touch group can
 * be visited in a different order from the chart. Jump over idle frames. */
export function sampleNoteFrames<T extends TimedNote>(
  notes: T[], inputs: ReplayInputs, clock: ReplayClock, create: (note: T) => Visit,
) {
  if (!notes.length) return;
  // NoteManager.OnPreUpdate order, with the desktop defaults when omitted.
  const limits = inputs.settings?.pool_capacities ?? [96, 96, 64, 64];
  const pools = limits.map((capacity) => ({
    capacity, cursor: 0, free: [] as number[], slots: [] as (Visit | undefined)[],
    pending: [] as { appear: number; spawn: number; visit: Visit }[],
  }));
  const frame = new NoteFrame(inputs, clock);
  const start = inputs.frames?.[0].time ?? firstSample(notes[0].time - 2, clock, (at) => at > notes[0].time - 2);
  for (const n of notes) {
    const appear = replayAppearance(n);
    const spawn = appear < start ? start : firstSample(appear - 0.15, clock, (at) => f32(at - appear) > f32(-0.15));
    pools[poolOf[n.kind]].pending.push({ appear, spawn, visit: create(n) });
  }
  for (const pool of pools) pool.pending.sort((a, b) => a.appear - b.appear);
  frame.next = start;
  let remaining = notes.length;
  // A real frame can carry a zero music-time increment and a nonzero
  // hold delta. Never merge it with another update or synthesize the tail.
  let recordedIndex = 0;
  while (remaining && Number.isFinite(frame.next)) {
    frame.advance(frame.next, inputs.frames ? recordedIndex++ : undefined);
    for (const { slots, free } of pools) {
      for (let i = 0; i < slots.length; i++) {
        if (!slots[i]?.(frame)) continue;
        remaining--;
        slots[i] = undefined;
        free.push(i);
      }
    }
    for (const pool of pools) {
      const { pending, slots, free, capacity } = pool;
      while (pool.cursor < pending.length && (free.length || slots.length < capacity)) {
        const { spawn, visit } = pending[pool.cursor];
        if (spawn > frame.time) {
          frame.wake(spawn);
          break;
        }
        slots[free.pop() ?? slots.length] = visit;
        pool.cursor++;
        frame.wake();
      }
    }
    if (inputs.frames) frame.next = inputs.frames[recordedIndex]?.time ?? Infinity;
  }
  if (remaining) throw Error('回放结束时仍有未结算的音符');
}
