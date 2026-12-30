import { Container, Texture, type Mesh } from 'pixi.js';
import { expect, it, vi } from 'vitest';
import { lanePoint, sensorPoint } from '../../src/core/geometry.js';
import { Board } from '../../src/core/renderer.js';
import { decodeReplay, indexReplay } from '../../src/core/replay';
import { drawReplayInputs, replayFeedback } from '../../src/core/replayFeedback.js';
import { recording } from './recording';

const layers = () => ({
  effects: { draw: vi.fn(), skin: { feedback_circle: true } },
  sensors: { draw: vi.fn() }, buttons: { draw: vi.fn() },
});

function sample(track: ReturnType<typeof replayFeedback>, time: number) {
  const board = layers();
  drawReplayInputs(board, track, time);
  return {
    flashes: board.effects.draw.mock.calls.map(([key]) => key),
    dark: board.sensors.draw.mock.calls.filter((call) => call[6] === 0.4).map(([area]) => area),
    rings: board.buttons.draw.mock.calls.length,
  };
}

it('flashes an input on a missed note and reconstructs a held button after a seek', () => {
  const replay = indexReplay([
    { inputId: 128, state: 1, time: -0.5 },
    { inputId: 128, state: 0, time: 1 },
    { inputId: 136, state: 1, time: 0 },
  ]);
  const board = layers();
  const track = replayFeedback(replay, []);
  drawReplayInputs(board, track, 1);
  expect(board.effects.draw).not.toHaveBeenCalled();
  expect(board.buttons.draw).not.toHaveBeenCalled();
  drawReplayInputs(board, track, -0.5 + 7 / 60);
  const p = lanePoint(1);
  expect(board.effects.draw.mock.calls[0].slice(0, 3)).toEqual(['feedback_circle', p.x, p.y]);
  expect(board.effects.draw.mock.calls[0][4]).toBeCloseTo(0.35);
  board.buttons.draw.mockClear();
  drawReplayInputs(board, track, 0.9);
  expect(board.buttons.draw).toHaveBeenCalledTimes(2);
  expect(board.buttons.draw.mock.calls[1].slice(1, 3)).toEqual(Object.values(lanePoint(1, 511)));
  expect(board.sensors.draw.mock.calls.every((call) => call[6] === 0.1)).toBe(true);
});

it('reserves yellow and white rings for the eight outer buttons, ignoring cabinet keys', () => {
  const replay = indexReplay(Array.from({ length: 256 }, (_, inputId) => ({ inputId, state: 1, time: 0 })));
  const board = layers();
  drawReplayInputs(board, replayFeedback(replay, []), 2);
  expect(board.effects.draw).not.toHaveBeenCalled();
  const rings = board.buttons.draw.mock.calls;
  expect(rings).toHaveLength(16);
  for (let i = 0; i < 8; i++) {
    const { x, y } = lanePoint(i + 1, 511);
    expect(rings[2 * i]).toEqual(['circlemiss', x, y, 0, 0.28, 0.28, 1, 0xffcf60]);
    expect(rings[2 * i + 1]).toEqual(['circlemiss', x, y, 0, 0.09, 0.09, 1, 0xffffff]);
  }
  expect(board.sensors.draw).toHaveBeenCalledTimes(34);
  expect(board.sensors.draw.mock.calls.every((call) => call[6] === 0.4 && call[7] === 0)).toBe(true);
});

it('suppresses outer flashes on successful hits without hiding physical contacts', () => {
  const replay = indexReplay([
    { inputId: 0, state: 1, time: 0.9 },
    { inputId: 16, state: 1, time: 0.9 },
    { inputId: 128, state: 1, time: 1.4 },
    { inputId: 0, state: 0, time: 1.41 },
    { inputId: 0, state: 1, time: 1.42 },
  ]);
  const track = replayFeedback(replay, [{ kind: 'touch', area: 'A', lane: 1, judgement: { time: 1, grade: 7 } }]);
  expect(sample(track, 0.99).flashes).toContain('feedback_circle');
  expect(sample(track, 1)).toEqual({ flashes: [], dark: ['A', 'C', 'C'], rings: 0 });
  expect(sample(track, 1.41)).toEqual({ flashes: [], dark: ['C', 'C'], rings: 2 });
  expect(sample(track, 1.5).flashes).toContain('feedback_circle');
});

