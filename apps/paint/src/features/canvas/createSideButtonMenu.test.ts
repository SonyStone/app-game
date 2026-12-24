// @vitest-environment jsdom
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSideButtonMenu } from './createSideButtonMenu';

let dispose: () => void;
let surface: HTMLElement;
let menu: HTMLElement | undefined;
let controls: ReturnType<typeof createSideButtonMenu>;
const opened: { x: number; y: number }[] = [];
const chosen = vi.fn();

beforeEach(() => {
  surface = document.body.appendChild(document.createElement('main'));
  menu = undefined;
  opened.length = 0;
  chosen.mockClear();
  // The menu's one item covers everything right of x = 100.
  document.elementFromPoint = (x) => (x > 100 ? (menu?.querySelector('button') ?? null) : surface);
  controls = createRoot((stop) => {
    dispose = stop;
    return createSideButtonMenu({
      surface: () => surface,
      menu: () => menu,
      toggle(at) {
        if (menu) {
          menu.remove();
          menu = undefined;
          return;
        }

        opened.push(at);
        menu = document.body.appendChild(document.createElement('div'));
        menu.appendChild(document.createElement('button')).addEventListener('click', chosen);
      }
    });
  });
});

afterEach(() => {
  dispose();
  document.body.replaceChildren();
});

it('opens on a right press and stays open when released in place, and a second press closes it', () => {
  const drawn = vi.fn();
  surface.addEventListener('pointerdown', drawn);
  send('pointerdown', { x: 50, y: 60, button: 2 });
  send('pointerup', { x: 53, y: 60, button: 2 });
  expect(opened).toEqual([{ x: 50, y: 60 }]);
  expect(menu).toBeDefined();
  expect(drawn).not.toHaveBeenCalled();

  send('pointerdown', { x: 50, y: 60, button: 2 });
  send('pointerup', { x: 150, y: 60, button: 2 });
  expect(menu).toBeUndefined();
  expect(chosen).not.toHaveBeenCalled();
});

it('chooses the item a drag is released over and marks it on the way', () => {
  send('pointerdown', { x: 50, y: 60, button: 2 });
  send('pointermove', { x: 150, y: 60, button: -1, buttons: 2 });
  const item = menu!.querySelector('button')!;
  expect(item.hasAttribute('data-pointed')).toBe(true);
  send('pointermove', { x: 60, y: 60, button: -1, buttons: 2 });
  expect(item.hasAttribute('data-pointed')).toBe(false);
  send('pointermove', { x: 150, y: 60, button: -1, buttons: 2 });
  send('pointerup', { x: 150, y: 60, button: 2 });
  expect(chosen).toHaveBeenCalledTimes(1);
  expect(item.hasAttribute('data-pointed')).toBe(false);
});

it('takes a hovering pen’s side button from `buttons` alone, as Android reports it', () => {
  hover(50, 0);
  hover(50, 2);
  hover(51, 2);
  hover(51, 0);
  expect(opened).toHaveLength(1);
  expect(menu).toBeDefined();
  hover(51, 2);
  hover(51, 0);
  expect(menu).toBeUndefined();

  // The shell may take over the hover under another id; it is the same pen.
  hover(50, 2);
  hover(150, 2, 7);
  hover(150, 0, 7);
  expect(opened).toHaveLength(2);
  expect(chosen).toHaveBeenCalledTimes(1);
});

it('ignores the buttons of a pen that draws, and presses outside the drawing', () => {
  send('pointerdown', { x: 50, y: 60, button: 0, buttons: 1, pointerType: 'pen' });
  send('pointermove', { x: 60, y: 60, button: -1, buttons: 3, pointerType: 'pen' });
  send('pointerup', { x: 60, y: 60, button: 0, pointerType: 'pen' });
  send('pointerdown', { x: 50, y: 60, button: 2 }, document.body);
  expect(opened).toEqual([]);
});

it('opens from a key where the pen last was, not where a finger panned', () => {
  hover(40, 0);
  send('pointermove', { x: 300, y: 300, button: -1, buttons: 1, pointerType: 'touch' });
  controls.toggle();
  expect(opened).toEqual([{ x: 40, y: 60 }]);
});

function hover(x: number, buttons: number, pointerId = 1) {
  send('pointermove', { x, y: 60, button: -1, buttons, pointerType: 'pen', pointerId });
}

function send(
  type: string,
  init: { x: number; y: number; button: number; buttons?: number; pointerType?: string; pointerId?: number },
  target: Element = surface
) {
  const event = new MouseEvent(type, {
    clientX: init.x,
    clientY: init.y,
    button: init.button,
    buttons: init.buttons ?? 0,
    bubbles: true,
    cancelable: true
  });
  target.dispatchEvent(
    Object.assign(event, { pointerId: init.pointerId ?? 1, pointerType: init.pointerType ?? 'mouse', pressure: 0 })
  );
}
