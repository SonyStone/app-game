import { expect, it } from 'vitest';
import { findPart, type Board, type Panel, type Part, type Placement, type Rect } from '../board';
import { defaultBoard } from '../createBoard';
import { fillRows, safeArea, snap } from '../layout';
import { partStretch } from '../parts';
import { visiblePanels } from '../windows';
import { photoshopBoard } from '../workspaces';
import { grabBlock, landing, selectedBlock, without, type Scene } from './boardInteraction';

function scene(board: Board = photoshopBoard, view = { width: 1280, height: 720 }): Scene {
  return {
    board,
    entries: visiblePanels(36, board, undefined, true, view, partStretch),
    pitch: 36,
    view,
    editing: true
  };
}

function tile(state: Scene, id: string) {
  return state.entries.find((e) => e.frame.tiles.has(id))!.frame.tiles.get(id)!;
}

function carry(state: Scene, ids: string[], x: number, y: number) {
  const block = selectedBlock(state, new Set(ids));
  return landing({
    ...block,
    type: 'part',
    scene: state,
    pointer: 1,
    start: block.origin,
    point: { x, y },
    carried: true,
    grab: { x: 0, y: 0 },
    panels: []
  })!;
}

it('keeps the scene frozen across a wheel collision, canvas flight and return to the edge', () => {
  const initial = scene();
  const before = structuredClone(initial);
  const wheel = tile(initial, 'ps-picker');
  const strip = tile(initial, 'ps-layers');

  for (const [x, y] of [
    [1062, 186],
    [960, 223],
    [490, 212],
    [1062, 258]
  ] as const) {
    const proposal = carry(initial, ['ps-layers'], x, y);
    expect(initial).toEqual(before);
    const next = scene(proposal.commit());
    expect(tile(next, 'ps-picker')).toEqual(wheel);
    expect(tile(next, 'ps-layers')).toEqual(proposal.slots[0]);
    expect(proposal.slots[0]?.height).toBe(x === 1062 ? strip.height : 284);
  }
});

it('keeps opposite corners flush through rotation and pitch changes', () => {
  const placements: Placement[] = ['TL', 'TR', 'BL', 'BR'].map((corner) => ({
    corner: corner as 'TL' | 'TR' | 'BL' | 'BR',
    row: 0,
    column: 0
  }));
  const panel: Panel = {
    id: 'p',
    at: { x: 0, y: 0 },
    parts: placements.map((placement, i) => ({
      id: String(i),
      kind: 'action:undo',
      cell: { column: i, row: 0 },
      span: { columns: 2, rows: 1 },
      placement
    }))
  };

  for (const pitch of [32, 36, 48, 56]) {
    for (const view of [
      { width: 1646, height: 1029 },
      { width: 1029, height: 1646 }
    ]) {
      const boxes = visiblePanels(pitch, { panels: [panel] }, undefined, false, view)[0]!.frame.regions;

      for (const [i, b] of boxes.entries()) {
        expect(i % 2 ? b.left + b.width : b.left).toBe(i % 2 ? view.width : 0);
        expect(i >= 2 ? b.top + b.height : b.top).toBe(i >= 2 ? view.height : 0);
      }
    }
  }
});

it('snaps to a free neighbour grid and keeps fractional origins in open space', () => {
  const view = { width: 1000, height: 800 };
  const other: Rect = { left: 124.5, top: 178.75, width: 68, height: 32 };
  expect(snap({ ...other, left: 202, top: 184 }, [other], 36, view)).toEqual({
    at: { x: 196.5 / 1000, y: 178.75 / 800 }
  });
  expect(snap({ ...other, left: 436.5, top: 358.25 }, [other], 36, view)).toEqual({
    at: { x: 0.4365, y: 358.25 / 800 }
  });
});

it('drops a group as a block and preserves the untouched workspace', () => {
  const state = scene();
  const preview = carry(state, ['ps-undo', 'ps-redo'], 430, 350);
  const next = scene(preview.commit());
  expect(tile(next, 'ps-undo')).toEqual(preview.slots[0]);
  expect(tile(next, 'ps-redo')).toEqual(preview.slots[1]);
  expect(tile(next, 'ps-redo').left - tile(next, 'ps-undo').left).toBe(36);
  expect(tile(state, 'ps-undo').top).toBe(6);
});

