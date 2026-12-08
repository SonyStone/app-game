// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { maxSpan, resizePart } from '../board';
import { createGrid, defaultCell, GridContext } from '../grid';
import { partDefinition } from '../parts';
import { FolderButtonPart, LayerOpenerPart } from './LayerOpenerPart';
import { LayersStripPart } from './LayersStripPart';
import { defaultBlendIf, emptyLocks, findNode, psdBlendModes, type LayerNode, type LayersModel } from './layersModel';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe('LayersStripPart', () => {
  it('switches between narrow strip drill-in and wide indented tree with side-by-side mask thumbnails', () => {
    const model = createLayers();

    // 1) Strip mode: top-level tiles only, drill into Character group, then ‹ Back.
    mountStrip(model, false);
    expect(document.querySelectorAll('[data-layer-tile]')).toHaveLength(3);
    expect(document.querySelector('[data-layer-tile="layer-blush"]')).toBeNull();

    document.querySelector<HTMLButtonElement>('[aria-label="Open group Character"]')!.click();
    flush();
    expect(model.groups.stack()).toEqual(['group-character']);
    expect(document.querySelector('[data-layers-back]')?.textContent).toContain('Character');
    expect(document.querySelector('[data-layer-tile="layer-blush"]')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[data-layers-back]')!.click();
    flush();
    expect(model.groups.stack()).toEqual([]);

    dispose?.();
    document.body.replaceChildren();

    // 2) Wide mode: indented tree expanded by default with side-by-side mask thumbnail for Blush and Glow.
    mountStrip(model, true);
    expect(document.querySelector('[data-layer-tile="layer-blush"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Select mask for Blush"]')).not.toBeNull();

    document.querySelector<HTMLButtonElement>('[aria-label="Select mask for Blush"]')!.click();
    flush();
    expect(model.activeId()).toBe('layer-blush');
    expect(model.masks.target()).toBe('mask');

    // Collapse Character hides its children in wide mode.
    document.querySelector<HTMLButtonElement>('[aria-label="Collapse Character"]')!.click();
    flush();
    expect(document.querySelector('[data-layer-tile="layer-blush"]')).toBeNull();
  });

  it('toggles layer/mask via corner badge and left swipe, and activates Solo on long-press of the eye', () => {
    vi.useFakeTimers();
    const model = createLayers();
    mountStrip(model, false);

    // Mask corner click toggles mask target on Glow.
    const maskBtn = document.querySelector<HTMLButtonElement>('[aria-label="Toggle mask target for Glow"]')!;
    maskBtn.click();
    flush();
    expect(model.activeId()).toBe('layer-glow');
    expect(model.masks.target()).toBe('mask');

    // Left swipe on Glow toggles back from mask → layer.
    const glowTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    pointerEvent(glowTile, 'pointerdown', { x: 80, y: 40, pointerId: 2, pointerType: 'touch' });
    pointerEvent(window, 'pointermove', { x: 20, y: 40, pointerId: 2, pointerType: 'touch' });
    pointerEvent(window, 'pointerup', { x: 20, y: 40, pointerId: 2, pointerType: 'touch' });
    expect(model.masks.target()).toBe('layer');

    // Long-press eye button enables Solo.
    const eyeBtn = document.querySelector<HTMLButtonElement>('[aria-label="Toggle visibility for Glow"]')!;
    pointerEvent(eyeBtn, 'pointerdown', { x: 10, y: 10, pointerId: 3, pointerType: 'touch' });
    vi.advanceTimersByTime(450);
    flush();
    pointerEvent(eyeBtn, 'pointerup', { x: 10, y: 10, pointerId: 3, pointerType: 'touch' });
    expect(model.solo.toggle).toHaveBeenCalledWith('layer-glow');
  });

  it('opens native LEGO LayerPropertiesPopover via second tap, hold, properties button or right-click, follows selection without flicker, and uses native sliders across all subpages', () => {
    vi.useFakeTimers();
    const model = createLayers();
    model.select('layer-glow');
    flush();
    mountStrip(model, false);

    // 1) A 300ms touch tap (past 220ms arm, before 480ms hold) is NOT eaten by drag — it acts as a clean tap.
    const glowTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    pointerEvent(glowTile, 'pointerdown', { x: 20, y: 20, pointerId: 4, pointerType: 'touch' });
    vi.advanceTimersByTime(300);
    flush();
    expect(glowTile.hasAttribute('data-armed')).toBe(true);
    expect(glowTile.hasAttribute('data-dragging')).toBe(false);
    pointerEvent(window, 'pointerup', { x: 20, y: 20, pointerId: 4, pointerType: 'touch' });

    const popover = document.querySelector<HTMLElement>('[role="dialog"][aria-label="Layer properties: Glow"]')!;
    expect(popover).not.toBeNull();
    expect(glowTile.hasAttribute('data-open')).toBe(true);

    // Zero native <input type="range"> elements: uses native LEGO pointer slider instead.
    expect(popover.querySelector('input[type="range"]')).toBeNull();
    const opacitySlider = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Opacity"]')!;
    expect(opacitySlider).not.toBeNull();
    opacitySlider.getBoundingClientRect = () => new DOMRect(0, 0, 200, 34);
    pointerEvent(opacitySlider, 'pointerdown', { x: 80, y: 17, pointerId: 5, pointerType: 'pen' });
    pointerEvent(window, 'pointerup', { x: 80, y: 17, pointerId: 5, pointerType: 'pen' });
    expect(findNode(model.layers(), 'layer-glow')?.opacity).toBe(40);

    // 2) Subpage: Blending (27 modes + vertical Opacity and Fill sliders).
    popover.querySelector<HTMLButtonElement>('[aria-label="Open blend modes"]')!.click();
    flush();
    const fillSlider = popover.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]')!;
    expect(fillSlider).not.toBeNull();
    fillSlider.getBoundingClientRect = () => new DOMRect(0, 0, 34, 200);
    pointerEvent(fillSlider, 'pointerdown', { x: 17, y: 50, pointerId: 6, pointerType: 'pen' });
    pointerEvent(window, 'pointerup', { x: 17, y: 50, pointerId: 6, pointerType: 'pen' });
    expect(findNode(model.layers(), 'layer-glow')?.fill).toBe(75);

    const options = [...popover.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options).toHaveLength(27);
    expect(options.map((button) => button.textContent)).not.toContainEqual(expect.stringContaining('Pass Through'));
    options.find((btn) => btn.textContent?.includes('Overlay'))!.click();
    flush();
    expect(findNode(model.layers(), 'layer-glow')?.blend).toBe('overlay');

    // Back to main -> open Mask subpage.
    popover.querySelector<HTMLButtonElement>('button')!.click();
    flush();
    popover.querySelector<HTMLButtonElement>('[aria-label="Open mask settings"]')!.click();
    flush();
    expect(popover.textContent).toContain('Invert mask');
    popover.querySelector<HTMLButtonElement>('button')!.click();
    flush();

    // Open Locks subpage.
    popover.querySelector<HTMLButtonElement>('[aria-label="Open Locks"]')!.click();
    flush();
    const lockPixelsBtn = [...popover.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Lock Pixels'
    )!;
    lockPixelsBtn.click();
    flush();
    expect(findNode(model.layers(), 'layer-glow')?.locks.pixels).toBe(true);
    popover.querySelector<HTMLButtonElement>('button')!.click();
    flush();

    // Open Color tag subpage.
    popover.querySelector<HTMLButtonElement>('[aria-label="Open Color tag"]')!.click();
    flush();
    popover.querySelector<HTMLButtonElement>('[aria-label="Tag Red"]')!.click();
    flush();
    expect(findNode(model.layers(), 'layer-glow')?.colorTag).toBe('red');
    popover.querySelector<HTMLButtonElement>('button')!.click();
    flush();

    // Open Blend If subpage -> tap black handle to split, then Reset.
    popover.querySelector<HTMLButtonElement>('[aria-label="Open Blend If"]')!.click();
    flush();
    popover.querySelector<HTMLButtonElement>('[aria-label="This Layer black handle"]')!.click();
    flush();
    const range = findNode(model.layers(), 'layer-glow')!.blendIf.thisLayer;
    expect(range[0]).not.toBe(range[1]);
    expect(popover.querySelector('[aria-label="This Layer black low"]')).not.toBeNull();
    expect(popover.querySelector('[aria-label="This Layer black high"]')).not.toBeNull();
    [...popover.querySelectorAll<HTMLButtonElement>('button')]
      .find((btn) => btn.textContent?.trim() === 'Reset')!
      .click();
    flush();
    expect(findNode(model.layers(), 'layer-glow')!.blendIf.thisLayer).toEqual([0, 0, 255, 255]);

    // 3) Popover follows selection when tapping another tile without closing.
    const curvesTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-curves"]')!;
    pointerEvent(curvesTile, 'pointerdown', { x: 20, y: 20, pointerId: 7, pointerType: 'pen' });
    pointerEvent(window, 'pointerup', { x: 20, y: 20, pointerId: 7, pointerType: 'pen' });
    expect(model.activeId()).toBe('layer-curves');
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Curves"]')).toBe(popover);

    // Tapping the anchored tile again closes the popover cleanly without flicker.
    pointerEvent(curvesTile, 'pointerdown', { x: 20, y: 20, pointerId: 8, pointerType: 'pen' });
    pointerEvent(window, 'pointerup', { x: 20, y: 20, pointerId: 8, pointerType: 'pen' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    pointerEvent(curvesTile, 'contextmenu', { button: 2 });
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Curves"]')).not.toBeNull();
    document.querySelector<HTMLButtonElement>('[aria-label="Layer properties for Curves"]')!.click();
    flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    // 4) Visible `⋯` button on the active tile opens properties, and 500ms hold opens properties directly.
    const propsBtn = document.querySelector<HTMLButtonElement>('[aria-label="Layer properties for Curves"]')!;
    expect(propsBtn).not.toBeNull();
    propsBtn.click();
    flush();
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Curves"]')).not.toBeNull();
    propsBtn.click();
    flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    pointerEvent(glowTile, 'pointerdown', { x: 20, y: 20, pointerId: 9, pointerType: 'touch' });
    vi.advanceTimersByTime(500);
    flush();
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Glow"]')).not.toBeNull();
    pointerEvent(window, 'pointerup', { x: 20, y: 20, pointerId: 9, pointerType: 'touch' });
    expect(document.querySelector('[role="dialog"][aria-label="Layer properties: Glow"]')).not.toBeNull();
  });

  it('groups layers on two-finger touch pinch with an Undo toast and supports right-swipe multi-select', () => {
    const model = createLayers();
    mountStrip(model, false);

    const glowTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    const curvesTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-curves"]')!;

    // Two-finger pinch across Glow and Curves.
    pointerEvent(glowTile, 'pointerdown', { x: 30, y: 20, pointerId: 10, pointerType: 'touch' });
    pointerEvent(curvesTile, 'pointerdown', { x: 30, y: 120, pointerId: 11, pointerType: 'touch' });
    pointerEvent(window, 'pointermove', { x: 30, y: 55, pointerId: 10, pointerType: 'touch' });
    pointerEvent(window, 'pointermove', { x: 30, y: 75, pointerId: 11, pointerType: 'touch' });
    pointerEvent(window, 'pointerup', { x: 30, y: 55, pointerId: 10, pointerType: 'touch' });
    pointerEvent(window, 'pointerup', { x: 30, y: 75, pointerId: 11, pointerType: 'touch' });

    const toast = document.querySelector<HTMLElement>('[role="status"]');
    expect(toast?.textContent).toContain('Grouped 2 layers');
    expect(model.groups.group).toHaveBeenCalledExactlyOnceWith(['layer-glow', 'layer-curves']);
    toast!.querySelector<HTMLButtonElement>('button')!.click();
    expect(model.localUndo.undo).toHaveBeenCalledTimes(1);

    // Right-swipe on Glow activates multi-select bar.
    const glowAfter = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    pointerEvent(glowAfter, 'pointerdown', { x: 10, y: 20, pointerId: 12, pointerType: 'touch' });
    pointerEvent(window, 'pointermove', { x: 60, y: 20, pointerId: 12, pointerType: 'touch' });
    pointerEvent(window, 'pointerup', { x: 60, y: 20, pointerId: 12, pointerType: 'touch' });
    expect(model.selection.ids()).toEqual(['layer-glow']);
    expect(document.querySelector('[role="toolbar"][aria-label="Selected layers"]')?.textContent).toContain('1 sel');
  });

  it('shows inline mask controls in strip and wide modes and lifts tiles for touch (220ms) and pen (10px) drags', () => {
    vi.useFakeTimers();
    const model = createLayers();
    model.masks.setTarget('layer-glow', 'mask');
    flush();

    // Narrow strip: compact B&W toggle, Red toggle, and exit button in the strip header.
    mountStrip(model, false);
    const stripMaskBar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Mask controls"]')!;
    expect(stripMaskBar).not.toBeNull();
    stripMaskBar.querySelector<HTMLButtonElement>('[data-mask-brush="reveal"]')!.click();
    flush();
    expect(model.masks.brush()).toBe('hide');

    // Touch hold 220ms arms (`data-armed`), moving >= 10px begins drag (`data-dragging`); pen vertical drag >= 10px drags immediately.
    const curvesTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-curves"]')!;
    pointerEvent(curvesTile, 'pointerdown', { x: 20, y: 20, pointerId: 20, pointerType: 'touch' });
    vi.advanceTimersByTime(225);
    flush();
    expect(curvesTile.hasAttribute('data-armed')).toBe(true);
    expect(curvesTile.hasAttribute('data-dragging')).toBe(false);
    pointerEvent(window, 'pointermove', { x: 20, y: 34, pointerId: 20, pointerType: 'touch' });
    expect(curvesTile.hasAttribute('data-dragging')).toBe(true);
    pointerEvent(window, 'pointerup', { x: 20, y: 34, pointerId: 20, pointerType: 'touch' });
    expect(curvesTile.hasAttribute('data-dragging')).toBe(false);

    pointerEvent(curvesTile, 'pointerdown', { x: 20, y: 20, pointerId: 21, pointerType: 'pen' });
    pointerEvent(window, 'pointermove', { x: 20, y: 34, pointerId: 21, pointerType: 'pen' });
    expect(curvesTile.hasAttribute('data-dragging')).toBe(true);
    pointerEvent(window, 'pointerup', { x: 20, y: 34, pointerId: 21, pointerType: 'pen' });

    // Wide mode: labeled Reveal / Hide buttons, Red toggle, and exit button.
    dispose?.();
    document.body.replaceChildren();
    mountStrip(model, true);
    const wideMaskBar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="Mask controls"]')!;
    const revealBtn = [...wideMaskBar.querySelectorAll<HTMLButtonElement>('button')].find(
      (btn) => btn.textContent?.trim() === 'Reveal'
    )!;
    revealBtn.click();
    flush();
    expect(model.masks.brush()).toBe('reveal');

    wideMaskBar.querySelector<HTMLButtonElement>('[aria-label="Exit mask mode"]')!.click();
    flush();
    expect(model.masks.target()).toBe('layer');
  });

  it('allows stretching a layers:strip panel well past 10 rows (up to maxSpan = 36)', () => {
    expect(maxSpan).toBe(36);
    const parts = [{ id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 8 } }];
    const tall = resizePart(parts, 'strip', { columns: 2, rows: 24 });
    expect(tall[0]!.span).toEqual({ columns: 2, rows: 24 });

    const clamped = resizePart(parts, 'strip', { columns: 2, rows: 50 });
    expect(clamped[0]!.span).toEqual({ columns: 2, rows: maxSpan });
  });

  it('stops following a tile press and a properties slider drag when the strip closes mid-press', () => {
    vi.useFakeTimers();
    const model = createLayers();
    model.select('layer-glow');
    flush();
    mountStrip(model, false);
    const glowTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-glow"]')!;
    pointerEvent(glowTile, 'pointerdown', { x: 20, y: 20, pointerId: 4, pointerType: 'touch' });
    vi.advanceTimersByTime(300);
    pointerEvent(window, 'pointerup', { x: 20, y: 20, pointerId: 4, pointerType: 'touch' });
    const slider = document.querySelector<HTMLElement>('[role="dialog"] [role="slider"][aria-label="Opacity"]')!;
    slider.getBoundingClientRect = () => new DOMRect(0, 0, 200, 34);
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    pointerEvent(slider, 'pointerdown', { x: 80, y: 17, pointerId: 5, pointerType: 'pen' });
    const curvesTile = document.querySelector<HTMLElement>('[data-layer-tile="layer-curves"]')!;
    pointerEvent(curvesTile, 'pointerdown', { x: 20, y: 20, pointerId: 6, pointerType: 'pen' });
    const followers = added.mock.calls
      .filter(([type]) => (type as string) === 'pointermove')
      .map(([, handler]) => handler);
    expect(followers).toHaveLength(2);

    dispose?.();
    dispose = undefined;
    const stopped = removed.mock.calls
      .filter(([type]) => (type as string) === 'pointermove')
      .map(([, handler]) => handler);
    expect(stopped).toEqual(expect.arrayContaining(followers));
    added.mockRestore();
    removed.mockRestore();
  });
});

