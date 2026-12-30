import type { PlaybackInput, PlaybackSettings, ReplayData } from '../../src/core/replay';

export const settings: PlaybackSettings = {
  audio_offset_sec: 0, display_offset_sec: 0, judge_offset_sec: 0, touch_panel_offset_sec: 0,
  input_timestamp_judge: true, judge_mode: 'modern', mirror: 'off', rotation: 0,
  slide_skipping: true, subdivide_slide_judge_grade: false, button_ring_for_touch: false,
};

/** Synthetic device events on a known frame clock. A null press is undated. */
export type Contact = [number, number, 0 | 1 | 2, (number | null)?];

export function recording(contacts: Contact[], overrides: Partial<PlaybackSettings> = {}, fps = 100, seconds = 7): ReplayData {
  const lead = Math.max(1, -Math.min(...contacts.map(([time]) => time)) + 0.5);
  const zero = Math.ceil(lead * fps);
  const frames = Array.from({ length: zero + Math.ceil(seconds * fps) + 1 },
    (_, i) => ({ time: (i - zero) / fps, delta: 1 / fps }));
  const records = contacts.map(([time, input_id, state, click = time]): PlaybackInput => ({
    frame_index: zero + Math.round(time * fps), input_id, state, press_time: state === 1 ? click : null,
  }));
  return { playback_record: { version: 1, settings: { ...settings, ...overrides }, frames, records } };
}
