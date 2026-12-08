// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createRoot, flush } from 'solid-js';
import { afterEach, describe, expect, it } from 'vitest';
import { findNode } from '@app-game/paint/lego/layers-strip';
import { LayersPrototype } from './LayersPrototype';
import { createMockLayers } from './mockLayers';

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
