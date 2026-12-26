// @vitest-environment jsdom
import { newAdjustmentSettings } from '@app-game/paint-core/adjustments';
import { createDocument, type DocumentNode, type LayerAction } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import type { MaskView } from '../../../features/engine';
import { createLayerProperties } from '../../../features/properties';
import { createDocumentExtension } from './documentExtension';
import { createDocumentLayers } from './documentLayers';
import { LayersStripPart } from './LayersStripPart';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

it('marks only layers that are more than pixels in Photoshop, and tells what of them the canvas does not show', () => {
  const { popover, badge } = mount([
    raster('Paint', {}),
    raster('Title', { psd: { record: 1, content: 'text', effects: ['Drop Shadow', 'Stroke'], hidden: ['blend-if'] } }),
    raster('Glow', { psd: { record: 2, effects: ['Outer Glow'] } })
  ]);
  expect([badge('Paint'), badge('Title'), badge('Glow')]).toEqual([undefined, 'T', 'fx']);
  expect(popover('Paint').querySelector('[aria-label="Open Photoshop"]')).toBeNull();

  const title = popover('Title');
  const row = title.querySelector<HTMLButtonElement>('[aria-label="Open Photoshop"]')!;
  expect(row.textContent).toContain('Text, 3 not shown');
  row.click();
  flush();
  expect([...title.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
    'Drop Shadow',
    'Stroke',
    'Blend If'
  ]);
  // Following a layer without the page leaves it.
  expect(popover('Paint').querySelector('[aria-label="Open blend modes"]')).not.toBeNull();
});

it('names the effects a layer shows apart from those it only keeps', () => {
  const color: [number, number, number] = [0, 0, 0];
  const stroke = {
    kind: 'stroke',
    blend: 'normal',
    opacity: 1,
    color,
    position: 'outside',
    size: 3,
    replaces: true
  } as const;
  const { popover, badge } = mount([
    raster('Outlined', {
      effects: [stroke, { ...stroke, size: 6 }, { kind: 'colorOverlay', blend: 'normal', opacity: 1, color }],
      psd: { record: 0, effects: ['Bevel & Emboss'] }
    })
  ]);
  expect(badge('Outlined')).toBe('fx');
  const row = popover('Outlined').querySelector<HTMLButtonElement>('[aria-label="Open Photoshop"]')!;
  expect(row.textContent).toContain('Stroke, Color Overlay, 1 not shown');
  row.click();
  flush();
  const page = popover('Outlined');
  expect(page.querySelector('p')!.textContent).toBe('Effects: Stroke, Color Overlay. They follow what you paint.');
  expect([...page.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['Bevel & Emboss']);
});

it('adds effects to a layer, changes them, switches them off and deletes them', () => {
  const { popover, action, previewEffects, drawing } = mount([raster('Paint', {})]);
  const element = popover('Paint');
  const click = (label: string) => {
    const button = [...element.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) => candidate.getAttribute('aria-label') === label || candidate.textContent === label
    );
    button!.click();
    flush();
  };
  const effects = () => drawing.state().nodes[0]!.effects!;
  click('Effects');
  click('+ Stroke');
  expect(effects()).toMatchObject([{ kind: 'stroke', size: 4 }]);
  click('Use the brush color');
  expect(effects()).toMatchObject([{ color: [10, 20, 30] }]);

  // The popover goes on to the new effect; a drag previews and commits once.
  const size = element.querySelector<HTMLElement>('[role="slider"][aria-label="Size"]')!;
  size.getBoundingClientRect = () => ({ left: 0, top: 0, width: 98, height: 20 }) as DOMRect;
  const calls = action.mock.calls.length;
  press(size, 'pointerdown', 0);
  press(window, 'pointermove', 20);
  expect(previewEffects).toHaveBeenLastCalledWith('Paint', [expect.objectContaining({ size: 11 })]);
  press(window, 'pointerup', 20);
  flush();
  expect(action).toHaveBeenCalledTimes(calls + 1);
  expect(effects()).toMatchObject([{ size: 11 }]);

  click('Effects');
  click('+ Drop Shadow');
  click('Effects');
  // The shadow is under the stroke, wherever it was added.
  expect(effects().map(({ kind }) => kind)).toEqual(['dropShadow', 'stroke']);
  expect(element.querySelector('[aria-label="Add effect"]')!.textContent).not.toContain('Stroke');
  click('Hide Stroke');
  expect(effects()[1]).toMatchObject({ kind: 'stroke', hidden: true, size: 11 });
  click('Show Stroke');
  expect(effects()[1]).not.toHaveProperty('hidden');

  click('Open Stroke');
  click('Center');
  expect(effects()[1]).toMatchObject({ position: 'center', replaces: true });
  click('Delete Stroke');
  expect(effects().map(({ kind }) => kind)).toEqual(['dropShadow']);
  click('Open Drop Shadow');
  click('Delete Drop Shadow');
  expect(effects()).toEqual([]);
});

