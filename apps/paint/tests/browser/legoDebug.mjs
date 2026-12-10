/* global window, document, requestAnimationFrame, localStorage, CSS */
import assert from 'node:assert/strict';
import { enterEdit, openParts, storeBoard, waitForBoard } from './legoEditing.mjs';

/**
 * Independently verifies the dev-only LEGO UI introspection surface (`window.__paintLegoDebug`) in real Chrome:
 * - Enumerates mounted `[data-part]` DOM elements independently from the API and verifies 1 px rect parity.
 * - Compares `hitTest()` against `document.elementFromPoint()` across parts, floating-over-regular overlaps,
 *   and stacked modals (`brushStudio` under `catalog`) including unnamed `closeOverlay()`.
 * - Runs equivalent real Playwright pointer gestures and `act()` calls for move, resize, and spawn against the
 *   same seeded fixture and asserts identical resulting board state.
 * - Verifies regressions for Findings 1–6 (busy drag rejection, edit/selection/drop guards, fabricated UI refusal,
 *   and malformed payload handling).
 */
export async function verifyLegoDebug(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const pageErrors = [];
  const strictWarnings = [];

  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (entry) => {
    const text = entry.text();
    if (text.includes('STRICT_READ_UNTRACKED')) {
      strictWarnings.push(text);
    }
  });

  try {
    // 1. Fresh desktop Photoshop workspace: independent DOM enumeration + elementFromPoint parity.
    await recordFirstVisibleFrame(page);
    await page.goto(`${url}/`);
    await waitForBoard(page);
    // The first frame that shows the board already has its measured layout: no part grows into place on load.
    const firstFrame = await page.waitForFunction(() => window.__legoFirstVisibleFrame).then((handle) => handle.jsonValue());
    assert.ok(firstFrame.parts > 0, 'the first visible board frame shows parts');
    assert.deepEqual(firstFrame.heightTransitions, [], 'no part runs a height transition from the first visible frame on');
    await waitForDebugApi(page);

    const initial = await page.evaluate(() => {
      const api = window.__paintLegoDebug;
      const state = api.getUiState();
      const domParts = [...document.querySelectorAll('[data-part]')].map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          id: element.dataset.part,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        };
      });
      const domProbes = domParts.map((domPart) => {
        const point = {
          x: domPart.rect.left + domPart.rect.width / 2,
          y: domPart.rect.top + domPart.rect.height / 2
        };
        const domTop = document.elementFromPoint(point.x, point.y);
        const domHitPartId = domTop?.closest('[data-part]')?.dataset.part ?? null;
        return {
          id: domPart.id,
          domHitPartId,
          apiHit: api.hitTest(point)
        };
      });
      return { state, domParts, domProbes };
    });

    assert.equal(initial.state.workspace.id, 'photoshop', 'fresh desktop session starts in photoshop workspace');
    assertIndependentDomParity(initial.state, initial.domParts, 'initial photoshop load');
    for (const probe of initial.domProbes) {
      if (probe.domHitPartId) {
        assert.equal(probe.apiHit.target, 'part', `hitTest at DOM center of ${probe.id} hits part`);
        assert.equal(
          probe.apiHit.partId,
          probe.domHitPartId,
          `hitTest matches document.elementFromPoint for ${probe.id}`
        );
      }
    }

    // 2. Modal stacking order (Finding 5): open Brush Studio, then Catalog on top -> Chrome and hitTest agree.
    const modalCheck = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      const studio = await api.act({ type: 'openOverlay', overlay: 'brushStudio' });
      const catalog = await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
      const center = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      const topDomBefore = document.elementFromPoint(center.x, center.y)?.closest('dialog')?.getAttribute('aria-label');
      const topApiBefore = api.hitTest(center);

      const closeTop = await api.act({ type: 'closeOverlay' });
      const topDomAfter = document.elementFromPoint(center.x, center.y)?.closest('dialog')?.getAttribute('aria-label');
      const topApiAfter = api.hitTest(center);

      const closeSecond = await api.act({ type: 'closeOverlay' });
      return {
        studioOk: studio.ok,
        studioSettled: studio.ok ? studio.settled : null,
        catalogOk: catalog.ok,
        catalogSettled: catalog.ok ? catalog.settled : null,
        topDomBefore,
        topApiBefore,
        closeTopOk: closeTop.ok,
        topDomAfter,
        topApiAfter,
        closeSecondOk: closeSecond.ok,
        remainingModals: closeSecond.ok ? closeSecond.state.overlays.filter((o) => o.kind === 'modal') : null
      };
    });

    assert.equal(modalCheck.studioOk, true, 'openOverlay(brushStudio) succeeds');
    assert.equal(modalCheck.studioSettled, 'ready', 'openOverlay(brushStudio) awaits DOM readiness');
    assert.equal(modalCheck.catalogOk, true, 'openOverlay(catalog) succeeds');
    assert.equal(modalCheck.catalogSettled, 'ready', 'openOverlay(catalog) awaits DOM readiness');
    assert.equal(modalCheck.topDomBefore, 'Parts and Options', 'Chrome puts later-opened catalog dialog on top');
    assert.equal(modalCheck.topApiBefore.target, 'overlay', 'hitTest hits overlay on stacked modals');
    assert.equal(modalCheck.topApiBefore.overlay.name, 'catalog', 'hitTest reports catalog over brushStudio');
    assert.equal(modalCheck.closeTopOk, true, 'unnamed closeOverlay closes topmost modal');
    assert.equal(modalCheck.topDomAfter, 'Brush studio', 'Chrome reveals brushStudio after closing catalog');
    assert.equal(modalCheck.topApiAfter.target, 'overlay', 'hitTest hits remaining brushStudio modal');
    assert.equal(modalCheck.topApiAfter.overlay.name, 'brushStudio', 'hitTest reports brushStudio underneath');
    assert.equal(modalCheck.closeSecondOk, true, 'second unnamed closeOverlay closes brushStudio');
    assert.deepEqual(modalCheck.remainingModals, [], 'no modals remain open');

    // 3. Floating panel (z-index 2) over regular panel + Findings 1–4 & 6 regressions in real Chrome.
    const stackPanels = [
      {
        id: 'float-top',
        floating: true,
        at: { x: 0.15, y: 0.2 },
        parts: [{ id: 'c-float', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
      },
      {
        id: 'reg-under',
        at: { x: 0.15, y: 0.2 },
        parts: [
          { id: 'c-reg', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } },
          { id: 'c-swatch', kind: 'color:swatch', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
        ]
      },
      {
        id: 'c-swatch-folder',
        owner: 'c-swatch',
        at: { x: 0, y: 0 },
        parts: [{ id: 'c-wheel', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 2 } }]
      },
      {
        id: 'guard-panel',
        at: { x: 0.55, y: 0.2 },
        parts: [
          { id: 'c-undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
          { id: 'c-redo', kind: 'action:redo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } },
          { id: 'c-size', kind: 'value:size', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
        ]
      }
    ];
    await storeBoard(page, 5, stackPanels);
    await page.reload();
    await waitForBoard(page);
    await waitForDebugApi(page);

    const overlapAndGuards = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      // Derive overlap point purely from DOM bounding rects of the two mounted parts.
      const floatRect = document.querySelector('[data-part="c-float"]').getBoundingClientRect();
      const regRect = document.querySelector('[data-part="c-reg"]').getBoundingClientRect();
      const probe = {
        x: (Math.max(floatRect.left, regRect.left) + Math.min(floatRect.right, regRect.right)) / 2,
        y: (Math.max(floatRect.top, regRect.top) + Math.min(floatRect.bottom, regRect.bottom)) / 2
      };
      const domHitPart = document.elementFromPoint(probe.x, probe.y)?.closest('[data-part]')?.dataset.part ?? null;
      const apiHit = api.hitTest(probe);

      // Guard checks: live move/resize, missing fileMenu, malformed inputs, bogus swatchPanel, closed folder drop.
      const liveMove = await api.act({ type: 'movePart', partId: 'c-undo', cell: { column: 1, row: 0 } });
      const liveResize = await api.act({ type: 'resizePart', partId: 'c-size', span: { columns: 3, rows: 1 } });
      const missingFileMenu = await api.act({ type: 'openOverlay', overlay: 'fileMenu' });
      const badCell = await api.act({ type: 'movePart', partId: 'c-undo', cell: null });
      const badSpan = await api.act({ type: 'resizePart', partId: 'c-size', span: null });
      const badPartIds = await api.act({ type: 'selectPart', partId: null, partIds: 1 });

      await api.act({ type: 'setEditing', editing: true });
      const bogusSwatch = await api.act({ type: 'openOverlay', overlay: 'swatchPanel', partId: 'c-undo' });
      const hasBogusPanel = api.getUiState().panels.some((panel) => panel.id === 'c-undo-panel');
      const closedFolderMove = await api.act({
        type: 'movePart',
        partId: 'c-undo',
        panelId: 'c-swatch-folder',
        cell: { column: 0, row: 2 }
      });
      const hiddenMulti = await api.act({ type: 'selectPart', partId: null, partIds: ['c-undo', 'c-wheel'] });
      const unselectedResize = await api.act({ type: 'resizePart', partId: 'c-size', span: { columns: 3, rows: 1 } });

      return {
        domHitPart,
        apiHit,
        liveMove,
        liveResize,
        missingFileMenu,
        badCell,
        badSpan,
        badPartIds,
        bogusSwatch,
        hasBogusPanel,
        closedFolderMove,
        hiddenMulti,
        unselectedResize
      };
    });

    assert.equal(overlapAndGuards.domHitPart, 'c-float', 'Chrome hits floating part over regular part');
    assert.equal(overlapAndGuards.apiHit.target, 'part', 'hitTest hits part at floating overlap');
    assert.equal(overlapAndGuards.apiHit.nodeId, 'part:c-float', 'hit identifies the registered floating part');
    assert.equal(overlapAndGuards.apiHit.partId, 'c-float', 'hitTest reports floating part over covered regular part');
    assert.equal(overlapAndGuards.liveMove.error?.code, 'precondition_failed', 'movePart refuses live mode');
    assert.equal(overlapAndGuards.liveResize.error?.code, 'precondition_failed', 'resizePart refuses live mode');
    assert.equal(overlapAndGuards.missingFileMenu.error?.code, 'precondition_failed', 'fileMenu refuses missing File tile');
    assert.equal(overlapAndGuards.badCell.error?.code, 'invalid_action', 'cell: null returns invalid_action');
    assert.equal(overlapAndGuards.badSpan.error?.code, 'invalid_action', 'span: null returns invalid_action');
    assert.equal(overlapAndGuards.badPartIds.error?.code, 'invalid_action', 'partIds: 1 returns invalid_action');
    assert.equal(overlapAndGuards.bogusSwatch.error?.code, 'precondition_failed', 'swatchPanel refuses non-swatch');
    assert.equal(overlapAndGuards.hasBogusPanel, false, 'bogus swatchPanel creates no fake panel');
    assert.equal(
      overlapAndGuards.closedFolderMove.error?.code,
      'precondition_failed',
      'movePart refuses closed swatch folder'
    );
    assert.equal(overlapAndGuards.hiddenMulti.error?.code, 'precondition_failed', 'multi-select refuses hidden part');
    assert.equal(
      overlapAndGuards.unselectedResize.error?.code,
      'precondition_failed',
      'resizePart refuses unselected tile'
    );

    // Finding 2 in real Chrome: hold a real mouse drag on `c-undo` and verify `removePart('c-redo')` returns `busy`.
    const undoBox = await page.locator('[data-part="c-undo"]').boundingBox();
    await page.mouse.move(undoBox.x + undoBox.width / 2, undoBox.y + undoBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(undoBox.x + 120, undoBox.y + 180, { steps: 6 });
    const busyWhileDragging = await page.evaluate(() =>
      window.__paintLegoDebug.act({ type: 'removePart', partId: 'c-redo' })
    );
    await page.mouse.up();
    assert.equal(busyWhileDragging.ok, false, 'removePart refuses while a real drag owns the board');
    assert.equal(busyWhileDragging.error?.code, 'busy', 'removePart returns typed busy error during active drag');
    const redoStillPresent = await page.locator('[data-part="c-redo"]').count();
    assert.equal(redoStillPresent, 1, 'c-redo remains intact after busy refusal and drag release');

    // 4. Independent pointer-gesture parity in Chrome for move, resize, and spawn on an identical fixture (Finding 9).
    const gestureFixture = [
      {
        id: 'p1',
        at: { x: 0.08, y: 0.15 },
        parts: [
          { id: 'f-options', kind: 'action:options', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
          { id: 'f-undo', kind: 'action:undo', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } },
          { id: 'f-size', kind: 'value:size', cell: { column: 2, row: 0 }, span: { columns: 1, rows: 1 } }
        ]
      },
      {
        id: 'p2',
        at: { x: 0.42, y: 0.15 },
        parts: [
          { id: 'f-redo', kind: 'action:redo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } },
          { id: 'f-fill', kind: 'action:fill', cell: { column: 1, row: 0 }, span: { columns: 1, rows: 1 } }
        ]
      }
    ];

    // --- Run A: Real Playwright mouse gestures ---
    await storeBoard(page, 5, gestureFixture);
    await page.reload();
    await waitForBoard(page);
    await waitForDebugApi(page);
    await enterEdit(page);

    // Move `f-undo` from `p1` onto `p2` cell (0, 0) via real mouse drag + join dwell.
    const fUndoBox = await page.locator('[data-part="f-undo"]').boundingBox();
    const fRedoBox = await page.locator('[data-part="f-redo"]').boundingBox();
    await page.mouse.move(fUndoBox.x + 16, fUndoBox.y + 16);
    await page.mouse.down();
    await page.mouse.move(fRedoBox.x + 16, fRedoBox.y + 16, { steps: 10 });
    await page.waitForTimeout(750);
    await page.mouse.up();
    await waitForPartAnimations(page);
    const userAfterMove = normalizeBoard(await page.evaluate(() => window.__paintLegoDebug.getUiState()));

    // Select `f-size` and drag its corner Resize handle +3 columns (1x1 -> 4x1).
    await page.locator('[data-part="f-size"]').click();
    const resizeHandle = page.locator('[aria-label="Resize"]');
    await resizeHandle.waitFor();
    const handleBox = await resizeHandle.boundingBox();
    const pitch = await page.evaluate(() => window.__paintLegoDebug.getUiState().board.pitch);
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + handleBox.width / 2 + 3 * pitch, handleBox.y + handleBox.height / 2, {
      steps: 8
    });
    await page.mouse.up();
    await waitForPartAnimations(page);
    const userAfterResize = normalizeBoard(await page.evaluate(() => window.__paintLegoDebug.getUiState()));

    // Open Parts catalog and drag `Lasso` (`action:lasso`, 1×1) onto `p2` at cell (2, 0).
    const dialog = await openParts(page);
    const lassoTile = dialog.locator('[title="Lasso"]').first();
    await lassoTile.waitFor();
    const lassoBox = await lassoTile.boundingBox();
    const p2Origin = await page.evaluate(() => {
      const el = document.querySelector('[data-panel="p2"] [data-part="f-undo"]');
      const rect = el.getBoundingClientRect();
      return { x: rect.left, y: rect.top };
    });
    await page.mouse.move(lassoBox.x + lassoBox.width / 2, lassoBox.y + lassoBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(p2Origin.x + 2 * pitch + 16, p2Origin.y + 16, { steps: 12 });
    await page.waitForTimeout(750);
    await page.mouse.up();
    await dialog.waitFor({ state: 'detached' });
    await waitForPartAnimations(page);
    const userAfterSpawn = normalizeBoard(await page.evaluate(() => window.__paintLegoDebug.getUiState()));

    // --- Run B: Equivalent `act()` calls on the exact same fixture ---
    await storeBoard(page, 5, gestureFixture);
    await page.reload();
    await waitForBoard(page);
    await waitForDebugApi(page);

    const actAfterMove = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      await api.act({ type: 'setEditing', editing: true });
      const moved = await api.act({ type: 'movePart', partId: 'f-undo', panelId: 'p2', cell: { column: 0, row: 0 } });
      return { ok: moved.ok, state: moved.ok ? moved.state : null };
    });
    await waitForPartAnimations(page);
    assert.equal(actAfterMove.ok, true, 'act movePart succeeds');
    assert.deepEqual(
      normalizeBoard(actAfterMove.state),
      userAfterMove,
      'act movePart matches real Chrome pointer drag + dwell'
    );

    const actAfterResize = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      await api.act({ type: 'selectPart', partId: 'f-size' });
      const resized = await api.act({ type: 'resizePart', partId: 'f-size', span: { columns: 4, rows: 1 } });
      return { ok: resized.ok, state: resized.ok ? resized.state : null };
    });
    await waitForPartAnimations(page);
    assert.equal(actAfterResize.ok, true, 'act resizePart succeeds');
    assert.deepEqual(
      normalizeBoard(actAfterResize.state),
      userAfterResize,
      'act resizePart matches real Chrome corner handle drag'
    );

    const actAfterSpawn = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
      const spawned = await api.act({
        type: 'spawnPart',
        kind: 'action:lasso',
        panelId: 'p2',
        cell: { column: 2, row: 0 }
      });
      return { ok: spawned.ok, state: spawned.ok ? spawned.state : null };
    });
    await waitForPartAnimations(page);
    assert.equal(actAfterSpawn.ok, true, 'act spawnPart succeeds');
    assert.deepEqual(
      normalizeBoard(actAfterSpawn.state),
      userAfterSpawn,
      'act spawnPart matches real Chrome catalog drag + dwell'
    );

    const finalDomCheck = await page.evaluate(() => ({
      state: window.__paintLegoDebug.getUiState(),
      domParts: [...document.querySelectorAll('[data-part]')].map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          id: element.dataset.part,
          rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        };
      })
    }));
    assertIndependentDomParity(finalDomCheck.state, finalDomCheck.domParts, 'after act gesture parity sequence');

    assert.deepEqual(pageErrors, [], 'no uncaught page errors during LEGO debug verification');
    assert.deepEqual(strictWarnings, [], 'no STRICT_READ_UNTRACKED warnings during LEGO debug verification');
    console.log(
      'PASS __paintLegoDebug: independent DOM/elementFromPoint parity, modal/floating z-order, gesture parity, and guards'
    );
  } finally {
    await context.close();
  }
}

