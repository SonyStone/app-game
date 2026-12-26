// @vitest-environment jsdom
import { LayersStripPart } from '@app-game/paint/kit';
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPrototypeNode as findNode } from './layerExtras';
import { LayersPrototype } from './LayersPrototype';
import { createMockLayers, prototypeLayersModel } from './mockLayers';
import { prototypeExtension } from './prototypeExtension';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

function createTestLayers() {
  return createRoot((stop) => {
    dispose = stop;
    return createMockLayers();
  });
}

it('shows the simulated overlay only while the selected mask has its overlay enabled', () => {
  dispose = render(() => <LayersPrototype />, document.body);
  flush();
  const overlay = () => document.querySelector('[data-rubylith-overlay]');
  expect(overlay()).toBeNull();

  document.querySelector<HTMLButtonElement>('[aria-label="Select mask for Glow"]')!.click();
  flush();
  expect(overlay()).not.toBeNull();

  document.querySelector<HTMLButtonElement>('[aria-label="Red mask overlay"]')!.click();
  flush();
  expect(overlay()).toBeNull();
});

describe('mockLayers', () => {
  it('resolves the active layer when a command runs, so two commands in one event build on each other', () => {
    const service = createTestLayers();
    flush();

    service.addLayer();
    service.addMask();
    service.duplicate();
    flush();

    // The mask went to the layer the first command made active, and the copy carries it.
    expect(findNode(service.layers(), 'mock-layer-1')?.mask).toBeDefined();
    expect(findNode(service.layers(), 'mock-copy-2')?.mask).toBeDefined();
    expect(service.target()).toBe('layer');
  });

  it('seeds a realistic PSD layer tree with SVG thumbnails', () => {
    const service = createTestLayers();
    expect(service.totalCount()).toBe(10);
    expect(service.layers().map((node) => node.name)).toEqual(['Glow', 'Curves', 'Character', 'Background']);

    const character = findNode(service.layers(), 'group-character')!;
    expect(character.type).toBe('group');
    expect(character.blend).toBe('pass-through');
    expect(character.children?.map((child) => child.name)).toEqual(['Highlight', 'Shading', 'Face', 'Lineart']);

    const glow = findNode(service.layers(), 'layer-glow')!;
    expect(glow.blend).toBe('screen');
    expect(glow.opacity).toBe(75);
    expect(glow.colorTag).toBe('none');
    expect(glow.mask).toBeDefined();
    expect(glow.thumb!.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    expect(glow.mask!.thumb!.startsWith('data:image/svg+xml;utf8,')).toBe(true);
    expect(service.layers().every((node) => node.colorTag === 'none')).toBe(true);
  });

  it('supports layer CRUD, masks, Rubylith, Solo, multi-select, grouping, reorder/clip, Paper, and 30-step Undo/Redo', () => {
    const service = createTestLayers();

    // Add & update.
    service.addLayer();
    flush();
    const addedId = service.activeId();
    expect(service.totalCount()).toBe(11);

    service.update(addedId, { blend: 'overlay', opacity: 42, fill: 80, clipping: true, reference: true });
    flush();
    const updated = findNode(service.layers(), addedId)!;
    expect(updated.blend).toBe('overlay');
    expect(updated.opacity).toBe(42);
    expect(updated.fill).toBe(80);
    expect(updated.clipping).toBe(true);
    expect(updated.reference).toBe(true);

    // Mask lifecycle & Rubylith.
    service.addMask(addedId);
    flush();
    expect(service.target()).toBe('mask');
    expect(findNode(service.layers(), addedId)?.mask?.enabled).toBe(true);
    service.toggleMaskEnabled(addedId);
    flush();
    expect(findNode(service.layers(), addedId)?.mask?.enabled).toBe(false);
    service.invertMask(addedId);
    flush();
    expect(findNode(service.layers(), addedId)?.mask?.inverted).toBe(true);
    const beforeRuby = service.maskOverlay();
    service.toggleRubylith();
    flush();
    expect(service.maskOverlay()).toBe(!beforeRuby);
    service.setMaskBrush('hide');
    flush();
    expect(service.maskBrush()).toBe('hide');
    service.deleteMask(addedId);
    flush();
    expect(findNode(service.layers(), addedId)?.mask).toBeUndefined();
    expect(service.target()).toBe('layer');

    // Solo & Favorite blend modes.
    service.toggleSolo(addedId);
    flush();
    expect(service.soloId()).toBe(addedId);
    service.toggleSolo(addedId);
    flush();
    expect(service.soloId()).toBeUndefined();

    service.toggleFavoriteBlend('color-dodge');
    flush();
    expect(service.favoriteBlends()).toContain('color-dodge');
    service.toggleFavoriteBlend('color-dodge');
    flush();
    expect(service.favoriteBlends()).not.toContain('color-dodge');

    // Group drill-in & moveOutOfGroup.
    service.enterGroup('group-character');
    flush();
    expect(service.groupStack()).toEqual(['group-character']);
    service.moveOutOfGroup('layer-highlight');
    flush();
    expect(service.groupStack()).toEqual([]);
    expect(service.layers().some((node) => node.id === 'layer-highlight')).toBe(true);

    // Cycle guard: cannot drop parent group into its own child group.
    const beforeCycle = service.totalCount();
    service.reorder('group-character', 'group-face', 'into');
    flush();
    expect(service.totalCount()).toBe(beforeCycle);
    expect(findNode(service.layers(), 'group-character')).toBeDefined();

    // Clip drop sets clipping flag and places dragged layer right above target.
    service.reorder('layer-glow', 'layer-background', 'clip');
    flush();
    const glow = findNode(service.layers(), 'layer-glow')!;
    expect(glow.clipping).toBe(true);

    // Paper settings.
    service.setPaper({ color: '#26282e', label: 'Dark', visible: false });
    flush();
    expect(service.paper()).toEqual({ color: '#26282e', label: 'Dark', visible: false });

    // Undo / Redo & Reset demo.
    expect(service.canUndo()).toBe(true);
    const countBeforeUndo = service.totalCount();
    service.delete([addedId]);
    flush();
    expect(service.totalCount()).toBe(countBeforeUndo - 1);
    service.undo();
    flush();
    expect(service.totalCount()).toBe(countBeforeUndo);
    expect(service.canRedo()).toBe(true);
    service.redo();
    flush();
    expect(service.totalCount()).toBe(countBeforeUndo - 1);

    service.resetDemo();
    flush();
    expect(service.totalCount()).toBe(10);
    expect(service.canUndo()).toBe(false);
  });

  it('builds each command on the ones run earlier in the same event, undo included', () => {
    const service = createTestLayers();
    flush();
    const before = service.layers();

    const first = service.addLayer();
    const second = service.addLayer();
    service.undo();
    flush();

    expect(findNode(service.layers(), first)).toBeDefined();
    expect(findNode(service.layers(), second)).toBeUndefined();
    expect(service.canRedo()).toBe(true);

    service.undo();
    service.redo();
    service.undo();
    flush();
    expect(service.layers()).toEqual(before);
  });

  it('treats an update that changes nothing, or names a deleted layer, as no edit', () => {
    const service = createTestLayers();
    service.update('layer-glow', { name: 'Glow 2' });
    service.undo();
    flush();
    expect(service.canRedo()).toBe(true);
    const past = service.canUndo();

    service.update('layer-glow', { opacity: 75 });
    service.update('layer-glow', { opacity: 75.2, blend: 'screen', locks: { alpha: false } });
    service.update('no-such-layer', { opacity: 10 });
    flush();
    expect(service.canUndo()).toBe(past);
    expect(service.canRedo()).toBe(true);
  });

  it('keeps an unchanged opacity out of the history and the redo stack', () => {
    const service = createTestLayers();
    const opacity = prototypeLayersModel(service).properties('layer-glow').opacity;
    opacity.set(40);
    service.undo();
    flush();
    expect(service.canRedo()).toBe(true);

    opacity.set(opacity.read());
    opacity.set(75);
    expect(service.canRedo()).toBe(true);
    expect(service.canUndo()).toBe(false);
  });

  it('keeps an equal Blend If out of the history and the redo stack, whatever the order of its ranges', () => {
    const service = createTestLayers();
    service.update('layer-glow', { opacity: 40 });
    service.undo();
    flush();
    expect(service.canRedo()).toBe(true);

    service.update('layer-glow', { blendIf: { underlying: [0, 0, 255, 255], thisLayer: [0, 0, 255, 255] } });
    service.update('layer-glow', { locks: {} });
    flush();
    expect(service.canRedo()).toBe(true);
    expect(service.canUndo()).toBe(false);
  });

  it('caps local Undo history at 30 steps', () => {
    const service = createTestLayers();
    for (let i = 0; i < 35; i += 1) {
      service.addLayer();
    }
    flush();

    let undone = 0;
    while (service.canUndo()) {
      service.undo();
      flush();
      undone += 1;
    }

    expect(undone).toBe(30);
  });
});

describe('controls the prototype plugs into the layers strip', () => {
  /** The prototype's strip with Glow active and its properties popover open. */
  function openGlow(wide = false) {
    const layers = createTestLayers();
    layers.select('layer-glow', 'layer');
    flush();
    const stopLayers = dispose!;
    const stopView = render(
      () => (
        <LayersStripPart
          model={prototypeLayersModel(layers)}
          extension={prototypeExtension(layers)}
          wide={wide}
          interactive
        />
      ),
      document.body
    );
    dispose = () => {
      stopView();
      stopLayers();
    };
    flush();
    document.querySelector<HTMLButtonElement>('[aria-label="Layer properties for Glow"]')!.click();
    flush();
    const popover = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Layer properties: Glow"]')!;
    return { layers, popover, glow: () => findNode(layers.layers(), 'layer-glow')! };
  }

  const click = (popover: HTMLElement, label: string) => {
    popover.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click();
    flush();
  };
  const back = (popover: HTMLElement) => {
    [...popover.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === 'Layer properties')!
      .click();
    flush();
  };

  it('sets Fill from a vertical slider on the Blending page, next to Opacity', () => {
    const { popover, glow } = openGlow();
    click(popover, 'Open blend modes');

    // Every PSD mode, and the favourites once more at the top.
    expect(popover.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(27);
    const fill = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]')!;
    fill.getBoundingClientRect = () => new DOMRect(0, 0, 34, 200);
    pointer(fill, 'pointerdown', { x: 17, y: 50 });
    pointer(window, 'pointerup', { x: 17, y: 50 });
    expect(glow().fill).toBe(75);
    expect(popover.querySelector('[role="slider"][aria-label="Opacity"]')).not.toBeNull();
  });

  /** Moves the open popover to Curves, as a second tap on its tile does. */
  const switchToCurves = (layers: ReturnType<typeof createTestLayers>) => {
    layers.select('layer-curves', 'layer');
    flush();
    document.querySelector<HTMLButtonElement>('[aria-label="Layer properties for Curves"]')!.click();
    flush();
  };

  it('keeps a Fill drag on the layer it began on when the popover switches layers', () => {
    const { layers, popover, glow } = openGlow();
    click(popover, 'Open blend modes');
    const fill = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]')!;
    fill.getBoundingClientRect = () => new DOMRect(0, 0, 34, 200);
    const curvesFill = findNode(layers.layers(), 'layer-curves')!.fill;

    pointer(fill, 'pointerdown', { x: 17, y: 50 });
    switchToCurves(layers);
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Curves"]')).toBe(popover);
    pointer(window, 'pointerup', { x: 17, y: 50 });
    expect(glow().fill).toBe(75);
    expect(findNode(layers.layers(), 'layer-curves')!.fill).toBe(curvesFill);
  });

  it('keeps a Blend If drag on the layer it began on when the popover switches layers', () => {
    const { layers, popover, glow } = openGlow();
    click(popover, 'Open Blend If');
    const handle = popover.querySelector<HTMLElement>('[aria-label="This Layer black handle"]')!;
    const curvesBlendIf = findNode(layers.layers(), 'layer-curves')!.blendIf;

    pointer(handle, 'pointerdown', { x: 0, y: 0 });
    pointer(window, 'pointermove', { x: 40, y: 0 });
    switchToCurves(layers);
    pointer(window, 'pointermove', { x: 90, y: 0 });
    pointer(window, 'pointerup', { x: 90, y: 0 });
    expect(glow().blendIf!.thisLayer).toEqual([90, 90, 255, 255]);
    expect(findNode(layers.layers(), 'layer-curves')!.blendIf).toEqual(curvesBlendIf);
  });

  it('keeps a Fill gesture that changes nothing out of the history', () => {
    const { layers, popover } = openGlow();
    click(popover, 'Open blend modes');
    const fill = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]')!;
    fill.getBoundingClientRect = () => new DOMRect(0, 0, 34, 200);
    const undoable = layers.canUndo();

    pointer(fill, 'pointerdown', { x: 17, y: 0 });
    pointer(window, 'pointermove', { x: 17, y: 100 });
    pointer(window, 'pointermove', { x: 17, y: 0 });
    pointer(window, 'pointerup', { x: 17, y: 0 });
    expect(layers.canUndo()).toBe(undoable);
  });

  it('sets a Fill drag back to its start value when the layer was changed meanwhile', () => {
    const { layers, popover, glow } = openGlow();
    click(popover, 'Open blend modes');
    const fill = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]')!;
    fill.getBoundingClientRect = () => new DOMRect(0, 0, 34, 200);

    pointer(fill, 'pointerdown', { x: 17, y: 0 });
    layers.update('layer-glow', { fill: 30 });
    flush();
    pointer(window, 'pointermove', { x: 17, y: 100 });
    pointer(window, 'pointermove', { x: 17, y: 0 });
    pointer(window, 'pointerup', { x: 17, y: 0 });
    expect(glow().fill).toBe(100);
  });

  it('writes nothing for a Fill or Blend If drag whose layer was deleted meanwhile', () => {
    const { layers, popover } = openGlow();
    click(popover, 'Open blend modes');
    const fill = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]')!;
    fill.getBoundingClientRect = () => new DOMRect(0, 0, 34, 200);

    pointer(fill, 'pointerdown', { x: 17, y: 0 });
    layers.delete(['layer-glow']);
    flush();
    pointer(window, 'pointermove', { x: 17, y: 100 });
    pointer(window, 'pointerup', { x: 17, y: 100 });
    layers.undo();
    flush();
    expect(findNode(layers.layers(), 'layer-glow')).toBeDefined();
    expect(layers.canUndo()).toBe(false);
  });

  it('writes nothing for a Blend If drag whose layer was deleted meanwhile', () => {
    const { layers, popover } = openGlow();
    click(popover, 'Open Blend If');
    const handle = popover.querySelector<HTMLElement>('[aria-label="This Layer black handle"]')!;

    pointer(handle, 'pointerdown', { x: 0, y: 0 });
    layers.delete(['layer-glow']);
    flush();
    pointer(window, 'pointermove', { x: 40, y: 0 });
    pointer(window, 'pointerup', { x: 40, y: 0 });
    layers.undo();
    flush();
    expect(findNode(layers.layers(), 'layer-glow')).toBeDefined();
    expect(layers.canUndo()).toBe(false);
  });

  it('does not split a handle on the click that ends a drag, nor on the layer the popover moved to', () => {
    const { layers, popover, glow } = openGlow();
    click(popover, 'Open Blend If');
    const handle = () => popover.querySelector<HTMLElement>('[aria-label="This Layer black handle"]')!;
    const curvesBlendIf = findNode(layers.layers(), 'layer-curves')!.blendIf;

    pointer(handle(), 'pointerdown', { x: 0, y: 0 });
    pointer(window, 'pointermove', { x: 40, y: 0 });
    switchToCurves(layers);
    pointer(window, 'pointermove', { x: 90, y: 0 });
    pointer(window, 'pointerup', { x: 90, y: 0 });
    handle().click();
    flush();
    expect(findNode(layers.layers(), 'layer-curves')!.blendIf).toEqual(curvesBlendIf);
    expect(glow().blendIf!.thisLayer).toEqual([90, 90, 255, 255]);
    expect(popover.querySelector('[aria-label="This Layer black low"]')).toBeNull();
  });

  it('does not split a handle on the click that ends its drag after a keyboard click on the other handle', () => {
    const { popover, glow } = openGlow();
    click(popover, 'Open Blend If');
    const black = () => popover.querySelector<HTMLElement>('[aria-label="This Layer black handle"]')!;

    pointer(black(), 'pointerdown', { x: 0, y: 0 });
    pointer(window, 'pointermove', { x: 40, y: 0 });
    // A keyboard click on the other handle of the same scale, in the middle of the drag.
    popover.querySelector<HTMLElement>('[aria-label="This Layer white handle"]')!.click();
    flush();
    pointer(window, 'pointermove', { x: 90, y: 0 });
    pointer(window, 'pointerup', { x: 90, y: 0 });
    black().click();
    flush();
    expect(glow().blendIf!.thisLayer.slice(0, 2)).toEqual([90, 90]);
    expect(popover.querySelector('[aria-label="This Layer black low"]')).toBeNull();
  });

  it('splits the handle of the layer a tap began on, though the popover moved on before the click', () => {
    const { layers, popover, glow } = openGlow();
    click(popover, 'Open Blend If');
    const handle = () => popover.querySelector<HTMLElement>('[aria-label="This Layer black handle"]')!;
    const curvesBlendIf = findNode(layers.layers(), 'layer-curves')!.blendIf;

    pointer(handle(), 'pointerdown', { x: 0, y: 0 });
    pointer(window, 'pointerup', { x: 0, y: 0 });
    switchToCurves(layers);
    handle().click();
    flush();
    expect(glow().blendIf!.thisLayer[0]).not.toBe(glow().blendIf!.thisLayer[1]);
    expect(findNode(layers.layers(), 'layer-curves')!.blendIf).toEqual(curvesBlendIf);
  });

  it('keeps the other half of the ranges as it is now when a handle drag goes on after a split elsewhere', () => {
    const { popover, glow } = openGlow();
    click(popover, 'Open Blend If');
    const thisLayer = popover.querySelector<HTMLElement>('[aria-label="This Layer black handle"]')!;

    pointer(thisLayer, 'pointerdown', { x: 0, y: 0 });
    pointer(window, 'pointermove', { x: 40, y: 0 });
    // A second input splits an Underlying handle in the middle of the drag.
    click(popover, 'Underlying white handle');
    const split = glow().blendIf!.underlying;
    expect(split[2]).not.toBe(split[3]);
    pointer(window, 'pointermove', { x: 90, y: 0 });
    pointer(window, 'pointerup', { x: 90, y: 0 });
    expect(glow().blendIf!.thisLayer).toEqual([90, 90, 255, 255]);
    expect(glow().blendIf!.underlying).toEqual(split);
  });

  it('toggles the extra locks and Reference on a Locks page, shown on the row and the tile', () => {
    const { popover, glow } = openGlow();
    const row = popover.querySelector<HTMLButtonElement>('[aria-label="Open Locks"]')!;
    expect(row.textContent).toContain('Off');
    row.click();
    flush();

    const toggle = (label: string) =>
      [...popover.querySelectorAll<HTMLButtonElement>('button')].find(
        (button) => button.textContent?.trim() === label
      )!;
    toggle('Lock Pixels').click();
    flush();
    expect(glow().locks?.pixels).toBe(true);
    expect(toggle('Lock Pixels').getAttribute('aria-pressed')).toBe('true');
    toggle('Reference layer').click();
    flush();
    expect(glow().reference).toBe(true);

    const tile = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    expect(tile.textContent).toContain('Ref');
    expect(tile.querySelector('[aria-label="Locked"]')).not.toBeNull();
    back(popover);
    expect(popover.querySelector('[aria-label="Open Locks"]')!.textContent).toContain('Pixels, Ref');
  });

  it('tags a layer with a colour that the tile shows as a dot, and takes it off again', () => {
    const { popover, glow } = openGlow();
    click(popover, 'Open Color tag');
    click(popover, 'Tag Red');
    expect(glow().colorTag).toBe('red');
    const tile = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    expect(tile.querySelector('[data-strip-dot]')).not.toBeNull();
    back(popover);
    expect(popover.querySelector('[aria-label="Open Color tag"] [class*="navColorDot"]')).not.toBeNull();

    click(popover, 'Open Color tag');
    click(popover, 'Tag None');
    expect(glow().colorTag).toBe('none');
    expect(tile.querySelector('[data-strip-dot]')).toBeNull();
  });

  it('splits a Blend If handle on tap and resets the ranges from the page header', () => {
    const { popover, glow } = openGlow();
    expect(popover.querySelector('[aria-label="Open Blend If"]')!.textContent).toContain('Default');
    click(popover, 'Open Blend If');
    click(popover, 'This Layer black handle');
    const range = glow().blendIf!.thisLayer;
    expect(range[0]).not.toBe(range[1]);
    expect(popover.querySelector('[aria-label="This Layer black low"]')).not.toBeNull();
    [...popover.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.getAttribute('aria-label') === 'Reset')!
      .click();
    flush();
    expect(glow().blendIf!.thisLayer).toEqual([0, 0, 255, 255]);
    back(popover);
    expect(popover.querySelector('[aria-label="Open Blend If"]')!.textContent).toContain('Default');
  });

  it('shows the colour dot before a wide row’s name and Ref after its blend mode', () => {
    const { popover, layers } = openGlow(true);
    layers.update('layer-glow', { colorTag: 'blue', reference: true });
    flush();
    const row = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    expect(row.querySelector('[class*="colorDot"]')).not.toBeNull();
    expect(row.querySelector('[data-strip-dot]')).toBeNull();
    expect(row.textContent).toContain('Ref');
    expect(popover.isConnected).toBe(true);
  });
});

