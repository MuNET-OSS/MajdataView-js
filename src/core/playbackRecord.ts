/** The wire format shared by both score submission routes and GET /maiscore/{id}/record. */
export interface PlaybackFrame {
  /** ThisFrameSec on the music clock, including negative lead-in. */
  time: number;
  /** MajTimeline.DeltaTime, which is independent of the music clock. */
  delta: number;
}

export interface PlaybackInput {
  frame_index: number;
  input_id: number;
  /** Release, click (including a repeat while held), or held without a click. */
  state: 0 | 1 | 2;
  /** Mapped music time. Missing or null means the game fell back to the frame. */
  press_time?: number | null;
}

export interface PlaybackRandomMap {
  point_index: number;
  areas: readonly number[];
}

export interface PlaybackSettings {
  /** Applied player, cache and analysis offset. Does not include the chart's &first. */
  audio_offset_sec: number;
  display_offset_sec: number;
  /** The actual NoteDrop offset, already including the display compensation. */
  judge_offset_sec: number;
  touch_panel_offset_sec: number;
  input_timestamp_judge: boolean;
  judge_mode: 'modern' | 'classic';
  mirror: 'off' | 'lr' | 'ud';
  rotation: number;
  slide_skipping: boolean;
  subdivide_slide_judge_grade: boolean;
  button_ring_for_touch: boolean;
  continuous_slide_path?: boolean;
  random_maps?: readonly PlaybackRandomMap[] | null;
}

export interface PlaybackRecord {
  version: 1;
  settings: PlaybackSettings;
  frames: readonly PlaybackFrame[];
  records: readonly PlaybackInput[];
}

export interface ReplayData {
  play_record_id?: string;
  playback_record: PlaybackRecord;
}

export interface OnlinePlayRecord extends ReplayData {
  play_record_id: string;
}

const settingsKeys = new Set([
  'audio_offset_sec', 'display_offset_sec', 'judge_offset_sec', 'touch_panel_offset_sec',
  'input_timestamp_judge', 'judge_mode', 'mirror', 'rotation', 'slide_skipping',
  'subdivide_slide_judge_grade', 'button_ring_for_touch', 'continuous_slide_path', 'random_maps',
]);
const recordKeys = new Set(['version', 'settings', 'frames', 'records']);
const mapKeys = new Set(['point_index', 'areas']);
const frameKeys = new Set(['time', 'delta']);
const eventKeys = new Set(['frame_index', 'input_id', 'state', 'press_time']);

function validKeys(value: unknown, keys: ReadonlySet<string>) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.has(key));
}

function seconds(value: number) {
  if (!Number.isFinite(value) || Math.abs(Math.fround(value)) > 86400) throw Error('回放时间超出范围');
  return Math.fround(value);
}

function readMaps(maps: readonly PlaybackRandomMap[]) {
  if (!Array.isArray(maps) || !maps.length || maps.length > 16384) throw Error('回放随机排键数量无效');
  let previous = -1;
  return Array.from(maps, (map: PlaybackRandomMap) => {
    if (!validKeys(map, mapKeys) || !Number.isInteger(map.point_index) || map.point_index <= previous
        || map.point_index > 2147483647 || (previous < 0 && map.point_index !== 0)
        || !Array.isArray(map.areas) || map.areas.length !== 33 || map.areas[16] !== 16) {
      throw Error('回放随机排键格式错误');
    }
    for (const start of [0, 8, 17, 25]) {
      let seen = 0;
      for (let i = start; i < start + 8; i++) {
        const id = map.areas[i];
        if (!Number.isInteger(id) || id < start || id >= start + 8) throw Error('回放随机排键区域错误');
        seen |= 1 << (id - start);
      }
      if (seen !== 255) throw Error('回放随机排键有重复区域');
    }
    previous = map.point_index;
    return { point_index: previous, areas: [...map.areas] };
  });
}

function readSettings(s: PlaybackSettings): PlaybackSettings {
  if (!validKeys(s, settingsKeys) || (s.judge_mode !== 'modern' && s.judge_mode !== 'classic')
      || (s.mirror !== 'off' && s.mirror !== 'lr' && s.mirror !== 'ud')
      || !Number.isInteger(s.rotation) || s.rotation < 0 || s.rotation > 7
      || typeof s.input_timestamp_judge !== 'boolean' || typeof s.slide_skipping !== 'boolean'
      || typeof s.subdivide_slide_judge_grade !== 'boolean' || typeof s.button_ring_for_touch !== 'boolean'
      || (s.continuous_slide_path !== undefined && typeof s.continuous_slide_path !== 'boolean')) {
    throw Error('回放判定设置格式错误');
  }
  return {
    ...s,
    audio_offset_sec: seconds(s.audio_offset_sec),
    display_offset_sec: seconds(s.display_offset_sec),
    judge_offset_sec: seconds(s.judge_offset_sec),
    touch_panel_offset_sec: seconds(s.touch_panel_offset_sec),
    random_maps: s.random_maps == null ? undefined : readMaps(s.random_maps),
  };
}

/** Restore the exact binary32 operands from the SDK's round-trippable JSON decimals. */
export function readPlayback(data: ReplayData): PlaybackRecord {
  const record = data?.playback_record;
  if (!validKeys(record, recordKeys)) throw Error('回放缺少有效的 playback_record');
  if (record.version !== 1) throw Error('不支持此回放版本');
  if (!Array.isArray(record.frames) || !record.frames.length || record.frames.length > 262144
      || !Array.isArray(record.records) || record.records.length > 131072) throw Error('回放帧数或输入数量无效');
  const settings = readSettings(record.settings);
  let previousTime = -Infinity;
  const frames = Array.from(record.frames, (frame: PlaybackFrame, i) => {
    if (!validKeys(frame, frameKeys)) throw Error(`第 ${i + 1} 帧格式错误`);
    const time = seconds(frame.time), delta = seconds(frame.delta);
    if (time < previousTime || delta < 0) throw Error(`第 ${i + 1} 帧时钟错误`);
    previousTime = time;
    return { time, delta };
  });
  let previousIndex = 0;
  const records = Array.from(record.records, (event: PlaybackInput, i) => {
    const invalid = () => Error(`第 ${i + 1} 条回放输入格式错误`);
    if (!validKeys(event, eventKeys)) throw invalid();
    const { frame_index, input_id, state, press_time } = event;
    if (!Number.isInteger(frame_index) || frame_index < previousIndex || frame_index >= frames.length
        || !Number.isInteger(input_id) || input_id < 0 || (input_id > 32 && input_id < 128) || input_id > 135
        || (state !== 0 && state !== 1 && state !== 2) || (press_time != null && state !== 1)) throw invalid();
    previousIndex = frame_index;
    return { frame_index, input_id, state, press_time: press_time == null ? undefined : seconds(press_time) };
  });
  return { version: 1, settings, frames, records };
}