it('offers Fill only where it differs from Opacity', () => {
  const { popover, action } = mount([
    raster('Paint', {}),
    raster('Dodge', { blend: 'color-dodge' }),
    raster('Styled', { psd: { record: 0, effects: ['Stroke'] } })
  ]);
  const fill = (name: string) => {
    const element = popover(name);
    // The popover stays on its page while it follows another layer.
    element.querySelector<HTMLButtonElement>('[aria-label="Open blend modes"]')?.click();
    flush();
    return element.querySelector<HTMLElement>('[role="slider"][aria-label="Fill"]');
  };
  expect(fill('Paint')).toBeNull();
  expect(fill('Styled')).not.toBeNull();
  const slider = fill('Dodge')!;
  slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  expect(action).toHaveBeenLastCalledWith({ type: 'update', id: 'Dodge', patch: { fill: 0.95 } });
});

it('shows an adjustment without the controls of pixels', () => {
  const ramp = new Uint8Array(1024);
  const { popover, badge } = mount([
    raster('Paint', {}),
    raster('Curves 1', { adjustment: { ramp }, psd: { record: 0, content: 'adjustment', label: 'Curves' } })
  ]);
  const element = popover('Curves 1');
  expect(badge('Curves 1')).toBe('Adj');
  expect(element.querySelector('[aria-label="Open Photoshop"]')!.textContent).toContain('Curves');
  const toggles = [...element.querySelectorAll('[aria-label="Layer quick toggles"] button')].map(
    (button) => button.textContent
  );
  expect(toggles).toEqual(['↳Clip', '◐Mask']);
});

it('opens an editable adjustment on its settings, previews a drag and commits it once', () => {
  const settings = newAdjustmentSettings('hueSaturation');
  const { popover, badge, action, preview, drawing, refresh } = mount([
    raster('Paint', {}),
    raster('Hue', {
      adjustment: { ramp: new Uint8Array(1024) },
      adjustmentSettings: settings,
      psd: { record: 0, content: 'adjustment', label: 'Hue/Saturation' }
    })
  ]);
  // The engine makes the colors; the settings are what matters here.
  action.mockImplementation((change) => {
    if (change.type === 'adjust') {
      drawing.setAdjustment(change.id, change.settings, { ramp: new Uint8Array(1024) });
      refresh();
    } else {
      drawing.changeLayer(change);
    }
  });
  const element = popover('Hue');
  expect(badge('Hue')).toBeUndefined();
  action.mockClear();
  const hue = element.querySelector<HTMLElement>('[role="slider"][aria-label="Hue"]')!;
  expect([hue.getAttribute('aria-valuemin'), hue.getAttribute('aria-valuemax')]).toEqual(['-180', '180']);
  hue.getBoundingClientRect = () => new DOMRect(0, 0, 360, 34);
  press(hue, 'pointerdown', 180);
  press(window, 'pointermove', 240);
  press(window, 'pointermove', 270);
  expect(preview.mock.calls.map(([, next]) => next.master[0])).toEqual([0, 60, 90]);
  expect(action).not.toHaveBeenCalled();
  press(window, 'pointerup', 270);
  flush();
  expect(action).toHaveBeenCalledExactlyOnceWith({
    type: 'adjust',
    id: 'Hue',
    settings: { ...settings, master: [90, 0, 0] }
  });
  expect(hue.getAttribute('aria-valuenow')).toBe('90');

  // Released where it began, a drag takes its preview back and commits nothing.
  press(hue, 'pointerdown', 270);
  press(window, 'pointerup', 270);
  flush();
  expect(action).toHaveBeenCalledOnce();
  expect(preview).toHaveBeenLastCalledWith('Hue', undefined);
  drawing.undo();
  refresh();
  flush();
  expect(hue.getAttribute('aria-valuenow')).toBe('0');
});