it('uses the published held state independently of press time and button mapping', () => {
  const replay = decodeReplay(recording([
    [0, 128, 2], [0.5, 0, 1, 0.25], [1, 0, 0], [1, 16, 2], [1.5, 128, 0], [2, 16, 0],
  ], { button_ring_for_touch: true }));
  const track = replayFeedback(replay, []);
  expect(sample(track, 0.25)).toEqual({ flashes: [], dark: [], rings: 2 });
  expect(sample(track, 0.5)).toMatchObject({ dark: ['A'], rings: 2 });
  expect(sample(track, 1)).toMatchObject({ dark: ['C', 'C'], rings: 2 });
  expect(sample(track, 2)).toMatchObject({ dark: [], rings: 0 });
  expect(sample(track, 1.5)).toMatchObject({ dark: ['C', 'C'], rings: 0 });
  expect(sample(track, -1)).toMatchObject({ dark: [], rings: 0 });
});

it('places all 33 recorded inputs on the board and clears both overlays outside replay', () => {
  // Exercise the real layer pools and triangulated meshes without a GPU.
  const root = new Container();
  const board = Object.assign(Object.create(Board.prototype), {
    root, skin: { circlemiss: Texture.WHITE }, layers: [], visible: [], slideResults: [],
    app: { render: vi.fn() }, base: { draw: vi.fn() }, effects: layers().effects, drawHanabi: vi.fn(),
  });
  const settings = { NoteSpeed: 75, TouchSpeed: 75 };
  const contacts = Array.from({ length: 33 }, (_, inputId) => [
    { inputId, state: 1 as const, time: inputId },
    { inputId, state: 0 as const, time: inputId + 1 },
  ]).flat();
  const replay = indexReplay([...contacts, { inputId: 128, state: 1, time: 0 }]);
  board.setChart({ notes: [], autoplayFrameRate: 60 }, settings);
  expect(root.children).toHaveLength(0);
  board.setChart({ notes: [], replay }, settings);
  board.render(-1);
  const meshes: Mesh[] = board.sensors.container.children;
  expect(meshes).toHaveLength(34);
  expect(new Set(meshes.map((m) => m.geometry)).size).toBe(5);
  const at = (point: { x: number; y: number }) => meshes.filter((m) => m.containsPoint(m.toLocal(point)));
  expect(at({ x: 0, y: 0 })).toHaveLength(0); // C1/C2 seam
  expect(at({ x: 0, y: -385 })).toHaveLength(0); // notch between D1 and E1
  for (let id = 32; id >= 0; id--) {
    board.render(id + 0.5);
    const active = meshes.filter((m) => m.alpha === 0.4);
    if (id === 16) {
      expect(active).toHaveLength(2);
      expect(at({ x: 50, y: 0 })).toEqual([active[0]]);
      expect(at({ x: -50, y: 0 })).toEqual([active[1]]);
    } else {
      const index = id > 16 ? id - 1 : id;
      const point = sensorPoint('ABDE'[Math.floor(index / 8)], index % 8 + 1);
      expect(active).toHaveLength(1);
      expect(at(point)).toEqual(active);
    }
  }
  expect(board.buttons.lastUsed).toBe(2);
  board.hideNotes = true;
  board.render(0.5);
  expect(meshes.every((m) => !m.visible)).toBe(true);
  expect(board.buttons.lastUsed).toBe(0);
  board.hideNotes = false;
  board.render(0.5);
  expect(meshes.every((m) => m.visible)).toBe(true);
  board.setChart({ notes: [], autoplayFrameRate: 60 }, settings);
  board.render(0.5);
  expect(meshes.every((m) => !m.visible)).toBe(true);
  expect(board.buttons.lastUsed).toBe(0);
  board.setChart({ notes: [], replay }, settings);
  board.render(0.5);
  expect(root.children).toEqual([board.sensors.container, board.buttons.container]);
  expect(board.sensors.container.children).toBe(meshes);
  const dispose = vi.spyOn(meshes[0].geometry, 'destroy');
  root.destroy({ children: true });
  expect(dispose).toHaveBeenCalledOnce();
});
