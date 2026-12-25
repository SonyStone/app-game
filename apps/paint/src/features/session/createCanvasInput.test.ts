import { describe, expect, it, vi } from 'vitest';
import type { ActiveModal } from '@app-game/paint-core/operations/modal';
import type { CanvasAction } from '../canvas';
import { createSessionCanvasRouter } from './createCanvasInput';

const pen = { altKey: false, pointerType: 'pen' };
const altPen = { altKey: true, pointerType: 'pen' };
const contact = { pressure: 1, altKey: false, shiftKey: false };

function action(enabled = false) {
  return {
    enabled: vi.fn<CanvasAction['enabled']>(() => enabled),
    run: vi.fn<CanvasAction['run']>(),
    move: vi.fn<NonNullable<CanvasAction['move']>>(),
    end: vi.fn<NonNullable<CanvasAction['end']>>()
  };
}

describe('createSessionCanvasRouter', () => {
  it('declares routes in explicit priority order with documented rules', () => {
    const router = createSessionCanvasRouter({
      mixer: action(),
      colorPicker: action(),
      layerPicker: action(),
      transform: action(),
      hiddenLayer: action(),
      localUndo: action(),
      fill: action(),
      gradient: action()
    }, () => new Set());

    expect(router.routes.map((route) => route.id)).toEqual([
      'color-picker',
      'layer-picker',
      'transform',
      'hidden-layer',
      'mixer',
      'local-undo',
      'fill',
      'gradient'
    ]);
    expect(router.routes.every((route) => typeof route.priority === 'string' && route.priority.length > 0)).toBe(true);
  });

  it('gives the color picker priority over transform, and transform priority over a Mixer load', () => {
    const mixer = action(true);
    const colorPicker = action(true);
    const transform = action(true);
    const active = new Set<ActiveModal>(['transform']);
    const router = createSessionCanvasRouter({
      mixer,
      colorPicker,
      layerPicker: action(),
      transform,
      hiddenLayer: action(false),
      localUndo: action(true),
      fill: action(true),
      gradient: action(true)
    }, () => active);

    expect(router.enabled(altPen)).toBe(true);
    router.run({ x: 1, y: 1 }, contact);
    expect(router.activeRoute()).toBe('color-picker');
    expect(colorPicker.run).toHaveBeenCalledTimes(1);
    router.end!(false);

    colorPicker.enabled.mockReturnValue(false);
    expect(router.enabled(pen)).toBe(true);
    router.run({ x: 2, y: 2 }, contact);
    expect(router.activeRoute()).toBe('transform');
    expect(transform.run).toHaveBeenCalledTimes(1);
    router.end!(false);

    transform.enabled.mockReturnValue(false);
    active.clear();
    expect(router.enabled(altPen)).toBe(true);
    router.run({ x: 3, y: 3 }, contact);
    expect(router.activeRoute()).toBe('mixer');
    expect(mixer.run).toHaveBeenCalledTimes(1);
    router.end!(false);
  });

  it('routes local-undo ahead of fill and gradient when higher routes are inactive', () => {
    const localUndo = action(true);
    const fill = action(true);
    const router = createSessionCanvasRouter({
      mixer: action(false),
      colorPicker: action(false),
      layerPicker: action(),
      transform: action(false),
      hiddenLayer: action(false),
      localUndo,
      fill,
      gradient: action(true)
    }, () => new Set());

    expect(router.enabled(pen)).toBe(true);
    router.run({ x: 10, y: 10 }, contact);
    expect(router.activeRoute()).toBe('local-undo');
    expect(localUndo.run).toHaveBeenCalledTimes(1);
    expect(fill.run).not.toHaveBeenCalled();
  });
});