it('adds an adjustment to a layer from its properties, clipped to it', () => {
  const { popover, action } = mount([raster('Paint', {}), raster('Top', {})]);
  action.mockImplementation(() => undefined);
  const element = popover('Paint');
  [...element.querySelectorAll('button')].find((button) => button.textContent === 'Effects')!.click();
  flush();
  [...element.querySelectorAll('button')].find((button) => button.textContent === 'Curves')!.click();
  expect(action).toHaveBeenLastCalledWith({
    type: 'add-adjustment',
    settings: newAdjustmentSettings('curves'),
    place: { parentId: null, anchorId: 'Paint', side: 'above' },
    clipping: true
  });
});

function press(target: EventTarget, type: string, clientX: number) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 10, pointerId: 3 }));
  flush();
}

function raster(id: string, patch: Partial<DocumentNode>): DocumentNode {
  return { id, name: id, visible: true, opacity: 1, blend: 'normal', tiles: new Map(), ...patch } as DocumentNode;
}

/** Mounts the strip over a drawing of `nodes`. */
function mount(nodes: DocumentNode[]) {
  const drawing = createDocument();
  drawing.replace(nodes, nodes[0]!.id);
  const [state, setState] = createSignal(drawing.state());
  const [maskView] = createSignal<MaskView>({ overlay: false, paint: 'reveal' });
  const action = vi.fn((change: LayerAction) => {
    drawing.changeLayer(change);
    setState(drawing.state());
  });
  const preview = vi.fn();
  const previewEffects = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => {
    const properties = createLayerProperties({ state });
    const model = createDocumentLayers({
      layers: {
        state,
        ready: () => true,
        wantThumbnails: () => () => undefined,
        thumbnail: () => undefined,
        maskView
      },
      send: action,
      view: () => undefined,
      previewAdjustment: preview,
      previewEffects,
      brushColor: () => [10, 20, 30],
      thumbnails: () => false,
      layerProperties: {
        bind: ((address: { layerId: string; field: keyof ReturnType<typeof properties.layer> }) =>
          properties.layer(address.layerId)[address.field]) as Parameters<
          typeof createDocumentLayers
        >[0]['layerProperties']['bind']
      }
    });
    const extension = createDocumentExtension({ state, blendPictures: undefined }, model);
    return <LayersStripPart model={model} extension={extension} wide={false} interactive />;
  }, host);
  flush();
  const tile = (name: string) => host.querySelector<HTMLElement>(`[data-layer-tile="${name}"]`)!;
  return {
    action,
    preview,
    previewEffects,
    drawing,
    refresh: () => setState(drawing.state()),
    badge: (name: string) => tile(name).querySelector('[class*="originBadge"]')?.textContent,
    /** Opens the properties of `name`. */
    popover(name: string) {
      tile(name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      flush();
      return document.querySelector<HTMLElement>('[role="dialog"]')!;
    }
  };
}
