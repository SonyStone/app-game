import type { CDPSession, Page } from '@playwright/test';
import { photoshopBoard, procreateBoard } from '../../src/variants/lego/workspaces';
import { expect, test, type PaintPage } from './support/fixtures';

const card = {
  id: 'card',
  at: { x: 0.25, y: 0.3 },
  parts: [
    {
      id: 'brush-card',
      kind: 'preset:builtin:soft-round',
      cell: { column: 0, row: 0 },
      span: { columns: 6, rows: 2 }
    }
  ]
};

test('pen anchors a brush card to corners and keeps edges flush through reload, rotation and pitch changes', async ({
  paint
}) => {
  const { page } = paint;
  const [tools, options] = structuredClone(photoshopBoard.panels);
  tools!.parts.push({ ...card.parts[0]!, cell: { column: 0, row: 7 } });
  await seedBoard(paint, [tools!, options!], { width: 958, height: 1074 });
  await enterEdit(page);

  const brush = page.locator('[data-part="brush-card"]');
  const plate = page.locator('[data-panel]').filter({ has: brush });
  const pen = await page.context().newCDPSession(page);

  // Single unified SVG contour, no legacy panel regions or studs.
  await expect(page.locator('[data-plate-contour]')).toHaveCount(1);
  await expect(page.locator('[data-panel-region]')).toHaveCount(0);

  const move = async (right: boolean, bottom: boolean) => {
    const start = (await brush.boundingBox())!;
    const view = page.viewportSize()!;
    const x = right ? view.width - start.width / 2 - 12 : start.width / 2 + 12;
    const y = bottom ? view.height - start.height / 2 - 12 : start.height / 2 + 12;
    await penDrag(pen, start.x + start.width / 2, start.y + start.height / 2, x, y);
  };

  const check = async (right: boolean, bottom: boolean) => {
    const view = page.viewportSize()!;
    await expect
      .poll(async () => {
        const rect = (await plate.boundingBox())!;
        return [
          Math.round(right ? view.width - rect.x - rect.width : rect.x),
          Math.round(bottom ? view.height - rect.y - rect.height : rect.y)
        ];
      })
      .toEqual([0, 0]);
    await expect(plate.locator('[data-part]')).toHaveCount(1);
    await expect(page.locator('[data-panel="ps-tools"]')).toHaveCSS('top', '0px');
  };

  for (const [right, bottom] of [
    [false, true],
    [true, true],
    [true, false]
  ] as const) {
    await move(right, bottom);
    await check(right, bottom);
    await page.reload();
    await paint.waitSettled();
    await check(right, bottom);
    await page.setViewportSize({ width: 1074, height: 719 });
    await page.evaluate(() => window.__paintDebug!.dispatch('studio.setGridCell', { cell: 40 }));
    await check(right, bottom);
    await page.setViewportSize({ width: 958, height: 1074 });
    await page.evaluate(() => window.__paintDebug!.dispatch('studio.setGridCell', { cell: 32 }));
    await enterEdit(page);
    await check(right, bottom);
  }

  await paint.assertNoUnexpectedErrors();
});

