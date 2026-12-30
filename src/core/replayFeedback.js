import animations from './generated/effects.json' with { type: 'json' };
import { drawBurst, inSpan } from './effects.js';
import { lanePoint } from './geometry.js';
import { sensorId } from './replay';
import { upperBound } from './timeline.js';

// MajdataPlay JudgeAreas.fbx collider outlines in Init.unity. Apply the root
// scale (0.021432761), child scale (100) and 100 px/unit, then rotate to lane 1.
export const sensorPolygons = {
  A: [
    52.9, -341.4, 79.7, -527.9, 124.4, -518.2, 210.7, -490.6, 286.9, -450.7, 318.2, -428.5,
    204.3, -278.8, 154.6, -279, 139.2, -285.5, 123.8, -292, 105.3, -299.7, 86.8, -307.4,
  ],
  B: [
    59.1, -279, 109.5, -258.2, 154.8, -239.5, 154.2, -160.7, 140.7, -147.2, 129.7, -136.2,
    55.6, -136.5, 39, -153.1, 21.7, -170.4, 5.1, -187, 4.7, -224.6, 52.8, -272.6,
  ],
  C: [103.3, -42.9, 103.3, 42.7, 42.9, 102.9, 6.4, 102.9, 6.4, -102.8, 42.9, -102.8],
  D: [
    -56.2, -443.1, -68.8, -529.8, -0.1, -534.1, 67.7, -530.5,
    56.5, -443.1, 42.3, -350.6, 0, -392.2, -42.7, -350.5,
  ],
  E: [0, -235.5, -71.8, -307.3, 0, -379.1, 71.8, -307.3],
};

const sensors = [];
for (const area of Object.keys(sensorPolygons)) {
  // IORecorder merges the two physical halves C1/C2 into input 16.
  const count = area === 'C' ? 2 : 8;
  for (let i = 0; i < count; i++) {
    sensors.push({ id: sensorId(area, i + 1), area, rotation: i * 2 * Math.PI / count });
  }
}
const buttonPoints = Array.from({ length: 8 }, (_, i) => lanePoint(i + 1, 511));

// NoteEffectManager defaults to Outer_Only. A successful tap or A touch cancels
// that lane's feedback and suppresses new flashes for the next 416.6675 ms.
export function replayFeedback(replay, notes) {
  const lanes = Array.from({ length: 8 }, (_, i) => ({ point: lanePoint(i + 1), hits: [], presses: [] }));
  for (const n of notes) {
    if (n.kind === 'slide' || n.kind === 'touchHold' || (n.kind === 'touch' && n.area !== 'A')) continue;
    const { grade, time } = n.judgement;
    if (grade > 0 && grade < 14) lanes[n.lane - 1].hits.push(time);
  }
  for (const lane of lanes) lane.hits.sort((a, b) => a - b);
  for (const { state, heldOnly, inputId, time } of replay.events) {
    const index = inputId < 128 ? inputId : inputId - 128;
    if (state && !heldOnly && index < 8) lanes[index].presses.push(time);
  }
  return { lanes, presses: replay.presses };
}

const identity = (time) => time;

export function drawReplayInputs(board, feedback, time) {
  for (const { point, hits, presses } of feedback.lanes) {
    const start = presses[upperBound(presses, time, identity) - 1];
    if (start == null) continue;
    const frame = (time - start) * animations.fps;
    if (frame >= animations.feedback.length) continue;
    const hit = hits[upperBound(hits, time, identity) - 1];
    if (hit == null || start - hit >= 0.4166675) drawBurst(board.effects, animations.feedback, frame, point);
  }
  // DummyTouchPanelRenderer's Brightness style at the default 20% opacity.
  for (const { id, area, rotation } of sensors) {
    const alpha = inSpan(feedback.presses[id], time) ? 0.4 : 0.1;
    board.sensors.draw(area, 0, 0, rotation, 1, 1, alpha, 0x000000);
  }
  for (let i = 0; i < buttonPoints.length; i++) {
    if (!inSpan(feedback.presses[128 + i], time)) continue;
    const { x, y } = buttonPoints[i];
    board.buttons.draw('circlemiss', x, y, 0, 0.28, 0.28, 1, 0xffcf60);
    board.buttons.draw('circlemiss', x, y, 0, 0.09, 0.09, 1, 0xffffff);
  }
}
