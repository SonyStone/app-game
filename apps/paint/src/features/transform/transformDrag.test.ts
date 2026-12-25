// @vitest-environment jsdom
import { ok } from 'neverthrow';
import { createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { applyAffine } from './affine';
import { boxMatrix, createTransform, type BoxState, type Quad } from './createTransform';
import { boxPoints, distortBox, moveBox, movePivot, rotateBox } from './transformDrag';
import type { TransformCommand } from './transformEdit';

const bounds = { left: 0, top: 0, right: 100, bottom: 50 };
const square: Quad = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 50 },
  { x: 0, y: 50 }
];
const distorted: BoxState & { corners: Quad } = {
  offset: { x: 0, y: 0 },
  scale: { x: 1, y: 1 },
  angle: 0,
  corners: square
};

it('moves one corner, an edge or the whole distorted box, and refuses to fold it', () => {
  expect(distortBox(distorted, { x: 1, y: 1 }, { x: 0, y: 0 }, { x: 10, y: 5 }).corners![2]).toEqual({ x: 110, y: 55 });
  expect(distortBox(distorted, { x: 0, y: -1 }, { x: 0, y: 0 }, { x: 0, y: -20 }).corners).toEqual([
    { x: 0, y: -20 },
    { x: 100, y: -20 },
    { x: 100, y: 50 },
    { x: 0, y: 50 }
  ]);
  expect(moveBox(distorted, { x: 0, y: 0 }, { x: 5, y: 5 }).corners![0]).toEqual({ x: 5, y: 5 });
  // Dragging the top-left corner past the opposite one would fold the quad.
  expect(distortBox(distorted, { x: -1, y: -1 }, { x: 0, y: 0 }, { x: 150, y: 80 })).toBe(distorted);

  const turned = rotateBox(bounds, distorted, { x: 150, y: 25 }, { x: 50, y: 125 }, false).corners!;
  expect(turned[0]!.x).toBeCloseTo(75);
  expect(turned[0]!.y).toBeCloseTo(-25);
  // Handles of a distorted box sit in perspective; its corners exactly where they were put.
  expect(boxPoints(bounds, distorted).corners).toEqual([...square]);
});

it('distorts the box by its corners, flips and turns them, and returns to the box when turned off', async () => {
  const run = vi.fn<Parameters<typeof createTransform>[0]['run']>(async (command) =>
    (command.command as { phase: string }).phase === 'begin'
      ? Object.assign(ok({ bounds }), { previewOpId: 1 })
      : ok(undefined)
  );
  const engineSession = {};
  const transform = createRoot(() =>
    createTransform({
      run,
      canStart: () => true,
      engineSession: () => engineSession,
      onReceipt: () => () => {},
      onError: () => {}
    })
  );
  await transform.start();
  flush();
  transform.setBox({ offset: { x: 10, y: 0 }, scale: { x: 1, y: 1 }, angle: 0 });
  transform.distort(true);
  flush();
  expect(transform.box().corners).toEqual([
    { x: 10, y: 0 },
    { x: 110, y: 0 },
    { x: 110, y: 50 },
    { x: 10, y: 50 }
  ]);

  transform.flip('x');
  flush();
  expect(transform.box().corners![0]).toEqual({ x: 110, y: 0 });
  transform.rotate();
  flush();
  // A quarter turn about the center (60, 25).
  expect(transform.box().corners![0]!.x).toBeCloseTo(85);
  expect(transform.box().corners![0]!.y).toBeCloseTo(75);

  transform.distort(false);
  flush();
  expect(transform.box()).toEqual({ offset: { x: 10, y: 0 }, scale: { x: 1, y: 1 }, angle: 0 });
  await vi.waitFor(() => expect(run.mock.calls.length).toBeGreaterThan(1));
  const update = run.mock.calls.map(([command]) => ({ ...command, command: command.command as TransformCommand }))
    .find(({ command }) => command.phase === 'update');
  expect(update?.previewOpId).toBe(1);
  expect(update?.command.phase === 'update' && update.command.matrix).toHaveLength(9);
});

it('moves the pivot without moving the pixels, then turns and scales about it', () => {
  const box: BoxState = { offset: { x: 30, y: 10 }, scale: { x: 2, y: 1 }, angle: 0.5 };
  const pinned = movePivot(bounds, box, { x: 40, y: 30 });
  const before = boxMatrix(bounds, box),
    after = boxMatrix(bounds, pinned);
  before.forEach((value, index) => expect(after[index]).toBeCloseTo(value));
  expect(boxPoints(bounds, pinned).pivot.x).toBeCloseTo(40);
  expect(boxPoints(bounds, pinned).pivot.y).toBeCloseTo(30);

  // Turning and resizing keep the pivot where it is on the canvas.
  for (const changed of [
    { ...pinned, angle: pinned.angle + 1 },
    { ...pinned, scale: { x: 3, y: 0.5 } }
  ]) {
    const point = applyAffine(boxMatrix(bounds, changed), pinned.pivot!);
    expect(point.x).toBeCloseTo(40);
    expect(point.y).toBeCloseTo(30);
  }
});

it('applies for a tap well beside the box, not for one near a handle, a drag or a cancelled contact', async () => {
  const session = {};
  const confirm = vi.fn();
  const transform = createRoot(() =>
    createTransform({
      run: vi.fn(async () => Object.assign(ok({ bounds }), { previewOpId: 1 })),
      canStart: () => true,
      onReceipt: () => () => {},
      engineSession: () => session,
      onError: () => {},
      // Zoomed out: a document pixel takes half a CSS pixel.
      scale: () => 0.5,
      confirm
    })
  );
  await transform.start();
  flush();
  const { run, move, end } = transform.canvasAction;
  const press = (from: { x: number; y: number }, to = from, cancelled = false) => {
    confirm.mockClear();
    run(from);
    move(to);
    end(cancelled);
    return confirm.mock.calls.length;
  };

  expect(press({ x: 250, y: 25 })).toBe(1);
  expect(press({ x: 250, y: 25 }, { x: 258, y: 25 })).toBe(1);
  expect(press({ x: 250, y: 25 }, { x: 290, y: 25 })).toBe(0);
  expect(press({ x: 250, y: 25 }, undefined, true)).toBe(0);
  // 30 CSS pixels above the box, where the handle that turns it is.
  expect(press({ x: 50, y: -60 })).toBe(0);
});