test('free multi-tile marquee block stays rigid across portrait rotation and renders cleanly with round corners', async ({
  paint
}) => {
  const { page } = paint;
  await seedBoard(paint, structuredClone(photoshopBoard.panels), { width: 1280, height: 633 });
  await enterEdit(page);

  const pen = await page.context().newCDPSession(page);
  // Marquee-select left tools column + top options bar tiles (11+ tiles).
  await penDrag(pen, 430, 290, 2, 2);
  const selectedIds = await page.locator('[data-part][aria-pressed="true"]').evaluateAll((els) =>
    els.map((el) => el.getAttribute('data-part')!)
  );
  expect(selectedIds.length).toBeGreaterThanOrEqual(11);

  // Drag the selected L-shaped block into open canvas.
  const menuBox = (await page.locator('[data-part="ps-menu"]').boundingBox())!;
  await penDrag(pen, menuBox.x + 16, menuBox.y + 16, 440, 220);

  const snapshot = async () => {
    const rects: Record<string, { x: number; y: number; width: number; height: number }> = {};
    for (const id of selectedIds) {
      rects[id] = (await page.locator(`[data-part="${id}"]`).boundingBox())!;
    }
    return rects;
  };

  const inLandscape = await snapshot();
  await page.setViewportSize({ width: 700, height: 1000 });
  await expect.poll(async () => (await page.locator('[data-part="ps-menu"]').boundingBox())!.x).not.toBe(
    inLandscape['ps-menu']!.x
  );
  const inPortrait = await snapshot();

  const anchorL = inLandscape['ps-menu']!;
  const anchorP = inPortrait['ps-menu']!;
  for (const id of selectedIds) {
    expect(inPortrait[id]!.x - anchorP.x, `${id} x offset`).toBeCloseTo(inLandscape[id]!.x - anchorL.x, 1);
    expect(inPortrait[id]!.y - anchorP.y, `${id} y offset`).toBeCloseTo(inLandscape[id]!.y - anchorL.y, 1);
  }

  // Switch back to landscape and verify exact restoration.
  await page.setViewportSize({ width: 1280, height: 633 });
  await expect.poll(async () => (await page.locator('[data-part="ps-menu"]').boundingBox())!.x).toBeCloseTo(
    anchorL.x,
    1
  );

  // Switch corners to round and verify a 3-column free island has no semicircle bulge on flat edges.
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.locator('[data-corners="round"]').click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const contourPath = await page.locator('[data-plate-contour] path').first().getAttribute('d');
  expect(contourPath).toContain(' A ');
  // A 180-degree semicircle bulge occurs when an arc connects points 2*r apart horizontally/vertically.
  const hasSemicircle = await page.locator('[data-plate-contour] path').first().evaluate((el) => {
    const d = el.getAttribute('d') ?? '';
    const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
    let cx = 0;
    let cy = 0;
    let i = 0;
    while (i < tokens.length) {
      const cmd = tokens[i++]!;
      if (cmd === 'M' || cmd === 'L') {
        cx = Number(tokens[i++]);
        cy = Number(tokens[i++]);
      } else if (cmd === 'H') {
        cx = Number(tokens[i++]);
      } else if (cmd === 'V') {
        cy = Number(tokens[i++]);
      } else if (cmd === 'A') {
        const rx = Number(tokens[i++]);
        i += 4; // ry, rot, large, sweep
        const ex = Number(tokens[i++]);
        const ey = Number(tokens[i++]);
        const dist = Math.hypot(ex - cx, ey - cy);
        if (rx > 0 && Math.abs(dist - 2 * rx) < 0.05) {
          return true;
        }
        cx = ex;
        cy = ey;
      }
    }
    return false;
  });
  expect(hasSemicircle).toBe(false);
  await paint.assertNoUnexpectedErrors();
});

test('a frosted tile meets its plate without a bright line of canvas between them', async ({ paint }) => {
  const { page } = paint;
  await seedBoard(paint, structuredClone(photoshopBoard.panels), { width: 1280, height: 720 });
  // At this density, a tablet's, the tiles' edges fall between device pixels.
  const scale = 1.75;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: scale,
    mobile: false
  });
  await paint.waitSettled();

  for (const kind of ['action:zoom', 'action:rotation']) {
    const tile = page.locator('[data-cutout]').filter({ has: page.locator(`[data-part-kind="${kind}"]`) });
    const box = (await tile.boundingBox())!;
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const [edge, inside] = await page.evaluate(
      async ({ data, box, scale }) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
        context.drawImage(image, 0, 0);

        /** The brightest pixel of the frame between `outer` and `inner` CSS pixels inside the tile's edges. */
        const brightest = (outer: number, inner: number) => {
          let most = 0;
          const [left, top, right, bottom] = [box.x, box.y, box.x + box.width, box.y + box.height];
          for (let y = top + outer; y < bottom - outer; y += 1 / scale) {
            for (let x = left + outer; x < right - outer; x += 1 / scale) {
              if (Math.min(x - left, right - x, y - top, bottom - y) < inner) {
                const [r, g, b] = context.getImageData(Math.floor(x * scale), Math.floor(y * scale), 1, 1).data;
                most = Math.max(most, (r! + g! + b!) / 3);
              }
            }
          }
          return most;
        };
        return [brightest(-2, 2), brightest(3, 4)];
      },
      { data, box, scale }
    );
    expect(edge, kind).toBeLessThan(inside! + 8);
  }

  await paint.assertNoUnexpectedErrors();
});