describe('what else the prototype plugs into the strip', () => {
  /** The prototype's narrow strip on its own mock layers, with Glow active. */
  function mountStrip() {
    const layers = createTestLayers();
    layers.select('layer-glow', 'layer');
    flush();
    const stopLayers = dispose!;
    const stopView = render(
      () => (
        <LayersStripPart
          model={prototypeLayersModel(layers)}
          extension={prototypeExtension(layers)}
          wide={false}
          interactive
        />
      ),
      document.body
    );
    dispose = () => {
      stopView();
      stopLayers();
    };
    flush();
    return layers;
  }

  it('opens the Paper popover beside its row, sets the tone, and hides it again when the row is pressed again', () => {
    // jsdom has no popovers: a stand-in keeps which are open, so that their teardown can be seen.
    const open = new WeakSet<Element>();
    const matches = Element.prototype.matches;
    Object.defineProperties(HTMLElement.prototype, {
      showPopover: {
        configurable: true,
        value: function (this: Element) {
          open.add(this);
        }
      },
      hidePopover: {
        configurable: true,
        value: function (this: Element) {
          open.delete(this);
        }
      }
    });
    Element.prototype.matches = function (this: Element, selector: string) {
      return selector === ':popover-open' ? open.has(this) : matches.call(this, selector);
    } as typeof matches;

    try {
      const layers = mountStrip();
      const row = document.querySelector<HTMLButtonElement>('button[aria-label="Paper settings"]')!;
      row.click();
      flush();
      const popover = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Paper settings"]')!;
      expect(popover).not.toBeNull();
      expect(open.has(popover)).toBe(true);

      [...popover.querySelectorAll<HTMLButtonElement>('button')]
        .find((button) => button.textContent === 'Dark')!
        .click();
      flush();
      expect(layers.paper()).toMatchObject({ label: 'Dark', color: '#26282e', visible: true });
      expect(row.textContent).toBe('Paper');

      row.click();
      flush();
      expect(document.querySelector('[role="dialog"][aria-label="Paper settings"]')).toBeNull();
      expect(open.has(popover)).toBe(false);
    } finally {
      Element.prototype.matches = matches;
      delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
      delete (HTMLElement.prototype as Partial<HTMLElement>).hidePopover;
    }
  });

  it('solos a layer on a long press of its eye, marks the eye, and ends the Solo on a short press', () => {
    vi.useFakeTimers();
    try {
      const layers = mountStrip();
      const eye = document.querySelector<HTMLButtonElement>('[aria-label="Toggle visibility for Curves"]')!;
      pointer(eye, 'pointerdown');
      vi.advanceTimersByTime(450);
      pointer(eye, 'pointerup');
      eye.click();
      flush();
      expect(layers.soloId()).toBe('layer-curves');
      expect(findNode(layers.layers(), 'layer-curves')!.visible).toBe(true);
      expect(eye.hasAttribute('data-marked')).toBe(true);

      eye.click();
      flush();
      expect(layers.soloId()).toBeUndefined();
      expect(eye.hasAttribute('data-marked')).toBe(false);
      expect(findNode(layers.layers(), 'layer-curves')!.visible).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stars blend modes as favourites, lists them in a section of their own, and clears a layer from the popover', () => {
    const layers = mountStrip();
    document.querySelector<HTMLButtonElement>('[aria-label="Layer properties for Glow"]')!.click();
    flush();
    const popover = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Layer properties: Glow"]')!;
    const thumb = findNode(layers.layers(), 'layer-glow')!.thumb;
    [...popover.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Clear')!
      .click();
    flush();
    expect(findNode(layers.layers(), 'layer-glow')!.thumb).not.toBe(thumb);

    popover.querySelector<HTMLButtonElement>('[aria-label="Open blend modes"]')!.click();
    flush();
    expect(layers.favoriteBlends()).not.toContain('color-dodge');
    expect(popover.querySelectorAll('[aria-label="Favorite Color Dodge"]')).toHaveLength(1);
    popover.querySelector<HTMLButtonElement>('[aria-label="Favorite Color Dodge"]')!.click();
    flush();
    expect(layers.favoriteBlends()).toContain('color-dodge');
    expect(popover.querySelectorAll('[aria-label="Favorite Color Dodge"]')).toHaveLength(2);
    expect(popover.querySelectorAll('[role="option"]').length).toBeGreaterThanOrEqual(28);
  });
});

function pointer(target: EventTarget, type: string, options: { x?: number; y?: number } = {}) {
  const event = new MouseEvent(type, {
    clientX: options.x ?? 0,
    clientY: options.y ?? 0,
    button: 0,
    bubbles: true,
    cancelable: true
  });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
  target.dispatchEvent(event);
  flush();
}
