import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { boxHandles, createTransformBox, hitTransformBox, transformBox, type TransformBox } from './createTransformBox';

const box: TransformBox = { x: 100, y: 100, width: 80, height: 40, angle: 0 };

it('anchors the opposite corner and scales axes independently, even with Shift', () => {
  expect(transformBox(box, 'se', { x: 140, y: 120 }, { x: 180, y: 120 }, true)).toEqual({ ...box, x: 120, width: 120 });
});

it('anchors a rotated corner in world space', () => {
  const rotated = { ...box, angle: Math.PI / 2 };
  const next = transformBox(rotated, 'se', { x: 80, y: 140 }, { x: 60, y: 180 });
  expect(next.width).toBeCloseTo(120);
  expect(next.height).toBeCloseTo(60);
  const anchor = boxHandles(next).find((handle) => handle.kind === 'nw')!.at;
  expect(anchor.x).toBeCloseTo(120);
  expect(anchor.y).toBeCloseTo(60);
});

it('clamps at both limits without mirroring and leaves the other midpoint axis unchanged', () => {
  expect(transformBox(box, 'e', { x: 140, y: 100 }, { x: -500, y: 900 }).width).toBe(1.6);
  const next = transformBox(box, 'e', { x: 140, y: 100 }, { x: 99999, y: 900 });
  expect(next.width).toBe(4000);
  expect(next.height).toBe(40);
  expect(next.y).toBe(100);
});

it('rotates around the centre and snaps the delta, including across the atan2 seam', () => {
  const point = (degrees: number) => ({
    x: 100 + 80 * Math.cos((degrees * Math.PI) / 180),
    y: 100 + 80 * Math.sin((degrees * Math.PI) / 180)
  });
  const next = transformBox(box, 'rotate', point(170), point(-168), true);
  expect(next.angle).toBeCloseTo(Math.PI / 12);
  expect(next.x).toBe(100);
  expect(next.y).toBe(100);
  expect(transformBox(box, 'rotate', point(0), point(22)).angle).toBeCloseTo((22 * Math.PI) / 180);
});

it('locks the smaller movement axis with Shift', () => {
  expect(transformBox(box, 'move', { x: 0, y: 0 }, { x: 30, y: 4 }, true)).toEqual({ ...box, x: 130 });
});

it('hits knob before corners, corners before midpoints, then body before empty', () => {
  const tiny = { ...box, width: 2, height: 2 };
  expect(hitTransformBox(tiny, { x: 100, y: -181 }, 0.1)).toBe('rotate');
  const narrow = { ...box, width: 24 };
  expect(hitTransformBox(narrow, { x: 94, y: 80 })).toBe('nw');
  expect(hitTransformBox(box, { x: 100, y: 80 })).toBe('n');
  expect(hitTransformBox(box, { x: 100, y: 100 })).toBe('move');
  expect(hitTransformBox(box, { x: 0, y: 0 })).toBeUndefined();
});

it('keeps knob distance and hit radii in screen pixels and suppresses short edge midpoints', () => {
  expect(boxHandles(box, 2)[0]!.at.y).toBe(66);
  expect(hitTransformBox(box, { x: 145, y: 120 }, 1)).toBe('se');
  expect(hitTransformBox(box, { x: 145, y: 120 }, 2)).toBeUndefined();
  expect(boxHandles({ ...box, width: 23 }).some((handle) => handle.kind === 'n')).toBe(false);
  expect(boxHandles({ ...box, width: 24 }).some((handle) => handle.kind === 'n')).toBe(true);
});

it('previews from the snapshot, ignores other pointers, commits once and cancels without saving', () => {
  const onCommit = vi.fn();
  const { api, dispose } = createRoot((dispose) => ({ api: createTransformBox({ initial: box, onCommit }), dispose }));
  api.begin(1, 'move', { x: 0, y: 0 });
  expect(api.begin(2, 'move', { x: 0, y: 0 })).toBe(false);
  api.move(2, { x: 99, y: 99 });
  api.end(2);
  api.move(1, { x: 10, y: 0 });
  api.move(1, { x: 20, y: 0 });
  flush();
  expect(api.box().x).toBe(120);
  expect(onCommit).not.toHaveBeenCalled();
  api.end(1);
  api.end(1);
  expect(onCommit).toHaveBeenCalledExactlyOnceWith({ ...box, x: 120 }, box);
  api.begin(3, 'move', { x: 0, y: 0 });
  api.move(3, { x: 100, y: 100 });
  api.cancel();
  api.cancel();
  api.end(3);
  flush();
  expect(api.box().x).toBe(120);
  expect(onCommit).toHaveBeenCalledTimes(1);
  api.begin(4, 'move', { x: 0, y: 0 });
  api.end(4);
  expect(onCommit).toHaveBeenCalledTimes(1);
  dispose();
});
