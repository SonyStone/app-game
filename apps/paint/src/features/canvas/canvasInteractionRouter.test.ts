import { describe, expect, it, vi } from 'vitest';
import { createCanvasInteractionRouter, type CanvasAction } from './canvasInteractionRouter';

const pen = { altKey: false, pointerType: 'pen' };
const altPen = { altKey: true, pointerType: 'pen' };
const contact = { pressure: 0.5, altKey: false, shiftKey: false };

function stubAction(enabled = false) {
  return {
    enabled: vi.fn<(event: Pick<PointerEvent, 'altKey' | 'pointerType'>) => boolean>(() => enabled),
    run: vi.fn<CanvasAction['run']>(),
    move: vi.fn<NonNullable<CanvasAction['move']>>(),
    end: vi.fn<NonNullable<CanvasAction['end']>>()
  };
}

describe('createCanvasInteractionRouter', () => {
  it('routes to the highest-priority enabled route in declaration order', () => {
    const mixer = stubAction(true);
    const picker = stubAction(true);
    const router = createCanvasInteractionRouter([
      { id: 'mixer', priority: 'mixer pick wins over color picker', action: mixer },
      { id: 'color-picker', action: picker }
    ]);

    expect(router.routes.map((route) => route.id)).toEqual(['mixer', 'color-picker']);
    expect(router.enabled(altPen)).toBe(true);
    expect(mixer.enabled).toHaveBeenCalledWith(altPen);
    expect(picker.enabled).not.toHaveBeenCalled();

    router.run({ x: 1, y: 2 }, contact);
    expect(router.activeRoute()).toBe('mixer');
    expect(mixer.run).toHaveBeenCalledWith({ x: 1, y: 2 }, contact);
    expect(picker.run).not.toHaveBeenCalled();

    router.move!({ x: 3, y: 4 }, contact);
    router.end!(false);
    expect(mixer.move).toHaveBeenCalledWith({ x: 3, y: 4 }, contact);
    expect(mixer.end).toHaveBeenCalledWith(false);
    expect(router.activeRoute()).toBeUndefined();
  });

  it('skips disabled routes until one accepts the pointer', () => {
    const first = stubAction(false);
    const second = stubAction(true);
    const third = stubAction(true);
    const router = createCanvasInteractionRouter([
      { id: 'first', action: first },
      { id: 'second', action: second },
      { id: 'third', action: third }
    ]);

    expect(router.enabled(pen)).toBe(true);
    expect(first.enabled).toHaveBeenCalledWith(pen);
    expect(second.enabled).toHaveBeenCalledWith(pen);
    expect(third.enabled).not.toHaveBeenCalled();

    router.run({ x: 5, y: 6 }, contact);
    expect(router.activeRoute()).toBe('second');
    expect(second.run).toHaveBeenCalledWith({ x: 5, y: 6 }, contact);
    expect(first.run).not.toHaveBeenCalled();
    expect(third.run).not.toHaveBeenCalled();
  });

  it('keeps the chosen route for the entire gesture even when enabled() flips mid-gesture', () => {
    const higher = stubAction(false);
    const chosen = stubAction(true);
    const router = createCanvasInteractionRouter([
      { id: 'higher', action: higher },
      { id: 'chosen', action: chosen }
    ]);

    expect(router.enabled(pen)).toBe(true);
    router.run({ x: 10, y: 20 }, contact);
    expect(router.activeRoute()).toBe('chosen');

    // Mid-gesture: chosen disables itself (e.g. armed pick disarms in run) and a higher-priority route enables.
    chosen.enabled.mockReturnValue(false);
    higher.enabled.mockReturnValue(true);

    router.move!({ x: 15, y: 25 }, contact);
    router.move!({ x: 20, y: 30 }, contact);
    router.end!(false);

    expect(chosen.move).toHaveBeenCalledTimes(2);
    expect(chosen.move).toHaveBeenLastCalledWith({ x: 20, y: 30 }, contact);
    expect(chosen.end).toHaveBeenCalledWith(false);
    expect(higher.run).not.toHaveBeenCalled();
    expect(higher.move).not.toHaveBeenCalled();
    expect(higher.end).not.toHaveBeenCalled();
    expect(router.activeRoute()).toBeUndefined();
  });

  it('delivers cancellation to the active route and clears activeRoute before end returns', () => {
    let routeDuringEnd: string | undefined = 'sentinel';
    const localUndo: CanvasAction = {
      enabled: () => true,
      run: vi.fn(),
      move: vi.fn(),
      end: vi.fn(() => {
        routeDuringEnd = router.activeRoute();
      })
    };
    const router = createCanvasInteractionRouter([{ id: 'local-undo', action: localUndo }]);

    expect(router.enabled(pen)).toBe(true);
    router.run({ x: 2, y: 3 }, contact);
    router.move!({ x: 4, y: 5 }, contact);
    router.end!(true);

    expect(localUndo.end).toHaveBeenCalledWith(true);
    expect(routeDuringEnd).toBeUndefined();
    expect(router.activeRoute()).toBeUndefined();

    // A second move/end after cancel is ignored.
    router.move!({ x: 6, y: 7 }, contact);
    router.end!(true);
    expect(localUndo.move).toHaveBeenCalledTimes(1);
    expect(localUndo.end).toHaveBeenCalledTimes(1);
  });

  it('returns false and runs nothing when no route matches', () => {
    const first = stubAction(false);
    const second = stubAction(false);
    const router = createCanvasInteractionRouter([
      { id: 'first', action: first },
      { id: 'second', action: second }
    ]);

    expect(router.enabled(pen)).toBe(false);
    router.run({ x: 0, y: 0 }, contact);
    router.move!({ x: 1, y: 1 }, contact);
    router.end!(false);

    expect(router.activeRoute()).toBeUndefined();
    expect(first.run).not.toHaveBeenCalled();
    expect(second.run).not.toHaveBeenCalled();
    expect(first.move).not.toHaveBeenCalled();
    expect(second.end).not.toHaveBeenCalled();
  });

  it('handles routes without optional move or end callbacks', () => {
    const run = vi.fn();
    const router = createCanvasInteractionRouter([
      { id: 'tap-only', action: { enabled: () => true, run } }
    ]);

    expect(router.enabled(pen)).toBe(true);
    router.run({ x: 7, y: 8 }, contact);
    expect(router.activeRoute()).toBe('tap-only');
    expect(() => router.move!({ x: 9, y: 10 }, contact)).not.toThrow();
    expect(() => router.end!(false)).not.toThrow();
    expect(run).toHaveBeenCalledWith({ x: 7, y: 8 }, contact);
    expect(router.activeRoute()).toBeUndefined();
  });
});