it('resizing produces a new record without duplicating the original group id', () => {
  const state = scene();
  const entry = state.entries.find((e) => e.panel.id === 'ps-tools')!;
  const part = entry.panel.parts[0]!;
  const preview = landing({
    type: 'resize',
    pointer: 1,
    start: { x: 0, y: 0 },
    point: { x: 72, y: 0 },
    carried: true,
    scene: state,
    entry,
    part
  })!;
  const next = scene(preview.commit());
  expect(tile(state, part.id).width).toBe(32);
  expect(tile(next, part.id)).toEqual(preview.slots[0]);
  expect(tile(next, part.id).width).toBe(104);
  expect(new Set(next.entries.map((e) => e.panel.id)).size).toBe(next.entries.length);
});

it('keeps a free multi-tile block rigid across viewport rotation and clamping', () => {
  const landscape = { width: 1280, height: 633 };
  const portrait = { width: 700, height: 1000 };
  const initial = scene(photoshopBoard, landscape);
  const groupIds = [
    'ps-move',
    'ps-lasso',
    'ps-brush',
    'ps-eraser',
    'ps-fill',
    'ps-history',
    'ps-menu',
    'ps-brushes',
    'ps-brush-settings',
    'ps-size',
    'ps-opacity'
  ];
  const committed = carry(initial, groupIds, 420, 220).commit();
  const inLandscape = scene(committed, landscape);
  const inPortrait = scene(committed, portrait);
  const restored = scene(committed, landscape);
  const anchorL = tile(inLandscape, 'ps-menu');
  const anchorP = tile(inPortrait, 'ps-menu');

  for (const id of groupIds) {
    const l = tile(inLandscape, id);
    const p = tile(inPortrait, id);
    const r = tile(restored, id);
    expect(p.left - anchorP.left, `${id} x-step`).toBeCloseTo(l.left - anchorL.left, 5);
    expect(p.top - anchorP.top, `${id} y-step`).toBeCloseTo(l.top - anchorL.top, 5);
    expect(r.left, `${id} restored left`).toBeCloseTo(l.left, 5);
    expect(r.top, `${id} restored top`).toBeCloseTo(l.top, 5);
  }
});

it('keeps a tile snapped to a free neighbour glued across rotation', () => {
  const landscape = { width: 1280, height: 633 };
  const portrait = { width: 700, height: 1000 };
  const first = carry(scene(photoshopBoard, landscape), ['ps-undo'], 420, 260).commit();
  const undoRect = tile(scene(first, landscape), 'ps-undo');
  const second = carry(scene(first, landscape), ['ps-redo'], undoRect.left + 38, undoRect.top + 1).commit();
  const inLandscape = scene(second, landscape);
  const inPortrait = scene(second, portrait);

  expect(tile(inLandscape, 'ps-redo').left - tile(inLandscape, 'ps-undo').left).toBeCloseTo(36, 5);
  expect(tile(inPortrait, 'ps-redo').left - tile(inPortrait, 'ps-undo').left).toBeCloseTo(36, 5);
  expect(tile(inPortrait, 'ps-redo').top - tile(inPortrait, 'ps-undo').top).toBeCloseTo(0, 5);
});

it('keeps legacy free panels from defaultBoard rigid after materialization and rotation', () => {
  const landscape = { width: 1646, height: 1029 };
  const portrait = { width: 1029, height: 1646 };
  const initial = scene(defaultBoard, landscape);
  // Materialize legacy placements by editing another panel (colors), leaving tools untouched.
  const materialized = without(initial, new Set(['brightness']));
  const inLandscape = scene(materialized, landscape);
  const inPortrait = scene(materialized, portrait);
  const softL = tile(inLandscape, 'soft');
  const softP = tile(inPortrait, 'soft');

  for (const id of ['undo', 'redo', 'brushes', 'size-knob', 'eraser', 'lasso', 'transform']) {
    const l = tile(inLandscape, id);
    const p = tile(inPortrait, id);
    expect(p.left - softP.left, `${id} x-step`).toBeCloseTo(l.left - softL.left, 5);
    expect(p.top - softP.top, `${id} y-step`).toBeCloseTo(l.top - softL.top, 5);
  }
});