/**
 * Records the parts that run a height transition on the first animation frame where a `[data-part]` is visible and
 * the `frames - 1` frames after it, while the board's first layout settles. Reading visibility and animations flushes
 * style, so a transition a frame's layout would start shows up in that frame.
 */
async function recordFirstVisibleFrame(page, frames = 12) {
  await page.addInitScript((count) => {
    const heightTransitions = new Set();
    let parts = 0;
    let seen = 0;
    const tick = () => {
      const visible = [...document.querySelectorAll('[data-part]')].filter((part) =>
        part.checkVisibility({ visibilityProperty: true })
      );
      if (visible.length > 0 || seen > 0) {
        parts ||= visible.length;
        seen += 1;
        for (const part of visible) {
          if (part.getAnimations().some((animation) => animation.transitionProperty === 'height')) {
            heightTransitions.add(part.dataset.part);
          }
        }
      }

      if (seen >= count) {
        window.__legoFirstVisibleFrame = { parts, heightTransitions: [...heightTransitions] };
        return;
      }

      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, frames);
}

async function waitForDebugApi(page) {
  await page.waitForFunction(() => Boolean(window.__paintLegoDebug));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  // Part moves and resizes animate for 120 ms; let any still running finish before comparing DOM boxes with the API.
  await waitForPartAnimations(page);
}

async function waitForPartAnimations(page) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.target?.matches?.('[data-part]'))
        .map((animation) => animation.finished.catch(() => {}))
    );
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function normalizeBoard(state) {
  return state.panels
    .map((panel) => ({
      floating: panel.floating,
      dock: panel.dock ?? null,
      visible: panel.visible,
      parts: state.parts
        .filter((part) => part.panelId === panel.id)
        .map((part) => ({ kind: part.kind, cell: part.cell, look: part.look }))
        .sort((a, b) =>
          a.cell.row !== b.cell.row
            ? a.cell.row - b.cell.row
            : a.cell.column !== b.cell.column
              ? a.cell.column - b.cell.column
              : a.kind.localeCompare(b.kind)
        )
    }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function assertIndependentDomParity(state, domParts, label) {
  const visibleApiParts = state.parts.filter((part) => part.visible);
  assert.deepEqual(
    visibleApiParts.map((part) => part.id).sort(),
    domParts.map((part) => part.id).sort(),
    `${label}: visible API part ids must match mounted DOM [data-part] elements`
  );
  const domById = new Map(domParts.map((part) => [part.id, part.rect]));
  for (const part of visibleApiParts) {
    assert.ok(part.rect, `${label}: visible part ${part.id} must have a rect`);
    const domRect = domById.get(part.id);
    assert.ok(domRect, `${label}: visible part ${part.id} must exist in DOM`);
    assertRectsClose(part.rect, domRect, `${label} part ${part.id}`);
  }
}

function assertRectsClose(reported, dom, label) {
  for (const key of ['left', 'top', 'width', 'height']) {
    const delta = Math.abs(reported[key] - dom[key]);
    assert.ok(
      delta <= 1,
      `${label} ${key} mismatch: reported=${reported[key]}, dom=${dom[key]} (delta=${delta.toFixed(2)}px)`
    );
  }
}