describe('layers:opener, action:folder and registry definitions', () => {
  it('registers layers:strip, layers:opener, and action:folder with expected spans, looks, and owned panels', () => {
    const stripDef = partDefinition('layers:strip')!;
    expect(stripDef.defaultSpan).toEqual({ columns: 2, rows: 8 });
    expect(stripDef.looks?.auto({ width: 80, height: 240 })).toBe('strip');
    expect(stripDef.looks?.auto({ width: 180, height: 240 })).toBe('wide');

    const openerDef = partDefinition('layers:opener')!;
    expect(openerDef.defaultSpan).toEqual({ columns: 2, rows: 2 });
    expect(openerDef.owned?.parts).toHaveLength(1);
    expect(openerDef.owned?.parts[0]?.kind).toBe('layers:strip');

    const folderDef = partDefinition('action:folder')!;
    expect(folderDef.defaultSpan).toEqual({ columns: 1, rows: 1 });
    expect(folderDef.owned?.parts).toEqual([]);
  });

  it('renders LayerOpenerPart with layer count, mode/mask badge, and fires onOpen on click', () => {
    const model = createLayers();
    const onOpen = vi.fn();
    dispose = render(() => <LayerOpenerPart model={model} open={false} onOpen={onOpen} />, document.body);
    flush();

    const button = document.querySelector<HTMLButtonElement>('button')!;
    expect(button.getAttribute('aria-label')).toBe('Layers (4)');
    expect(button.textContent).toContain('M 62%');

    // Switching to mask target on Glow changes badge to MASK and adds data-mask.
    model.masks.setTarget('layer-glow', 'mask');
    flush();
    expect(button.hasAttribute('data-mask')).toBe(true);
    expect(button.textContent).toContain('MASK');

    button.click();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(button);
  });

  it('renders FolderButtonPart and invokes onOpen when clicked', () => {
    const onOpen = vi.fn();
    const grid = createGrid(() => defaultCell);
    dispose = render(
      () => (
        <GridContext value={grid}>
          <FolderButtonPart span={{ columns: 2, rows: 1 }} open={true} onOpen={onOpen} />
        </GridContext>
      ),
      document.body
    );
    flush();

    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Drawer button"]')!;
    expect(button.getAttribute('aria-expanded')).toBe('true');
    button.click();
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(button);
  });
});

