import { expect, it } from 'vitest';
import { frameAt, type Panel } from '../board';
import { bandSelection, hit, insideRect, resizeAxis, resizeHandle } from './boardGeometry';

it('measures the grip from a shifted top band and passes through empty corners', () => {
  const panel: Panel = {
    id: 'floating',
    floating: true,
    at: { x: 0, y: 0 },
    parts: [
      { id: 'narrow', kind: 'action:undo', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } },
      { id: 'wide', kind: 'value:size', cell: { column: 0, row: 1 }, span: { columns: 6, rows: 1 } }
    ]
  };
  const frame = frameAt(36, panel, { x: 106, y: 114 });
  expect(frame.grip).toEqual({ left: 172, top: 100, width: 44, height: 14 });
  expect(hit([{ panel, frame }], { x: 110, y: 110 })).toBeUndefined();
  expect(hit([{ panel, frame }], { x: 186, y: 110 })?.entry.panel).toBe(panel);
  expect(hit([{ panel, frame }], { x: 186, y: 120 })?.part?.id).toBe('narrow');
  const empty = frameAt(36, { ...panel, parts: [] }, { x: 106, y: 114 });
  expect(empty.grip).toMatchObject({ left: empty.rect.left, width: empty.rect.width, top: empty.rect.top });
  expect(empty.regions).toEqual([empty.rect]);
});

it('tests the actual tile rectangle and leaves the middle of a small tile draggable', () => {
  const panel: Panel = {
    id: 'a',
    at: { x: 0, y: 0 },
    parts: [{ id: 'a', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
  };
  const frame = frameAt(32, panel, { x: 6, y: 6 });
  const handle = resizeHandle(frame.tiles.get('a')!, 32);
  expect(insideRect({ x: 20, y: 20 }, handle)).toBe(false);
  expect(insideRect({ x: 34, y: 34 }, handle)).toBe(true);
  expect([...bandSelection([{ panel, frame }], { left: 33.9, top: 10, width: 5, height: 1 })]).toEqual(['a']);
  expect([...bandSelection([{ panel, frame }], { left: 34, top: 10, width: 5, height: 1 })]).toEqual([]);
});

it('places resize handles on the inner edge for right/bottom walls and locks vertical axis for stretched strips', () => {
  const view = { width: 1280, height: 720 };
  const rightStretched = resizeHandle({ left: 1062, top: 258, width: 212, height: 456 }, 36, view, true);
  expect(rightStretched.dirX).toBe(-1);
  expect(rightStretched.dirY).toBe(0);
  expect(rightStretched.left + rightStretched.width / 2).toBe(1062);
  expect(rightStretched.top + rightStretched.height / 2).toBe(258 + 228);

  const bottomRight = resizeHandle({ left: 1134, top: 646, width: 140, height: 68 }, 36, view, false);
  expect(bottomRight.dirX).toBe(-1);
  expect(bottomRight.dirY).toBe(-1);
  expect(bottomRight.left + bottomRight.width / 2).toBe(1134);
  expect(bottomRight.top + bottomRight.height / 2).toBe(646);
  expect(resizeAxis(bottomRight)).toBe('nwse');
});

it('flips handles inward when near right or bottom edges and keeps every handle inside the viewport', () => {
  const view = { width: 1280, height: 720 };
  const pitch = 36;

  // One column inset from right wall and one row above bottom wall: right/bottom room < 2*pitch -> flip inward.
  const nearCorner = resizeHandle({ left: 1170, top: 610, width: 68, height: 68 }, pitch, view);
  expect(nearCorner.dirX).toBe(-1);
  expect(nearCorner.dirY).toBe(-1);
  expect(resizeAxis(nearCorner)).toBe('nwse');

  // Top-right corner: flips X only -> bottom-left handle with nesw diagonal cursor.
  const topRight = resizeHandle({ left: 1206, top: 6, width: 68, height: 68 }, pitch, view);
  expect(topRight.dirX).toBe(-1);
  expect(topRight.dirY).toBe(1);
  expect(resizeAxis(topRight)).toBe('nesw');

  // Bottom-left corner: flips Y only -> top-right handle with nesw diagonal cursor.
  const bottomLeft = resizeHandle({ left: 6, top: 646, width: 68, height: 68 }, pitch, view);
  expect(bottomLeft.dirX).toBe(1);
  expect(bottomLeft.dirY).toBe(-1);
  expect(resizeAxis(bottomLeft)).toBe('nesw');

  // Full-width tile: handle stays completely inside the viewport bounds.
  const fullSpan = resizeHandle({ left: 6, top: 6, width: 1268, height: 708 }, pitch, view);
  expect(fullSpan.left).toBeGreaterThanOrEqual(0);
  expect(fullSpan.top).toBeGreaterThanOrEqual(0);
  expect(fullSpan.left + fullSpan.width).toBeLessThanOrEqual(view.width);
  expect(fullSpan.top + fullSpan.height).toBeLessThanOrEqual(view.height);

  // Geometric invariant across edges, corners and center: handle is always inside viewport with >= 2*pitch growth room.
  const spots = [
    { left: 6, top: 6 },
    { left: 600, top: 6 },
    { left: 1206, top: 6 },
    { left: 6, top: 320 },
    { left: 600, top: 320 },
    { left: 1170, top: 320 },
    { left: 6, top: 646 },
    { left: 600, top: 610 },
    { left: 1206, top: 646 }
  ];

  for (const spot of spots) {
    const tile = { ...spot, width: 68, height: 68 };
    const handle = resizeHandle(tile, pitch, view);
    expect(handle.left).toBeGreaterThanOrEqual(0);
    expect(handle.top).toBeGreaterThanOrEqual(0);
    expect(handle.left + handle.width).toBeLessThanOrEqual(view.width);
    expect(handle.top + handle.height).toBeLessThanOrEqual(view.height);
    const roomX = handle.dirX > 0 ? view.width - (tile.left + tile.width) : tile.left;
    const roomY = handle.dirY > 0 ? view.height - (tile.top + tile.height) : tile.top;
    expect(roomX).toBeGreaterThanOrEqual(2 * pitch);
    expect(roomY).toBeGreaterThanOrEqual(2 * pitch);
  }
});