test('board stays frozen during layers drag and pushed tiles persist after blocker moves away', async ({ paint }) => {
  const { page } = paint;
  await seedBoard(paint, structuredClone(photoshopBoard.panels), { width: 1280, height: 720 });
  await enterEdit(page);

  const pen = await page.context().newCDPSession(page);
  const wheelBefore = (await page.locator('[data-part="ps-picker"]').boundingBox())!;
  const layersBefore = (await page.locator('[data-part="ps-layers"]').boundingBox())!;

  // Drag layers over color wheel and mid-canvas: color wheel must stay completely frozen during drag and after drop.
  await penSend(pen, 'mousePressed', layersBefore.x + 60, layersBefore.y + 40, true);
  await penSend(pen, 'mouseMoved', wheelBefore.x + 60, wheelBefore.y + 60, true);
  expect(await page.locator('[data-part="ps-picker"]').boundingBox()).toEqual(wheelBefore);
  await penSend(pen, 'mouseMoved', 520, 220, true);
  expect(await page.locator('[data-part="ps-picker"]').boundingBox()).toEqual(wheelBefore);
  await penSend(pen, 'mouseReleased', 520, 220, false);
  expect(await page.locator('[data-part="ps-picker"]').boundingBox()).toEqual(wheelBefore);

  // Lifting Layers from open canvas must hide its black plate instead of leaving an empty black blob behind.
  const layersFloating = (await page.locator('[data-part="ps-layers"]').boundingBox())!;
  const layersCenter = { x: layersFloating.x + layersFloating.width / 2, y: layersFloating.y + layersFloating.height / 2 };
  await penSend(pen, 'mousePressed', layersCenter.x, layersCenter.y, true);
  await penSend(pen, 'mouseMoved', 280, 260, true);
  const leftBehind = await page
    .locator('[data-plate-contour] path')
    .first()
    .evaluate((path: SVGPathElement, pt) => path.isPointInFill(new DOMPoint(pt.x, pt.y)), layersCenter);
  expect(leftBehind).toBe(false);
  // Drop back on the right edge, select it, and narrow via its inner handle without detaching or corrupting height.
  const returnX = layersBefore.x + layersBefore.width / 2;
  const returnY = layersBefore.y + layersFloating.height / 2;
  await penSend(pen, 'mouseMoved', returnX, returnY, true);
  await penSend(pen, 'mouseReleased', returnX, returnY, false);
  const layersDocked = (await page.locator('[data-part="ps-layers"]').boundingBox())!;
  expect(layersDocked.x + layersDocked.width).toBeCloseTo(1280 - 6, 1);
  await page.mouse.click(layersDocked.x + 40, layersDocked.y + 40);
  const handle = (await page.locator('[aria-label="Resize"]').boundingBox())!;
  // Inner handle sits on the left edge of right-wall Layers.
  expect(handle.x + handle.width / 2).toBeCloseTo(layersDocked.x, 1);
  await penDrag(
    pen,
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
    handle.x + handle.width / 2 + 36,
    handle.y + handle.height / 2 - 120
  );
  await expect.poll(async () => (await page.locator('[data-part="ps-layers"]').boundingBox())!.width).toBe(
    layersDocked.width - 36
  );
  const layersNarrowed = (await page.locator('[data-part="ps-layers"]').boundingBox())!;
  expect(layersNarrowed.x + layersNarrowed.width).toBeCloseTo(1280 - 6, 1);

  // Drop ps-undo onto ps-brush: tools below push down and stay persisted when ps-undo moves away.
  const undoBefore = (await page.locator('[data-part="ps-undo"]').boundingBox())!;
  const brushBefore = (await page.locator('[data-part="ps-brush"]').boundingBox())!;
  await penDrag(pen, undoBefore.x + 16, undoBefore.y + 16, brushBefore.x + 16, brushBefore.y + 16);

  await expect.poll(async () => (await page.locator('[data-part="ps-brush"]').boundingBox())!.y).toBe(
    brushBefore.y + 36
  );
  const brushPushed = (await page.locator('[data-part="ps-brush"]').boundingBox())!;
  const undoOnWall = (await page.locator('[data-part="ps-undo"]').boundingBox())!;

  await penDrag(pen, undoOnWall.x + 16, undoOnWall.y + 16, 460, 420);
  await expect.poll(async () => (await page.locator('[data-part="ps-undo"]').boundingBox())!.x).toBeGreaterThan(400);
  expect((await page.locator('[data-part="ps-brush"]').boundingBox())!.y).toBe(brushPushed.y);
  await paint.assertNoUnexpectedErrors();
});

