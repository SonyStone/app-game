import { createRoot, flush } from 'solid-js';
import { describe, expect, it, vi } from 'vitest';
import {
  combineMarqueeSelection,
  createMarquee,
  marqueeHits,
  marqueeScrollSpeed,
  normalizeMarquee,
  type MarqueeRect
} from './createMarquee';

describe('marquee geometry and selection', () => {
  it('normalizes all directions, including a zero-area rectangle', () => {
    for (const [start, end] of [
      [
        { x: 10, y: 20 },
        { x: 40, y: 60 }
      ],
      [
        { x: 40, y: 20 },
        { x: 10, y: 60 }
      ],
      [
        { x: 10, y: 60 },
        { x: 40, y: 20 }
      ],
      [
        { x: 40, y: 60 },
        { x: 10, y: 20 }
      ]
    ] as const) {
      expect(normalizeMarquee(start, end)).toEqual({ x: 10, y: 20, width: 30, height: 40 });
    }
    expect(normalizeMarquee({ x: 1, y: 2 }, { x: 1, y: 2 })).toEqual({ x: 1, y: 2, width: 0, height: 0 });
  });

  it('distinguishes intersection, edge contact and full containment', () => {
    const box = { x: 10, y: 10, width: 20, height: 20 };
    expect(marqueeHits(box, { x: 30, y: 15, width: 10, height: 10 })).toBe(true);
    expect(marqueeHits(box, { x: 30, y: 15, width: 10, height: 10 }, 'contain')).toBe(false);
    expect(marqueeHits(box, box, 'contain')).toBe(true);
    expect(marqueeHits(box, { x: 31, y: 15, width: 10, height: 10 })).toBe(false);
  });

  it('replaces, adds and toggles unique hits against the initial set', () => {
    const initial = new Set([1, 2]);
    expect([...combineMarqueeSelection(initial, [2, 3], {})]).toEqual([2, 3]);
    expect([...combineMarqueeSelection(initial, [2, 3], { shiftKey: true })]).toEqual([1, 2, 3]);
    for (const modifiers of [{ ctrlKey: true }, { metaKey: true }, { metaKey: true, shiftKey: true }]) {
      expect([...combineMarqueeSelection(initial, [2, 2, 3], modifiers)]).toEqual([1, 3]);
    }
    expect([...initial]).toEqual([1, 2]);
  });

  it('uses a 24 px edge band with capped speed in either direction', () => {
    expect(marqueeScrollSpeed(50, 0, 100)).toBe(0);
    expect(marqueeScrollSpeed(90, 0, 100)).toBe(280);
    expect(marqueeScrollSpeed(10, 0, 100)).toBe(-280);
    expect(marqueeScrollSpeed(1000, 0, 100)).toBe(1600);
    expect(marqueeScrollSpeed(-1000, 0, 100)).toBe(-1600);
  });
});

for (const kind of ['list', 'spatial'] as const) {
  it(`calls ${kind} model hit testing after 4 px, ignores foreign pointers, restores Escape and swallows release click`, () => {
    const hitTest = vi.fn((rect: MarqueeRect) =>
      kind === 'list'
        ? [0, 1, 2, 3].filter((index) => index * 20 < rect.y + rect.height && (index + 1) * 20 >= rect.y)
        : [0, 1, 2, 3].filter((index) => marqueeHits(rect, { x: 20, y: index * 20, width: 10, height: 10 }))
    );
    const fixture = setup(hitTest);
    const { api, element, selected } = fixture;
    api.onPointerDown(pointer('pointerdown', 1, 5, 5));
    window.dispatchEvent(pointer('pointermove', 2, 80, 60));
    window.dispatchEvent(pointer('pointermove', 1, 7, 5));
    expect(hitTest).not.toHaveBeenCalled();
    window.dispatchEvent(pointer('pointermove', 1, 9, 5));
    expect(hitTest).toHaveBeenCalledOnce();
    window.dispatchEvent(pointer('pointermove', 1, 70, 65));
    flush();
    expect(selected()).toEqual(new Set([0, 1, 2, 3]));
    expect(api.rect()).toEqual({ x: 5, y: 5, width: 65, height: 60 });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    flush();
    expect(selected()).toEqual(new Set([9]));
    expect(api.rect()).toBeNull();
    window.dispatchEvent(pointer('pointermove', 1, 90, 90));
    window.dispatchEvent(pointer('pointerup', 1, 90, 90));
    const click = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 });
    element.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    fixture.dispose();
  });
}

