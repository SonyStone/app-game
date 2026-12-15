import { afterEach, expect, it, vi } from 'vitest';
import { createHoldToSnap } from './createHoldToSnap';
import { adjustShape, recognise } from './recognise';

const line = Array.from({ length: 41 }, (_, i) => ({ x: i * 4, y: Math.sin(i) * 1.5 }));
const loop = Array.from({ length: 81 }, (_, i) => ({
  x: 100 + 70 * Math.cos((i * Math.PI) / 40),
  y: 100 + 50 * Math.sin((i * Math.PI) / 40)
}));

afterEach(() => vi.useRealTimers());

it('recognises wobbly lines and ellipses, rejects dots, open loops, backtracking and scribbles', () => {
  expect(recognise(line)?.kind).toBe('line');
  expect(recognise(loop)?.kind).toBe('ellipse');
  expect(
    recognise([
      { x: 0, y: 0 },
      { x: 10, y: 0 }
    ])
  ).toBeUndefined();
  expect(recognise(loop.slice(0, 50))).toBeUndefined();
  expect(recognise([...line, ...line.toReversed()])).toBeUndefined();
  expect(
    recognise(Array.from({ length: 80 }, (_, i) => ({ x: i * 5, y: (i % 7) * 40 - (i % 3) * 25 })))
  ).toBeUndefined();
});

it('times rest from a fixed anchor; tolerated jitter does not restart the hold', () => {
  vi.useFakeTimers();
  const fit = vi.fn(recognise);
  const pad = createHoldToSnap({ recognise: fit });
  pad.begin(line[0]!);
  line.slice(1).forEach(pad.move);
  vi.advanceTimersByTime(300);
  pad.move({ x: 162, y: line.at(-1)!.y });
  vi.advanceTimersByTime(199);
  expect(pad.shape).toBeUndefined();
  vi.advanceTimersByTime(1);
  expect(pad.shape?.kind).toBe('line');
  expect(fit).toHaveBeenCalledTimes(1);
  pad.move({ x: 0, y: 200 });
  expect(pad.shape?.kind === 'line' && pad.shape.end.x).toBeCloseTo(0);
  expect(pad.shape?.kind === 'line' && pad.shape.end.y).toBeCloseTo(200);
  pad.end();
  pad.move({ x: 400, y: 400 });
  expect(pad.shape?.kind === 'line' && pad.shape.end.x).toBeCloseTo(0);
  expect(pad.shape?.kind === 'line' && pad.shape.end.y).toBeCloseTo(200);
});

it('restarts after cumulative movement outside tolerance and cancels on end, cancel and dispose', () => {
  vi.useFakeTimers();
  const fit = vi.fn(recognise);
  const changed = vi.fn();
  const pad = createHoldToSnap({ recognise: fit, holdMs: 100, tolerance: 4, onChange: changed });
  pad.begin({ x: 0, y: 0 });
  vi.advanceTimersByTime(80);
  pad.move({ x: 3, y: 0 });
  pad.move({ x: 6, y: 0 });
  vi.advanceTimersByTime(99);
  expect(fit).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(fit).toHaveBeenCalledTimes(1);
  for (const finish of [pad.end, pad.cancel, pad.dispose]) {
    pad.begin({ x: 0, y: 0 });
    finish();
    vi.advanceTimersByTime(200);
  }
  expect(fit).toHaveBeenCalledTimes(1);
  changed.mockClear();
  pad.dispose();
  pad.begin({ x: 0, y: 0 });
  pad.end();
  pad.cancel();
  pad.constrain(true);
  expect(changed).not.toHaveBeenCalled();
});

it('constrains from the original base and restores ellipse proportions', () => {
  vi.useFakeTimers();
  const pad = createHoldToSnap({ recognise });
  pad.begin(loop[0]!);
  loop.slice(1).forEach(pad.move);
  vi.advanceTimersByTime(500);
  pad.constrain(true);
  expect(pad.shape).toMatchObject({ rx: 60, ry: 60 });
  pad.constrain(false);
  expect(pad.shape).toMatchObject({ rx: 70, ry: 50 });
  const base = { kind: 'line', start: { x: 0, y: 0 }, end: { x: 100, y: 0 } } as const;
  const shape = adjustShape(base, base.end, { x: 100, y: 20 }, true);
  expect(shape).toMatchObject({ end: { y: Math.hypot(100, 20) * Math.sin(Math.PI / 12) } });
});
