import { describe, expect, it, vi } from 'vitest';
import frames from '../fixtures/animation/game-slides.json';
import { Board } from '../../src/core/renderer.js';
import { compileChart } from '../../src/core/simai.js';
import { indexReplay, type ReplayEvent } from '../../src/core/replay';
import { withAutoplay, withReplay } from '../../src/core/replayChart';
import { displayIndex } from '../../src/core/timeline.js';
import { sprites } from '../../skin/atlas.json';

vi.mock('pixi.js', () => ({}));

// Unity 6000.3.17f1, Game 72f365c26. GameplayRig.Step(frame / fps) with
// the real NoteLoader, Tap_01, ExtendSlide, Slide_Wifi and SlideOK prefabs.
// Each list stores [first frame of a new visible count, count], starting
// from zero. Guide poses are [frame, x, y, rotation] in View units.
function changes(counts: number[]) {
  return counts.flatMap((n, i) => n === (counts[i - 1] ?? 0) ? [] : [[i, n]]);
}

function layer() {
  return {
    count: 0, x: 0, y: 0, angle: 0,
    draw(_key: string, x: number, y: number, angle = 0, sx = 1, sy = sx, alpha = 1) {
      if (alpha <= 1e-6 || Math.abs(sx) <= 1e-6 || Math.abs(sy) <= 1e-6) return;
      this.count++;
      if (this.count > 1) return;
      this.x = x;
      this.y = y;
      this.angle = angle;
    },
  };
}

function slidePresses(fps: number) {
  const events: ReplayEvent[] = [{ time: 1, inputId: 128, state: 1 }];
  for (const [i, inputId] of [0, 8, 16, 12, 4].entries()) {
    const frame = Math.floor(fps * (1.5 + i * 0.2));
    events.push({ inputId, time: frame / fps, state: 1 }, { inputId, time: (frame + fps / 10) / fps, state: 0 });
  }
  return events;
}

function visibleBars(chart: ReturnType<typeof compileChart>, time: number) {
  const note = chart.notes.find(n => n.kind === 'slide')!;
  const target = { chart, skin: sprites, trails: layer(), stars: layer(), slideOk: layer() };
  Board.prototype.slide.call(target, note, time, 10);
  return target.trails.count;
}

