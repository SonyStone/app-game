import { createRoot, createSignal, flush } from 'solid-js';
import { expect, it } from 'vitest';
import { createReticle } from './createReticle';

it('moves directly from mouse/pen events, ignores touch, and restores cursors through its lifetime', () => {
  const first = document.createElement('div');
  const second = document.createElement('div');
  const marker = document.createElement('div');
  first.style.setProperty('cursor', 'crosshair', 'important');
  first.getBoundingClientRect = () => ({ left: 20, top: 30 }) as DOMRect;
  const h = createRoot((dispose) => {
    const [target, setTarget] = createSignal<HTMLElement | undefined>(first);
    const [active, setActive] = createSignal(true);
    return { ...createReticle({ target, active, marker: () => marker }), setTarget, setActive, dispose };
  });
  const move = (element: HTMLElement, pointerType = 'mouse', type = 'pointermove') => {
    const event = new MouseEvent(type, { clientX: pointerType === 'touch' ? 120 : 70, clientY: 80 });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    element.dispatchEvent(event);
    flush();
  };
  try {
    flush();
    expect(first.style.cursor).toBe('none');
    move(first);
    expect(marker.style.transform).toBe('translate(50px, 50px)');
    expect(h.position()).toEqual({ x: 50, y: 50 });
    expect(h.visible()).toBe(true);
    move(first, 'touch');
    expect(h.position()).toEqual({ x: 50, y: 50 });
    move(first, 'pen', 'pointerleave');
    expect(h.visible()).toBe(false);
    move(first, 'pen');
    expect(h.visible()).toBe(true);
    h.setActive(false);
    flush();
    expect(first.style.cursor).toBe('crosshair');
    expect(first.style.getPropertyPriority('cursor')).toBe('important');
    expect(h.visible()).toBe(false);
    move(first);
    expect(h.position()).toBeUndefined();
    h.setActive(true);
    flush();
    expect(h.visible()).toBe(false);
    h.setTarget(second);
    flush();
    expect(first.style.cursor).toBe('crosshair');
    expect(second.style.cursor).toBe('none');
    move(first);
    expect(h.position()).toBeUndefined();
    h.setTarget(undefined);
    flush();
    expect(second.style.cursor).toBe('');
    h.setTarget(second);
    flush();
  } finally {
    h.dispose();
  }
  expect(second.style.cursor).toBe('');
  move(second);
  expect(h.position()).toBeUndefined();
});