test('owned swatch folder opens, moves by offset in Edit mode, and is pruned when its owner is put away', async ({
  paint
}) => {
  const { page } = paint;
  await seedBoard(paint, structuredClone(procreateBoard.panels), { width: 1280, height: 720 });

  // Open the color swatch owned folder in Live mode.
  const swatch = page.locator('[data-part="pc-color"]');
  const folder = page.locator('[data-owned]').first();
  await swatch.click();
  await expect(folder).toBeVisible();

  // Clicking outside closes the folder in Live mode.
  await page.mouse.click(400, 400);
  await expect(folder).toHaveCount(0);

  // Enter Edit mode, tap the swatch to open its folder, and drag the folder to a new offset.
  await enterEdit(page);
  const swatchBox = (await swatch.boundingBox())!;
  await page.mouse.click(swatchBox.x + swatchBox.width / 2, swatchBox.y + swatchBox.height / 2);
  await expect(folder).toBeVisible();
  const folderBefore = (await folder.boundingBox())!;

  const pen = await page.context().newCDPSession(page);
  // Drag the folder's outer border rim to adjust its offset.
  await penDrag(pen, folderBefore.x + 3, folderBefore.y + 3, folderBefore.x - 108, folderBefore.y + 72);
  await expect.poll(async () => (await folder.boundingBox())!.x).toBeLessThan(folderBefore.x - 50);

  // Select the owner swatch and put it away: the owned folder must be pruned cleanly.
  await page.mouse.click(swatchBox.x + swatchBox.width / 2, swatchBox.y + swatchBox.height / 2);
  await page.getByRole('toolbar', { name: 'Edit layout' }).getByRole('button', { name: 'Put away' }).click();
  await expect(swatch).toHaveCount(0);
  await expect(folder).toHaveCount(0);
  await paint.assertNoUnexpectedErrors();
});

test('floating plate captures drops by landing footprint, preserves unsqueezed grid, and supports discard put-away', async ({
  paint
}) => {
  const { page } = paint;
  const boards = [
    ...structuredClone(photoshopBoard.panels),
    {
      id: 'float-plate',
      floating: true as const,
      at: { x: 0.35, y: 0.35 },
      parts: [
        { id: 'f-wide', kind: 'value:size', cell: { column: 0, row: 0 }, span: { columns: 6, rows: 1 } },
        { id: 'f-btn', kind: 'action:fullscreen', cell: { column: 6, row: 0 }, span: { columns: 1, rows: 1 } }
      ]
    }
  ];
  await seedBoard(paint, boards, { width: 1280, height: 720 });
  await enterEdit(page);

  const pen = await page.context().newCDPSession(page);
  const plate = page.locator('[data-panel="float-plate"]');
  const fWideBefore = (await plate.locator('[data-part="f-wide"]').boundingBox())!;

  // Squeeze the floating plate in a narrow viewport, drop a tile into it, then rotate back.
  await page.setViewportSize({ width: 220, height: 640 });
  await expect.poll(async () => (await plate.locator('[data-part="f-wide"]').boundingBox())!.width).toBeLessThan(
    fWideBefore.width
  );
  const undoNarrow = (await page.locator('[data-part="ps-undo"]').boundingBox())!;
  const plateNarrow = (await plate.boundingBox())!;
  await penDrag(
    pen,
    undoNarrow.x + undoNarrow.width / 2,
    undoNarrow.y + undoNarrow.height / 2,
    plateNarrow.x + 20,
    plateNarrow.y + plateNarrow.height - 10
  );
  await expect(plate.locator('[data-part="ps-undo"]')).toHaveCount(1);

  // Rotating back must restore f-wide's full unsqueezed 6-column width.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect.poll(async () => (await plate.locator('[data-part="f-wide"]').boundingBox())!.width).toBe(
    fWideBefore.width
  );

  // Drag a tile onto the top discard capsule to put it away.
  const redo = (await page.locator('[data-part="ps-redo"]').boundingBox())!;
  await penSend(pen, 'mousePressed', redo.x + 16, redo.y + 16, true);
  await penSend(pen, 'mouseMoved', 640, 200, true);
  const discard = page.locator('[role="status"]').filter({ hasText: 'Drop to put away' });
  await expect(discard).toBeVisible();
  const discardBox = (await discard.boundingBox())!;
  await penSend(pen, 'mouseMoved', discardBox.x + discardBox.width / 2, discardBox.y + discardBox.height / 2, true);
  await penSend(pen, 'mouseReleased', discardBox.x + discardBox.width / 2, discardBox.y + discardBox.height / 2, false);
  await expect(page.locator('[data-part="ps-redo"]')).toHaveCount(0);
  await paint.assertNoUnexpectedErrors();
});