describe('Chart preview slide erasure', () => {
  const compile = (token: string) => compileChart({ inote_1: '(172){1},,{8}' + token + ',' }, 0);

  it.each(['1-5', '1-5b', '2^4', '1>6', '1<6', '1v1', '1V75', '1s5', '1z5', '1p5', '1q6', '1pp4', '1qq6', '1Q892K8'])(
    'clears one arrow per guide pose on %s, including after seeking back', token => {
      const preview = withAutoplay(compile(token + '[8:28]'), 60, 'guide');
      const note = preview.notes.find(n => n.kind === 'slide')!;
      const count = note.slidePath.bars.length;
      const step = (note.end - note.travel) / (count + 1);
      expect(visibleBars(preview, note.end)).toBe(0);
      for (let i = count; i >= 0; i--) {
        expect(visibleBars(preview, note.travel + (i + 0.25) * step)).toBe(count - i);
      }
    },
  );

  it('skips the joint even when a connection shares the predefined V table', () => {
    const preview = withAutoplay(compile('1-7-5[8:28]'), 60, 'guide');
    const note = preview.notes.find(n => n.kind === 'slide')!;
    const at = (i: number) => note.travel + (note.end - note.travel) * (i + 0.25) / 29;
    expect([13, 14, 15, 16, 28].map(i => visibleBars(preview, at(i)))).toEqual([14, 13, 13, 12, 0]);
  });

  it.each([60, 120, 240])('clears the inner loop and rim in step with the guide at %i Hz', fps => {
    const raw = compile('1bp8<2b[8:28]');
    const game = withAutoplay(raw, fps);
    const preview = withAutoplay(raw, fps, 'guide');
    const note = preview.notes.find(n => n.kind === 'slide')!;
    const at = (p: number) => Math.ceil((note.travel + (note.end - note.travel) * p) * fps) / fps;
    expect(note.slidePath.bars).toHaveLength(84);
    expect(note.slidePath.stars).toHaveLength(87);
    // The 16 sensor areas include runs of three arrows and runs of eight.
    // Half the areas only cover 27 arrows. Half the guide covers 42.
    expect(visibleBars(game, at(0.5))).toBe(84 - 27);
    expect([0, 0.25, 0.5, 0.75, 1, 0.5, 0.25].map(p => visibleBars(preview, at(p))))
      .toEqual([84, 63, 42, 21, 0, 42, 63]);
    expect(preview.notes.map(n => n.judgement)).toEqual(game.notes.map(n => n.judgement));
    // Pose 38 is the joint, not an extra arrow. Check both sides of it.
    const pose = (i: number) => note.travel + (note.end - note.travel) * (i + 0.25) / 86;
    expect([36, 37, 38, 39].map(i => visibleBars(preview, pose(i)))).toEqual([48, 47, 47, 46]);
  });

  it.each([['1p8<2', 84], ['1-5', 19]] as const)('keeps the %s replay on its own sensor events', (token, bars) => {
    const raw = compile(token + '[8:28]');
    const empty = withReplay(raw, indexReplay([], 120));
    const touched = withReplay(raw, indexReplay([
      { time: 3.2, inputId: 0, state: 1 }, { time: 3.3, inputId: 0, state: 0 },
    ], 120));
    expect(visibleBars(empty, 6)).toBe(bars);
    expect(visibleBars(touched, 6)).toBe(bars - 4);
    expect(visibleBars(touched, 3.1)).toBe(bars);
  });

  it.each(['1w5[8:28]', '1w5b[8:28]', '1w5m[8:28]', '1-5m[8:28]', '1p8<2[8:28]m', '1-5[0##0]', '1p8<2[0##0]'])(
    'preserves Game events on WiFi, mines and zero duration slides: %s', token => {
      const raw = compile(token);
      const game = withAutoplay(raw), preview = withAutoplay(raw, 60, 'guide');
      for (const time of [2.85, 3, 4.5, 5.6, 7.5, 8]) {
        expect(visibleBars(preview, time)).toBe(visibleBars(game, time));
      }
    },
  );
});

describe('Game Play Mode frame traces', () => {
  it.each(frames)('$token at $fps Hz ($mode)', (ref) => {
    const { token, fps, mode } = ref;
    const raw = compileChart({ first: 1, inote_1: '(120){4}' + token + ',' }, 0);
    const chart = mode === 'auto' ? withAutoplay(raw, fps)
      : withReplay(raw, indexReplay(mode === 'io' ? slidePresses(fps) : [], fps));
    const n = chart.notes.find((note) => note.kind === 'slide')!;
    const star = chart.notes.find((note) => note.kind === 'star');
    const settings = { NoteSpeed: 75, TouchSpeed: 75 };
    const target = {
      chart, settings, skin: sprites, notes: layer(), stars: layer(), slideOk: layer(),
      trails: layer(), lines: layer(), effects: layer(), judges: layer(),
    };
    const entry = star && displayIndex([star], settings)[0];
    expect(n.judgement.time).toBe(ref.end / fps);
    const head = [], bars = [], guide = [], result = [];
    for (let frame = 0; frame < ref.frames; frame++) {
      const time = frame / fps;
      target.notes.count = target.stars.count = target.trails.count = target.slideOk.count = 0;
      Board.prototype.slide.call(target, n, time, 10);
      if (star) Board.prototype.laneNote.call(target, star, time, 10, entry);
      head.push(target.notes.count);
      guide.push(target.stars.count);
      bars.push(target.trails.count);
      result.push(target.slideOk.count);
      for (const [f, x, y, a] of ref.poses) {
        if (frame !== f) continue;
        const p = target.stars, delta = p.angle - a;
        expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(0.001);
        expect(Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta)))).toBeLessThan(0.000002);
      }
    }
    expect(changes(head)).toEqual(ref.head);
    expect(changes(guide)).toEqual(ref.guide);
    expect(changes(bars)).toEqual(ref.bars);
    expect(changes(result)).toEqual(ref.result);
  });
});
