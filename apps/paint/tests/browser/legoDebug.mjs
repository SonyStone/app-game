/* global window, document, requestAnimationFrame */
import assert from 'node:assert/strict';
import { waitForBoard } from './legoEditing.mjs';

/**
 * Verifies the dev-only LEGO UI introspection surface (`window.__paintLegoDebug`) in real Chrome:
 * reads live state, checks every visible part's DOM rect matches within 1 px, opens and closes the catalog modal
 * through `act()`, moves a part, and re-checks DOM rect and `hitTest` parity after the move settles.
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
    await page.goto(`${url}/`);
    await waitForBoard(page);
    await page.waitForFunction(() => Boolean(window.__paintLegoDebug));
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const initial = await page.evaluate(() => {
      const api = window.__paintLegoDebug;
      const state = api.getUiState();
      const domParts = Object.fromEntries(
        state.parts
          .filter((part) => part.visible)
          .map((part) => {
            const rect = document.querySelector(`[data-part="${CSS.escape(part.id)}"]`)?.getBoundingClientRect();
            return [
              part.id,
              rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
            ];
          })
      );
      const undo = state.parts.find((part) => part.id === 'ps-undo');
      const hitUndo = undo?.rect
        ? api.hitTest({ x: undo.rect.left + undo.rect.width / 2, y: undo.rect.top + undo.rect.height / 2 })
        : null;
      return { state, domParts, hitUndo };
    });

    assert.equal(initial.state.workspace.id, 'photoshop', 'fresh desktop session starts in photoshop workspace');
    assert.ok(initial.state.parts.length > 0, 'snapshot reports placed parts');
    assertAllVisiblePartRectsMatch(initial.state.parts, initial.domParts, 'initial load');
    assert.equal(initial.hitUndo?.target, 'part', 'hitTest at ps-undo center hits part');
    assert.equal(initial.hitUndo?.partId, 'ps-undo', 'hitTest identifies ps-undo');

    // Open the Parts catalog through `act()` and assert dialog DOM rect and hitTest parity within 1 px.
    const openedCatalog = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      const result = await api.act({ type: 'openOverlay', overlay: 'catalog', target: 'parts' });
      const dialog = document.querySelector('dialog[aria-label="Parts and Options"]');
      const rect = dialog?.getBoundingClientRect();
      const overlay = result.ok ? result.state.overlays.find((item) => item.name === 'catalog') : null;
      const hit = overlay?.rect
        ? api.hitTest({ x: overlay.rect.left + overlay.rect.width / 2, y: overlay.rect.top + overlay.rect.height / 2 })
        : null;
      return {
        ok: result.ok,
        overlay,
        domRect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
        hit
      };
    });

    assert.equal(openedCatalog.ok, true, 'openOverlay(catalog) succeeds');
    assert.ok(openedCatalog.overlay?.rect, 'catalog overlay reports a client rect');
    assert.ok(openedCatalog.domRect, 'catalog dialog is mounted in DOM');
    assertRectsClose(openedCatalog.overlay.rect, openedCatalog.domRect, 'catalog dialog');
    assert.equal(openedCatalog.hit?.target, 'overlay', 'hitTest inside catalog hits overlay');
    assert.equal(openedCatalog.hit?.overlay?.name, 'catalog', 'hitTest reports catalog overlay');

    const closedCatalog = await page.evaluate(() =>
      window.__paintLegoDebug.act({ type: 'closeOverlay', overlay: 'catalog' })
    );
    assert.equal(closedCatalog.ok, true, 'closeOverlay(catalog) succeeds');
    assert.equal(
      closedCatalog.state.overlays.some((overlay) => overlay.name === 'catalog'),
      false,
      'catalog overlay is removed after closeOverlay'
    );

    // Move `ps-undo` to a new cell on `ps-options`, wait for its CSS slide transition, and assert 1 px DOM parity.
    const afterMove = await page.evaluate(async () => {
      const api = window.__paintLegoDebug;
      const before = api.getUiState().parts.find((part) => part.id === 'ps-undo')?.rect;
      const result = await api.act({ type: 'movePart', partId: 'ps-undo', cell: { column: 0, row: 1 } });
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.target?.matches?.('[data-part]'))
          .map((animation) => animation.finished.catch(() => {}))
      );
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const settled = api.getUiState();
      const domParts = Object.fromEntries(
        settled.parts
          .filter((part) => part.visible)
          .map((part) => {
            const rect = document.querySelector(`[data-part="${CSS.escape(part.id)}"]`)?.getBoundingClientRect();
            return [
              part.id,
              rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null
            ];
          })
      );
      const moved = settled.parts.find((part) => part.id === 'ps-undo');
      const hitMoved = moved?.rect
        ? api.hitTest({ x: moved.rect.left + moved.rect.width / 2, y: moved.rect.top + moved.rect.height / 2 })
        : null;
      return { ok: result.ok, before, state: settled, domParts, hitMoved };
    });

    assert.equal(afterMove.ok, true, 'movePart(ps-undo) succeeds');
    const movedUndo = afterMove.state.parts.find((part) => part.id === 'ps-undo');
    assert.deepEqual(movedUndo?.cell, { column: 0, row: 1, columns: 1, rows: 1 }, 'ps-undo moved to (0, 1)');
    assert.ok(
      Math.abs(movedUndo.rect.left - afterMove.before.left) > 10 ||
        Math.abs(movedUndo.rect.top - afterMove.before.top) > 10,
      'ps-undo actually moved in client coordinates'
    );
    assertAllVisiblePartRectsMatch(afterMove.state.parts, afterMove.domParts, 'after movePart');
    assert.equal(afterMove.hitMoved?.target, 'part', 'hitTest at moved ps-undo hits part');
    assert.equal(afterMove.hitMoved?.partId, 'ps-undo', 'hitTest identifies moved ps-undo');

    assert.deepEqual(pageErrors, [], 'no uncaught page errors during LEGO debug verification');
    assert.deepEqual(strictWarnings, [], 'no STRICT_READ_UNTRACKED warnings during LEGO debug verification');
    console.log('PASS __paintLegoDebug: state, catalog act, movePart act, hitTest, and 1px DOM rect parity');
  } finally {
    await context.close();
  }
}

function assertAllVisiblePartRectsMatch(parts, domParts, label) {
  const visible = parts.filter((part) => part.visible);
  assert.ok(visible.length > 0, `${label}: expected visible parts`);
  for (const part of visible) {
    assert.ok(part.rect, `${label}: visible part ${part.id} must have a rect`);
    assert.ok(domParts[part.id], `${label}: visible part ${part.id} must exist in DOM`);
    assertRectsClose(part.rect, domParts[part.id], `${label} part ${part.id}`);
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