function pointerEvent(
  target: EventTarget,
  type: string,
  options: {
    x?: number;
    y?: number;
    pointerId?: number;
    pointerType?: 'touch' | 'pen' | 'mouse';
    button?: number;
  } = {}
) {
  const event = new MouseEvent(type, {
    clientX: options.x ?? 0,
    clientY: options.y ?? 0,
    button: options.button ?? 0,
    bubbles: true,
    cancelable: true
  });
  Object.defineProperties(event, {
    pointerId: { value: options.pointerId ?? 1 },
    pointerType: { value: options.pointerType ?? 'pen' }
  });
  target.dispatchEvent(event);
  flush();
}

function mountStrip(model: LayersModel, wide = false, interactive = true) {
  dispose = render(() => <LayersStripPart model={model} wide={wide} interactive={interactive} />, document.body);
  flush();
}

/** Four nodes exercise both strip layouts. Structural commands are observed at the model boundary. */
function createLayers() {
  const node = (id: string, name: string): LayerNode => ({
    id,
    name,
    type: 'raster',
    visible: true,
    opacity: 100,
    fill: 100,
    blend: 'normal',
    clipping: false,
    reference: false,
    locks: emptyLocks(),
    colorTag: 'none',
    thumb: undefined,
    blendIf: defaultBlendIf()
  });
  const mask = { enabled: true, linked: true, inverted: false, thumb: undefined };
  const [layers, setLayers] = createSignal<LayerNode[]>([
    { ...node('layer-glow', 'Glow'), mask, blend: 'multiply', opacity: 62 },
    node('layer-curves', 'Curves'),
    { ...node('group-character', 'Character'), type: 'group', children: [{ ...node('layer-blush', 'Blush'), mask }] }
  ]);
  const [activeId, select] = createSignal('layer-glow');
  const [stack, setStack] = createSignal<string[]>([]);
  const [expandedIds, setExpandedIds] = createSignal(['group-character']);
  const [ids, setIds] = createSignal<string[]>([]);
  const [target, setTarget] = createSignal<'layer' | 'mask'>('layer');
  const [brush, setBrush] = createSignal<'reveal' | 'hide'>('reveal');

  return {
    layers,
    activeId,
    select,
    activeLayer: () => findNode(layers(), activeId()),
    totalCount: () => 4,
    capabilities: {
      blendModes: psdBlendModes,
      locks: ['alpha', 'pixels'],
      clipping: true,
      fill: true,
      blendIf: true,
      colorTags: true,
      reference: false,
      dropZones: ['before', 'after', 'into']
    },
    ready: () => true,
    update(id, patch) {
      setLayers((current) =>
        current.map((layer) =>
          layer.id === id ? { ...layer, ...patch, locks: { ...layer.locks, ...patch.locks } } : layer
        )
      );
    },
    addLayer: vi.fn(),
    duplicate: vi.fn(),
    canDelete: () => true,
    delete: vi.fn(),
    canMergeDown: () => true,
    mergeDown: vi.fn(),
    reorder: vi.fn(),
    groups: {
      stack,
      expandedIds,
      enter: (id) => setStack([id]),
      exit: () => setStack([]),
      toggleExpand: () => setExpandedIds([]),
      group: vi.fn(),
      moveOut: vi.fn(),
      add: vi.fn()
    },
    masks: {
      target,
      brush,
      setBrush,
      overlay: () => true,
      setTarget(id, value) {
        select(id);
        setTarget(value);
      },
      exit: () => setTarget('layer'),
      add: vi.fn(),
      toggleEnabled: vi.fn(),
      invert: vi.fn(),
      remove: vi.fn(),
      toggleOverlay: vi.fn()
    },
    selection: { ids, toggle: (id) => setIds([id]), clear: () => setIds([]), delete: vi.fn() },
    solo: { id: () => undefined, toggle: vi.fn() },
    localUndo: { canUndo: () => true, undo: vi.fn() }
  } satisfies LayersModel;
}