test('Wacom sub-cell edge bridge and inside corners render in one SVG path without blocking pen strokes', async ({
  paint
}) => {
  const { page } = paint;
  const tile = (id: string, kind: string, column: number, row: number, columns: number, rows: number) => ({
    id,
    kind,
    cell: { column, row },
    span: { columns, rows }
  });
  await seedBoard(
    paint,
    [
      {
        id: 'top',
        dock: 'left',
        dockY: 0,
        at: { x: 0, y: 0 },
        parts: [
          tile('options', 'action:options', 0, 0, 3, 1),
          tile('size', 'value:size', 0, 1, 1, 9),
          tile('opacity', 'value:opacity', 0, 10, 1, 9),
          tile('upper-brush', 'preset:builtin:soft-round', 0, 19, 3, 1)
        ]
      },
      {
        id: 'bottom',
        dock: 'left',
        dockY: 1,
        at: { x: 0, y: 1 },
        parts: [
          tile('airbrush', 'preset:builtin:airbrush', 0, 0, 3, 2),
          tile('settings', 'action:brush-editor', 0, 2, 3, 1),
          tile('undo', 'action:undo', 0, 3, 2, 2),
          tile('redo', 'action:redo', 2, 3, 2, 2),
          tile('round', 'preset:builtin:soft-round', 0, 5, 4, 2)
        ]
      },
      { ...photoshopBoard.panels[2]!, at: { x: 350 / 958, y: 0 } }
    ],
    { width: 958, height: 1013 }
  );

  const contour = page.locator('[data-plate-contour]');
  const curves = contour.locator('path');
  const check = async () => {
    await expect(contour).toHaveCount(1);
    await expect(curves).toHaveCount(1);
    await expect(contour).toHaveCSS('pointer-events', 'none');
    await expect(page.locator('[data-part="opacity"]')).toHaveCSS('height', '320px');
    await expect
      .poll(async () => {
        const zoomBox = (await page.locator('[data-panel="ps-view"]').boundingBox())!;
        return curves.evaluate(
          (path: SVGPathElement, z) => {
            // Bridge fills the sub-cell gap (x=50, y=740) while inside-corner fillets & exposed canvas pass through clicks.
            const filledBridge = path.isPointInFill(new DOMPoint(50, 740));
            const corners = [
              [117, 1],
              [45, 683],
              [117, 860],
              [153, 1012],
              [z.x - 1, 1],
              [z.x + z.width + 1, 1]
            ] as const;
            return (
              filledBridge &&
              corners.every(
                ([x, y]) =>
                  path.isPointInFill(new DOMPoint(x, y)) &&
                  !document.elementFromPoint(x, y)?.closest('[data-panel],[data-plate-contour]')
              )
            );
          },
          zoomBox
        );
      })
      .toBe(true);
  };

  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.locator('[data-corners="round"]').click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await check();
  await expect(curves).toHaveAttribute('d', / A /);

  const pen = await page.context().newCDPSession(page);
  for (const [x, y] of [
    [48, 740],
    [45, 683]
  ] as const) {
    const hash = () => page.evaluate(() => window.__paintDebug!.getDocumentHash());
    const before = await hash();
    await penDrag(pen, x, y, x + 90, y);
    await paint.waitSettled();
    expect(await hash()).not.toBe(before);
  }

  // Enlarging height so gap >= pitch removes the bridge cleanly.
  await page.setViewportSize({ width: 958, height: 1024 });
  await expect
    .poll(() => curves.evaluate((path: SVGPathElement) => path.isPointInFill(new DOMPoint(50, 740))))
    .toBe(false);
  await page.setViewportSize({ width: 958, height: 1013 });
  await check();
  await paint.assertNoUnexpectedErrors();
});