it('preserves unsqueezed floating plate parts when dropping or resizing in a narrow viewport', () => {
  const widePart: Part = { id: 'wide', kind: 'value:size', cell: { column: 0, row: 0 }, span: { columns: 6, rows: 1 } };
  const smallPart: Part = { id: 'small', kind: 'action:undo', cell: { column: 6, row: 0 }, span: { columns: 1, rows: 1 } };
  const extraPart: Part = {
    id: 'extra',
    kind: 'action:redo',
    cell: { column: 0, row: 0 },
    span: { columns: 1, rows: 1 },
    placement: { corner: 'BL', column: 0, row: 0 }
  };
  const board: Board = {
    panels: [
      { id: 'board-p', at: { x: 0, y: 1 }, parts: [extraPart] },
      { id: 'float', floating: true, at: { x: 0.05, y: 0.1 }, parts: [widePart, smallPart] }
    ]
  };
  const narrow = { width: 200, height: 600 };
  const wide = { width: 1280, height: 720 };
  const narrowScene = scene(board, narrow);
  const plateEntry = narrowScene.entries.find((e) => e.panel.id === 'float')!;
  // Confirm container squeezed the 7-column plate to fit 200px width.
  expect(plateEntry.panel.parts.find((p) => p.id === 'wide')!.span.columns).toBeLessThan(6);

  // Drop extraPart into the squeezed floating plate.
  const dropResult = carry(narrowScene, ['extra'], plateEntry.frame.origin.x + 10, plateEntry.frame.origin.y + 40).commit();
  expect(findPart(dropResult, 'wide')?.part.span).toEqual({ columns: 6, rows: 1 });
  expect(findPart(dropResult, 'small')?.part.cell).toEqual({ column: 6, row: 0 });
  expect(tile(scene(dropResult, wide), 'wide').width).toBe(6 * 36 - 4);

  // Resize smallPart inside the squeezed floating plate.
  const resizeSmall = landing({
    type: 'resize',
    pointer: 1,
    start: { x: 0, y: 0 },
    point: { x: 36, y: 0 },
    carried: true,
    scene: narrowScene,
    entry: plateEntry,
    part: plateEntry.panel.parts.find((p) => p.id === 'small')!
  })!.commit();
  expect(findPart(resizeSmall, 'wide')?.part.span).toEqual({ columns: 6, rows: 1 });
  expect(findPart(resizeSmall, 'small')?.part.span).toEqual({ columns: 2, rows: 1 });
  expect(findPart(resizeSmall, 'small')?.part.cell).toEqual({ column: 6, row: 0 });
});