it('leaves touch alone, restores cancellation, and disposes an active session without callbacks', () => {
  const hitTest = vi.fn(() => [1]);
  const fixture = setup(hitTest);
  fixture.api.onPointerDown(pointer('pointerdown', 1, 5, 5, 'touch'));
  window.dispatchEvent(pointer('pointermove', 1, 80, 80, 'touch'));
  expect(hitTest).not.toHaveBeenCalled();
  fixture.api.onPointerDown(pointer('pointerdown', 2, 5, 5));
  window.dispatchEvent(pointer('pointermove', 2, 80, 80));
  window.dispatchEvent(pointer('pointercancel', 2, 80, 80));
  expect(fixture.selected()).toEqual(new Set([9]));
  fixture.api.onPointerDown(pointer('pointerdown', 3, 5, 5));
  window.dispatchEvent(pointer('pointermove', 3, 80, 80));
  const calls = hitTest.mock.calls.length;
  fixture.dispose();
  window.dispatchEvent(pointer('pointermove', 3, 90, 90));
  expect(hitTest).toHaveBeenCalledTimes(calls);
});

it('does not steal a selected row or another caller-reserved press', () => {
  const hitTest = vi.fn(() => [1]);
  const fixture = setup(hitTest, () => false);
  const event = pointer('pointerdown', 1, 5, 5);
  fixture.api.onPointerDown(event);
  window.dispatchEvent(pointer('pointermove', 1, 80, 80));
  expect(event.defaultPrevented).toBe(false);
  expect(hitTest).not.toHaveBeenCalled();
  fixture.dispose();
});

it('recomputes content coordinates after scrolling without moving the pointer', () => {
  const hitTest = vi.fn(() => [1]);
  const fixture = setup(hitTest);
  fixture.api.onPointerDown(pointer('pointerdown', 1, 5, 5));
  window.dispatchEvent(pointer('pointermove', 1, 80, 80));
  fixture.element.scrollTop = 300;
  fixture.element.dispatchEvent(new Event('scroll'));
  expect(hitTest).toHaveBeenLastCalledWith({ x: 5, y: 5, width: 75, height: 375 });
  fixture.dispose();
});

function setup(hitTest: (rect: MarqueeRect) => number[], canStart = () => true) {
  const element = document.createElement('div');
  document.body.append(element);
  Object.defineProperties(element, { scrollHeight: { value: 1000 }, scrollWidth: { value: 200 } });
  element.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 200,
    bottom: 200,
    width: 200,
    height: 200,
    toJSON() {}
  });
  element.hasPointerCapture = () => false;
  let selected = new Set([9]);
  const root = createRoot((dispose) => ({
    dispose,
    api: createMarquee({
      element: () => element,
      selection: () => selected,
      onSelection: (ids) => {
        selected = ids;
      },
      hitTest,
      canStart
    })
  }));
  flush();
  return {
    ...root,
    element,
    selected: () => selected,
    dispose: () => {
      root.dispose();
      element.remove();
    }
  };
}

function pointer(type: string, pointerId: number, clientX: number, clientY: number, pointerType = 'mouse') {
  return new PointerEvent(type, {
    pointerId,
    pointerType,
    clientX,
    clientY,
    button: 0,
    bubbles: true,
    cancelable: true
  });
}