test('smart resize flips handles inward near right/bottom edges and anchors the opposite edges', async ({ paint }) => {
  const { page } = paint;
  const view = { width: 1280, height: 720 };
  const [tools, options] = structuredClone(photoshopBoard.panels);
  const panels = [
    tools!,
    options!,
    {
      id: 'near-br',
      at: { x: 0.9, y: 0.85 },
      parts: [
        {
          id: 'free-br',
          kind: 'preset:builtin:soft-round',
          cell: { column: 0, row: 0 },
          span: { columns: 2, rows: 1 },
          placement: { at: { x: 1170 / view.width, y: 640 / view.height } }
        }
      ]
    },
    {
      id: 'corner-bl',
      at: { x: 0, y: 1 },
      parts: [
        {
          id: 'tile-bl',
          kind: 'preset:builtin:soft-round',
          cell: { column: 0, row: 0 },
          span: { columns: 2, rows: 1 },
          placement: { corner: 'BL' as const, column: 0, row: 0 }
        }
      ]
    },
    {
      id: 'float-br',
      floating: true as const,
      at: { x: 1150 / view.width, y: 500 / view.height },
      parts: [
        {
          id: 'float-tile',
          kind: 'preset:builtin:soft-round',
          cell: { column: 0, row: 0 },
          span: { columns: 2, rows: 1 }
        }
      ]
    }
  ];
  await seedBoard(paint, panels, view);
  await enterEdit(page);
  const pen = await page.context().newCDPSession(page);

  // 1. Free tile near bottom-right: inner top-left handle, grows left + up with anchored right/bottom edges.
  const freeLocator = page.locator('[data-part="free-br"]');
  const freeBefore = (await freeLocator.boundingBox())!;
  await page.mouse.click(freeBefore.x + freeBefore.width / 2, freeBefore.y + freeBefore.height / 2);
  const handleLocator = page.locator('[aria-label="Resize"]');
  await expect(handleLocator).toHaveAttribute('data-resize-axis', 'nwse');
  await expect(handleLocator).toHaveCSS('cursor', 'nwse-resize');
  const freeHandle = (await handleLocator.boundingBox())!;
  expect(freeHandle.x + freeHandle.width / 2).toBeCloseTo(freeBefore.x, 1);
  expect(freeHandle.y + freeHandle.height / 2).toBeCloseTo(freeBefore.y, 1);
  await penDrag(
    pen,
    freeHandle.x + freeHandle.width / 2,
    freeHandle.y + freeHandle.height / 2,
    freeHandle.x + freeHandle.width / 2 - 72,
    freeHandle.y + freeHandle.height / 2 - 36
  );
  await expect.poll(async () => Math.round((await freeLocator.boundingBox())!.width)).toBe(Math.round(freeBefore.width + 72));
  const freeAfter = (await freeLocator.boundingBox())!;
  expect(freeAfter.x + freeAfter.width).toBeCloseTo(freeBefore.x + freeBefore.width, 1);
  expect(freeAfter.y + freeAfter.height).toBeCloseTo(freeBefore.y + freeBefore.height, 1);

  // 2. Bottom-left tile: inner top-right handle with nesw cursor, grows right + up with anchored left/bottom edges.
  const blLocator = page.locator('[data-part="tile-bl"]');
  const blBefore = (await blLocator.boundingBox())!;
  await page.mouse.click(blBefore.x + blBefore.width / 2, blBefore.y + blBefore.height / 2);
  await expect(handleLocator).toHaveAttribute('data-resize-axis', 'nesw');
  await expect(handleLocator).toHaveCSS('cursor', 'nesw-resize');
  const blHandle = (await handleLocator.boundingBox())!;
  expect(blHandle.x + blHandle.width / 2).toBeCloseTo(blBefore.x + blBefore.width, 1);
  expect(blHandle.y + blHandle.height / 2).toBeCloseTo(blBefore.y, 1);
  await penDrag(
    pen,
    blHandle.x + blHandle.width / 2,
    blHandle.y + blHandle.height / 2,
    blHandle.x + blHandle.width / 2 + 36,
    blHandle.y + blHandle.height / 2 - 36
  );
  await expect.poll(async () => Math.round((await blLocator.boundingBox())!.width)).toBe(Math.round(blBefore.width + 36));
  const blAfter = (await blLocator.boundingBox())!;
  expect(blAfter.x).toBeCloseTo(blBefore.x, 1);
  expect(blAfter.y + blAfter.height).toBeCloseTo(blBefore.y + blBefore.height, 1);

  // 3. Floating plate near right wall: inner left handle grows leftward with anchored right edge.
  const floatLocator = page.locator('[data-part="float-tile"]');
  const floatBefore = (await floatLocator.boundingBox())!;
  await page.mouse.click(floatBefore.x + floatBefore.width / 2, floatBefore.y + floatBefore.height / 2);
  const floatHandle = (await handleLocator.boundingBox())!;
  expect(floatHandle.x + floatHandle.width / 2).toBeCloseTo(floatBefore.x, 1);
  await penDrag(
    pen,
    floatHandle.x + floatHandle.width / 2,
    floatHandle.y + floatHandle.height / 2,
    floatHandle.x + floatHandle.width / 2 - 72,
    floatHandle.y + floatHandle.height / 2
  );
  await expect.poll(async () => Math.round((await floatLocator.boundingBox())!.width)).toBe(Math.round(floatBefore.width + 72));
  const floatAfter = (await floatLocator.boundingBox())!;
  expect(floatAfter.x + floatAfter.width).toBeCloseTo(floatBefore.x + floatBefore.width, 1);

  await paint.assertNoUnexpectedErrors();
});

