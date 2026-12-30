import type { PlaybackInput, ReplayData } from '../src';

export const chart = '&title=MajView\n&first=2.5\n&inote_1=(120){4}1,2b,3,4,5h[2:1],,,Cf,1-5[2:1],,,,3w7[2:1],,,,Ch[2:1],,,8b,';

// Synthetic gameplay input. Lane 3 is early and lane 4 is missed.
const contacts = [
  [128, 2500, 2570], [129, 3000, 3080], [2, 3440, 3540],
  [132, 4500, 5480], [16, 6010, 6110],
  // Straight slide, A1 → B1 → C → B5 → A5.
  [128, 6500, 6600], [0, 7000, 7130], [8, 7180, 7320], [16, 7400, 7570],
  [12, 7630, 7780], [4, 7848, 7970],
  // WiFi, all three branches.
  [130, 8500, 8610], [2, 9000, 9120],
  [9, 9220, 9370], [10, 9220, 9370], [11, 9220, 9370],
  [8, 9530, 9680], [16, 9530, 9680], [12, 9530, 9680],
  [7, 9837, 9980], [6, 9837, 9980], [5, 9837, 9980],
  [16, 10500, 11470], [135, 12120, 12200],
];

// Build the frame sequence before handing the example to the real player.
// Contact times are milliseconds on this synthetic device, never on the wire.
export function recordContacts(contacts: number[][], end: number, rate = 120): ReplayData {
  const frames = Array.from({ length: end * rate + 1 }, (_, i) => ({ time: i / rate, delta: 1 / rate }));
  const records = contacts.flatMap(([input_id, start, stop]): PlaybackInput[] => [
    { frame_index: Math.ceil(start * rate / 1000), input_id, state: 1, press_time: start / 1000 },
    { frame_index: Math.ceil(stop * rate / 1000), input_id, state: 0 },
  ]).sort((a, b) => a.frame_index - b.frame_index);
  return { playback_record: {
    version: 1,
    settings: {
      audio_offset_sec: 0, display_offset_sec: 0, judge_offset_sec: 0, touch_panel_offset_sec: 0,
      input_timestamp_judge: true, judge_mode: 'modern', mirror: 'off', rotation: 0,
      slide_skipping: true, subdivide_slide_judge_grade: false, button_ring_for_touch: false,
    },
    frames, records,
  } };
}

export const replay = recordContacts(contacts, 13);
