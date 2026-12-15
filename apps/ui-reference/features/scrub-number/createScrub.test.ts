import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { createScrub, settleScrub, type ScrubOptions } from './createScrub';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

it('separates a pen tap from a scrub, prevents the initial default, and commits once', async () => {
  const h = setup();
  expect(h.pointer('down', 0).defaultPrevented).toBe(true);
  h.pointer('move', 2);
  expect(h.preview).not.toHaveBeenCalled();
  h.pointer('move', 20);
  h.pointer('move', 30);
  expect(h.api.shown()).toBe(80);
  expect(h.value()).toBe(50);
  h.pointer('up', 30);
  await tick();
  expect(h.save).toHaveBeenCalledExactlyOnceWith(80);
  expect(h.value()).toBe(80);
});

it('opens text entry only on release within the dead zone', () => {
  const h = setup();
  h.pointer('down', 10);
  expect(h.api.editing()).toBe(false);
  h.pointer('up', 11);
  expect(h.api.editing()).toBe(true);
  expect(document.activeElement).toBe(h.input);
  expect(h.input.selectionEnd).toBe(2);
});

it('uses incremental fine control and accelerates with Shift', () => {
  const h = setup();
  h.pointer('down', 0);
  h.pointer('move', 10);
  h.pointer('move', 70, 120);
  expect(h.api.shown()).toBe(80);
  h.pointer('move', 73, 120, 1, true);
  expect(h.api.shown()).toBe(90);
});

it('doubles log values in 50 pixels and computes bounded fill', () => {
  const h = setup({ scale: 'log', min: 1, max: 200 });
  h.pointer('down', 0);
  h.pointer('move', 50);
  expect(h.api.shown()).toBe(100);
  expect(h.api.fill()).toBeCloseTo(99 / 199);
});

it.each(['cancel', 'lost', 'escape', 'blur'])('restores without saving on %s', (reason) => {
  const h = setup();
  h.pointer('down', 0);
  h.pointer('move', 20);
  if (reason === 'cancel' || reason === 'lost') {
    h.pointer(reason, 20);
  } else if (reason === 'escape') {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  } else {
    window.dispatchEvent(new Event('blur'));
  }
  flush();
  h.pointer('up', 20);
  expect(h.api.shown()).toBe(50);
  expect(h.restore).toHaveBeenCalledExactlyOnceWith(50);
  expect(h.save).not.toHaveBeenCalled();
});

it('ignores unrelated pointers and a second pointerdown', () => {
  const h = setup();
  h.pointer('down', 0);
  h.pointer('down', 80, 0, 2);
  h.pointer('move', 80, 0, 2);
  h.pointer('cancel', 80, 0, 2);
  h.pointer('up', 80, 0, 2);
  h.pointer('move', 10);
  expect(h.api.shown()).toBe(60);
});

it('commits valid typing and arrows, discards invalid and Escape edits', async () => {
  const h = setup({ step: 0.1 });
  h.tap();
  h.input.value = '2,3';
  h.key('Enter');
  await tick();
  expect(h.value()).toBe(2.3);
  h.tap();
  h.input.value = '5';
  h.key('ArrowUp', true);
  await tick();
  expect(h.value()).toBe(6);
  h.tap();
  h.input.value = '90';
  h.key('Escape');
  expect(h.value()).toBe(6);
  h.tap();
  h.input.value = '';
  h.key('Enter');
  expect(h.value()).toBe(6);
});

it.each([false, 'reject'])('restores a refused save: %s', async (outcome) => {
  let finish!: (value: boolean) => void;
  let fail!: (reason: Error) => void;
  const h = setup({
    onChange: () =>
      new Promise<boolean>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      })
  });
  h.pointer('down', 0);
  h.pointer('move', 20);
  h.pointer('up', 20);
  expect(h.api.pending()).toBe(true);
  h.pointer('down', 100);
  h.key('ArrowUp');
  expect(h.save).toHaveBeenCalledTimes(1);
  if (outcome === false) {
    finish(false);
  } else {
    fail(new Error('refused'));
  }
  await tick();
  expect(h.api.shown()).toBe(50);
  expect(h.api.pending()).toBe(false);
  expect(h.restore).toHaveBeenCalledExactlyOnceWith(50);
});

it('releases capture and ignores async completion after disposal', async () => {
  let finish!: (value: boolean) => void;
  const h = setup({
    onChange: () =>
      new Promise<boolean>((resolve) => {
        finish = resolve;
      })
  });
  h.pointer('down', 0);
  h.pointer('move', 10);
  h.pointer('up', 10);
  dispose?.();
  finish(false);
  await tick();
  expect(h.restore).not.toHaveBeenCalled();
  expect(h.input.releasePointerCapture).toHaveBeenCalledOnce();
});

it('rounds decimal and exponent steps, clamps and wraps in both directions', () => {
  expect(settleScrub(0.1 + 0.2, { step: 0.1 })).toBe(0.3);
  expect(settleScrub(0.00000031, { step: 1e-7 })).toBe(0.0000003);
  expect(settleScrub(380, { min: 0, max: 360, wrap: true })).toBe(20);
  expect(settleScrub(-10, { min: 0, max: 360, wrap: true })).toBe(350);
  expect(settleScrub(102, { min: 0, max: 100 })).toBe(100);
});

function setup(options: Partial<ScrubOptions> = {}) {
  const input = document.createElement('input');
  document.body.append(input);
  let captured = false;
  input.setPointerCapture = vi.fn(() => {
    captured = true;
  });
  input.hasPointerCapture = () => captured;
  input.releasePointerCapture = vi.fn(() => {
    captured = false;
  });
  const preview = vi.fn();
  const restore = vi.fn();
  return createRoot((stop) => {
    dispose = stop;
    const [value, setValue] = createSignal(50);
    const save = vi.fn(
      options.onChange ??
        ((next: number) => {
          setValue(next);
        })
    );
    const api = createScrub({ value, onInput: preview, onCancel: restore, ...options, onChange: save });
    api.input.ref(input);
    input.value = '50';
    flush();
    const pointer = (kind: 'down' | 'move' | 'up' | 'cancel' | 'lost', x: number, y = 0, id = 1, shiftKey = false) => {
      const event = new MouseEvent(`pointer${kind}`, { clientX: x, clientY: y, cancelable: true, shiftKey });
      Object.defineProperty(event, 'pointerId', { value: id });
      const handlers = {
        down: api.input.onPointerDown,
        move: api.input.onPointerMove,
        up: api.input.onPointerUp,
        cancel: api.input.onPointerCancel,
        lost: api.input.onLostPointerCapture
      };
      handlers[kind](event as PointerEvent);
      flush();
      return event;
    };
    const key = (key: string, shiftKey = false) => {
      api.input.onKeyDown(new KeyboardEvent('keydown', { key, shiftKey }));
      flush();
    };
    return {
      api,
      input,
      value,
      save,
      preview,
      restore,
      pointer,
      key,
      tap: () => {
        pointer('down', 0);
        pointer('up', 0);
      }
    };
  });
}

async function tick() {
  await Promise.resolve();
  await Promise.resolve();
  flush();
}
