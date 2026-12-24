// @vitest-environment jsdom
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
      thumbnails: () => false,
      layerProperties: {
        bind: ((address: { layerId: string; field: keyof ReturnType<typeof properties.layer> }) =>
          properties.layer(address.layerId)[address.field]) as Parameters<
          typeof createDocumentLayers
        >[0]['layerProperties']['bind']
      }
    });
    const extension = createDocumentExtension(state, model);
    return <LayersStripPart model={model} extension={extension} wide={false} interactive />;
  }, host);
  flush();
  const tile = (name: string) => host.querySelector<HTMLElement>(`[data-layer-tile="${name}"]`)!;
  return {
    action,
    badge: (name: string) => tile(name).querySelector('[class*="originBadge"]')?.textContent,
    /** Opens the properties of `name`. */
    popover(name: string) {
      tile(name).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      flush();
      return document.querySelector<HTMLElement>('[role="dialog"]')!;
    }
  };
}