it('targets floating plates by landing footprint even when pointer is outside the plate halo', () => {
  const board: Board = {
    panels: [
      {
        id: 'board-p',
        at: { x: 0, y: 0 },
        parts: [
          {
            id: 'flow',
            kind: 'value:flow',
            cell: { column: 0, row: 0 },
            span: { columns: 1, rows: 2 },
            placement: { corner: 'TL', column: 0, row: 0 }
          }
        ]
      },
      {
        id: 'float',
        floating: true,
        at: { x: 0.3, y: 0.3 },
        parts: [{ id: 'a', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
      }
    ]
  };
  const state = scene(board);
  const floatEntry = state.entries.find((e) => e.panel.id === 'float')!;
  const tileA = floatEntry.frame.tiles.get('a')!;
  const block = selectedBlock(state, new Set(['flow']));
  // Hold the 1x2 tile near its bottom-left (grab.y = 66) so its top edge overlaps the floating plate's next row
  // while the pointer sits far below the plate's old pitch/2 halo.
  const desiredOrigin = { x: tileA.left, y: tileA.top + 36 };
  const grab = { x: 4, y: 66 };
  const dropPoint = { x: desiredOrigin.x + grab.x, y: desiredOrigin.y + grab.y };
  const result = landing({
    ...block,
    type: 'part',
    scene: state,
    pointer: 1,
    start: block.origin,
    point: dropPoint,
    carried: true,
    grab,
    panels: []
  })!;

  expect(result.panelId).toBe('float');
  const committed = result.commit();
  expect(findPart(committed, 'flow')?.panel.id).toBe('float');

  // Clear separation (padded contours touch without intersecting) stays on the board.
  const clearOrigin = { x: tileA.left, y: tileA.top + 32 + 12 };
  const clearResult = landing({
    ...block,
    type: 'part',
    scene: state,
    pointer: 1,
    start: block.origin,
    point: { x: clearOrigin.x + grab.x, y: clearOrigin.y + grab.y },
    carried: true,
    grab,
    panels: []
  })!;
  expect(clearResult.panelId).not.toBe('float');
});

it('persists displaced tile placements on commit so moving the blocker away does not snap them back', () => {
  const initial = scene();
  const brushBefore = tile(initial, 'ps-brush');
  // Drop Undo right on Brush (column 0, row 3 on the left wall).
  const pushedBoard = carry(initial, ['ps-undo'], brushBefore.left, brushBefore.top).commit();
  const afterPush = scene(pushedBoard);
  const brushAfterPush = tile(afterPush, 'ps-brush');
  const historyAfterPush = tile(afterPush, 'ps-history');

  expect(brushAfterPush.top).toBe(brushBefore.top + 36);
  expect(findPart(pushedBoard, 'ps-brush')?.part.placement).toEqual({ corner: 'TL', column: 0, row: 4 });
  expect(findPart(pushedBoard, 'ps-history')?.part.placement).toEqual({ corner: 'TL', column: 0, row: 7 });

  // Move Undo away to open canvas; the pushed tools must stay at their new positions.
  const clearedBoard = carry(afterPush, ['ps-undo'], 500, 300).commit();
  const afterClear = scene(clearedBoard);
  expect(tile(afterClear, 'ps-brush').top).toBe(brushAfterPush.top);
  expect(tile(afterClear, 'ps-history').top).toBe(historyAfterPush.top);
});

it('stacks two overlapping legacy docked panels on the same side inward horizontally while keeping split docks on the wall', () => {
  const view = { width: 1280, height: 720 };
  const twoRightDocks: Board = {
    panels: [
      {
        id: 'dock-a',
        dock: 'right',
        at: { x: 1, y: 0 },
        parts: [{ id: 'a', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
      },
      {
        id: 'dock-b',
        dock: 'right',
        at: { x: 1, y: 0 },
        parts: [{ id: 'b', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
      }
    ]
  };
  const stacked = scene(twoRightDocks, view);
  const a = tile(stacked, 'a');
  const b = tile(stacked, 'b');
  expect(a.top).toBe(6);
  expect(b.top).toBe(6);
  expect(a.left + a.width).toBe(view.width - 6);
  expect(a.left - (b.left + b.width)).toBe(4);

  // Split docks at dockY 0 and dockY 1 do not overlap vertically and stay flush on the same wall.
  const splitLeft: Board = {
    panels: [
      {
        id: 'top-dock',
        dock: 'left',
        dockY: 0,
        at: { x: 0, y: 0 },
        parts: [{ id: 'top', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
      },
      {
        id: 'bottom-dock',
        dock: 'left',
        dockY: 1,
        at: { x: 0, y: 1 },
        parts: [{ id: 'bottom', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }]
      }
    ]
  };
  const split = scene(splitLeft, view);
  expect(tile(split, 'top').left).toBe(6);
  expect(tile(split, 'bottom').left).toBe(6);
  expect(tile(split, 'bottom').top + tile(split, 'bottom').height).toBe(view.height - 6);
});

it('handles floating-point drift in side-wall stretching and safeArea', () => {
  const view = { width: 300, height: 600 };
  const drifting: Rect = { left: 6 + 1e-13, top: 42, width: 32, height: 32 };
  expect(fillRows(drifting, [], view).height).toBeCloseTo(600 - 6 - 42, 5);

  const board: Board = {
    panels: [
      {
        id: 'p',
        at: { x: 0, y: 0 },
        parts: [
          {
            id: 'side',
            kind: 'action:undo',
            cell: { column: 0, row: 0 },
            span: { columns: 1, rows: 4 },
            placement: { at: { x: (6 + 1e-13) / view.width, y: 6 / view.height } }
          }
        ]
      }
    ]
  };
  expect(safeArea(36, board, view, partStretch).left).toBeCloseTo(44, 5);
});

it('cascades a 2-column vertical wall toolbar downward without flinging displaced tiles sideways into the canvas', () => {
  const view = { width: 1280, height: 800 };
  const make = (id: string, row: number): Part => ({
    id,
    kind: 'action:undo',
    cell: { column: 0, row: 0 },
    span: { columns: 2, rows: 1 },
    placement: { corner: 'TL', column: 0, row }
  });
  // Intentionally scramble panel storage order (as happens after multiple prior drags) and drop a new 2-col tile on row 1.
  const board: Board = {
    panels: [
      { id: 'p5', at: { x: 0, y: 0 }, parts: [make('t5', 5)] },
      { id: 'p3', at: { x: 0, y: 0 }, parts: [make('t3', 3)] },
      { id: 'p4', at: { x: 0, y: 0 }, parts: [make('t4', 4)] },
      { id: 'p1', at: { x: 0, y: 0 }, parts: [make('t1', 1)] },
      { id: 'p0', at: { x: 0, y: 0 }, parts: [make('t0', 0)] },
      { id: 'p2', at: { x: 0, y: 0 }, parts: [make('t2', 2)] },
      {
        id: 'loose',
        at: { x: 0.4, y: 0.4 },
        parts: [
          {
            id: 'incoming',
            kind: 'action:eraser',
            cell: { column: 0, row: 0 },
            span: { columns: 2, rows: 1 },
            placement: { at: { x: 0.4, y: 0.4 } }
          }
        ]
      }
    ]
  };
  const initial = scene(board, view);
  const t1 = tile(initial, 't1');
  const next = scene(carry(initial, ['incoming'], t1.left, t1.top).commit(), view);

  // Every single tile must stay flush on the left wall (left = 6) and shift cleanly down in order.
  for (const id of ['t0', 'incoming', 't1', 't2', 't3', 't4', 't5']) {
    expect(tile(next, id).left, `${id} stayed on left wall`).toBe(6);
  }

  expect(['t0', 'incoming', 't1', 't2', 't3', 't4', 't5'].map((id) => tile(next, id).top)).toEqual([
    6, 42, 78, 114, 150, 186, 222
  ]);
});

it('keeps right-wall layers flush when resizing width and preserves its stored natural height', () => {
  const view = { width: 1280, height: 720 };
  const initial = scene(photoshopBoard, view);
  const entry = initial.entries.find((e) => e.frame.tiles.has('ps-layers'))!;
  const part = entry.panel.parts.find((p) => p.id === 'ps-layers')!;

  // Narrow from 6 columns to 5 columns using the inner left-edge handle (dirX = -1, dirY = 0, dragging right +36px).
  const narrowed = landing({
    type: 'resize',
    pointer: 1,
    start: { x: 0, y: 0 },
    point: { x: 36, y: -120 },
    carried: true,
    scene: initial,
    entry,
    part,
    dirX: -1,
    dirY: 0
  })!;
  const committed = narrowed.commit();
  const afterResize = scene(committed, view);
  const layersTile = tile(afterResize, 'ps-layers');

  expect(layersTile.width).toBe(5 * 36 - 4);
  expect(layersTile.left + layersTile.width).toBe(view.width - 6);
  expect(findPart(committed, 'ps-layers')?.part.span).toEqual({ columns: 5, rows: 8 });

  // Dragging Layers into open canvas restores its stored 8-row natural height, never the stretched height.
  const floating = scene(carry(afterResize, ['ps-layers'], 450, 200).commit(), view);
  expect(tile(floating, 'ps-layers').height).toBe(8 * 36 - 4);
  expect(tile(floating, 'ps-layers').width).toBe(5 * 36 - 4);
});

it('maps grabs on a stretched layers strip proportionally onto its natural-size ghost', () => {
  const initial = scene(photoshopBoard, { width: 1280, height: 900 });
  const block = selectedBlock(initial, new Set(['ps-layers']));
  const middle = { x: block.origin.x + block.rect.width / 2, y: block.origin.y + block.rect.height / 2 };
  const grab = grabBlock(block, middle, 36);
  expect(grab.y).toBeCloseTo((8 * 36 - 4) / 2, 1);
});

it('anchors opposite edges when resizing free and TL tiles inward from near the right or bottom edge', () => {
  const view = { width: 1280, height: 720 };
  const board: Board = {
    panels: [
      {
        id: 'free-near-br',
        at: { x: 0.9, y: 0.85 },
        parts: [
          {
            id: 'free-tile',
            kind: 'preset:builtin:soft-round',
            cell: { column: 0, row: 0 },
            span: { columns: 2, rows: 1 },
            placement: { at: { x: 1170 / view.width, y: 640 / view.height } }
          }
        ]
      },
      {
        id: 'tl-near-br',
        at: { x: 0, y: 0 },
        parts: [
          {
            id: 'tl-tile',
            kind: 'action:undo',
            cell: { column: 0, row: 0 },
            span: { columns: 2, rows: 1 },
            placement: { corner: 'TL', column: 30, row: 18 }
          }
        ]
      }
    ]
  };
  const initial = scene(board, view);

  // Grow free tile left by 2 columns and up by 1 row using its inner top-left handle (dirX = -1, dirY = -1).
  const freeEntry = initial.entries.find((e) => e.frame.tiles.has('free-tile'))!;
  const freeBefore = tile(initial, 'free-tile');
  const grownFree = scene(
    landing({
      type: 'resize',
      pointer: 1,
      start: { x: 0, y: 0 },
      point: { x: -72, y: -36 },
      carried: true,
      scene: initial,
      entry: freeEntry,
      part: freeEntry.panel.parts[0]!,
      dirX: -1,
      dirY: -1
    })!.commit(),
    view
  );
  const freeAfter = tile(grownFree, 'free-tile');
  expect(freeAfter.width).toBe(4 * 36 - 4);
  expect(freeAfter.height).toBe(2 * 36 - 4);
  expect(freeAfter.left + freeAfter.width).toBeCloseTo(freeBefore.left + freeBefore.width, 4);
  expect(freeAfter.top + freeAfter.height).toBeCloseTo(freeBefore.top + freeBefore.height, 4);

  // Grow TL-anchored tile near bottom-right edge inward: right and bottom edges stay anchored.
  const tlEntry = initial.entries.find((e) => e.frame.tiles.has('tl-tile'))!;
  const tlBefore = tile(initial, 'tl-tile');
  const grownTl = scene(
    landing({
      type: 'resize',
      pointer: 1,
      start: { x: 0, y: 0 },
      point: { x: -36, y: -36 },
      carried: true,
      scene: initial,
      entry: tlEntry,
      part: tlEntry.panel.parts[0]!,
      dirX: -1,
      dirY: -1
    })!.commit(),
    view
  );
  const tlAfter = tile(grownTl, 'tl-tile');
  expect(tlAfter.width).toBe(3 * 36 - 4);
  expect(tlAfter.height).toBe(2 * 36 - 4);
  expect(tlAfter.left + tlAfter.width).toBeCloseTo(tlBefore.left + tlBefore.width, 4);
  expect(tlAfter.top + tlAfter.height).toBeCloseTo(tlBefore.top + tlBefore.height, 4);
});

it('anchors right and bottom edges when resizing a floating plate part via its inner top-left handle', () => {
  const view = { width: 1280, height: 720 };
  const board: Board = {
    panels: [
      {
        id: 'float-br',
        floating: true,
        at: { x: 1150 / view.width, y: 620 / view.height },
        parts: [{ id: 'float-tile', kind: 'preset:builtin:soft-round', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 1 } }]
      }
    ]
  };
  const initial = scene(board, view);
  const entry = initial.entries[0]!;
  const before = tile(initial, 'float-tile');

  const grown = scene(
    landing({
      type: 'resize',
      pointer: 1,
      start: { x: 0, y: 0 },
      point: { x: -72, y: -36 },
      carried: true,
      scene: initial,
      entry,
      part: entry.panel.parts[0]!,
      dirX: -1,
      dirY: -1
    })!.commit(),
    view
  );
  const afterGrow = tile(grown, 'float-tile');
  expect(afterGrow.width).toBe(4 * 36 - 4);
  expect(afterGrow.height).toBe(2 * 36 - 4);
  expect(afterGrow.left + afterGrow.width).toBeCloseTo(before.left + before.width, 4);
  expect(afterGrow.top + afterGrow.height).toBeCloseTo(before.top + before.height, 4);

  // Shrinking back via the same top-left handle (dragging right +36px) also keeps right edge anchored.
  const shrunk = scene(
    landing({
      type: 'resize',
      pointer: 1,
      start: { x: 0, y: 0 },
      point: { x: 36, y: 0 },
      carried: true,
      scene: grown,
      entry: grown.entries[0]!,
      part: grown.entries[0]!.panel.parts[0]!,
      dirX: -1,
      dirY: -1
    })!.commit(),
    view
  );
  const afterShrink = tile(shrunk, 'float-tile');
  expect(afterShrink.width).toBe(3 * 36 - 4);
  expect(afterShrink.left + afterShrink.width).toBeCloseTo(before.left + before.width, 4);
});