async function seedBoard(
  paint: PaintPage,
  panels: typeof photoshopBoard.panels,
  viewport: { width: number; height: number }
) {
  const { page } = paint;
  await page.setViewportSize(viewport);
  await page.addInitScript((seeded) => {
    if (!localStorage.getItem('paint:workspace.board')) {
      localStorage.setItem('paint:workspace.choice', JSON.stringify({ version: 1, active: 'custom' }));
      localStorage.setItem('paint:workspace.board', JSON.stringify({ version: 5, board: { panels: seeded } }));
      localStorage.setItem('paint:workspace.options', JSON.stringify({ cell: 32 }));
    }
  }, panels);
  await paint.goto('worker');
}

async function enterEdit(page: Page) {
  await page.getByRole('button', { name: 'Options', exact: true }).click();
  await page.getByRole('button', { name: 'Edit layout' }).click();
  await expect(page.getByRole('toolbar', { name: 'Edit layout' })).toBeVisible();
}

async function penSend(
  pen: CDPSession,
  type: 'mousePressed' | 'mouseMoved' | 'mouseReleased',
  x: number,
  y: number,
  down: boolean
) {
  await pen.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    pointerType: 'pen',
    button: down || type === 'mouseReleased' ? 'left' : 'none',
    buttons: down ? 1 : 0,
    force: down ? 0.7 : 0,
    clickCount: 1
  });
}

async function penDrag(pen: CDPSession, x1: number, y1: number, x2: number, y2: number) {
  await penSend(pen, 'mousePressed', x1, y1, true);
  await penSend(pen, 'mouseMoved', (x1 + x2) / 2, (y1 + y2) / 2, true);
  await penSend(pen, 'mouseMoved', x2, y2, true);
  await penSend(pen, 'mouseReleased', x2, y2, false);
}
