// @vitest-environment jsdom
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { offerStrokeValue } from '../../shared/ui/strokeValues';
import { createSideButtonMenu } from './createSideButtonMenu';

let dispose: () => void;
let surface: HTMLElement;
let menu: HTMLElement | undefined;
let controls: ReturnType<typeof createSideButtonMenu>;
const opened: { x: number; y: number }[] = [];
const chosen = vi.fn();
let itemMade: ((item: Element) => void) | undefined;

beforeEach(() => {
  surface = document.body.appendChild(document.createElement('main'));
  menu = undefined;
  opened.length = 0;
  itemMade = undefined;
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
        const item = menu.appendChild(document.createElement('button'));
        item.addEventListener('click', chosen);
        // Its box lies around y = 60, as the pointers of these tests do.
        item.getBoundingClientRect = () => new DOMRect(100, 50, 200, 20);
        itemMade?.(item);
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

it('slides a value the stroke moves along, keeps it on release and puts the menu away', () => {
  const value = offered();
  send('pointerdown', { x: 50, y: 60, button: 2 });
  drag([110, 60], [118, 61], [130, 62]);
  expect(value.begin).toHaveBeenCalledTimes(1);
  expect(menu!.querySelector('button')!.hasAttribute('data-pointed')).toBe(true);
  // From where it was taken, 14 px along it, so that the value neither jumps to the pen nor loses a fast stroke.
  drag([170, 90]);
  expect(value.move).toHaveBeenLastCalledWith({ x: 46, y: 30 });
  // The last of the way may come only with the release.
  send('pointerup', { x: 190, y: 90, button: 2 });
  expect(value.move).toHaveBeenLastCalledWith({ x: 66, y: 30 });
  expect(value.end).toHaveBeenCalledTimes(1);
  expect(value.cancel).not.toHaveBeenCalled();
  expect(chosen).not.toHaveBeenCalled();
  expect(menu).toBeUndefined();
});

it('leaves a value alone that the stroke only crosses or stops on', () => {
  const value = offered();
  send('pointerdown', { x: 50, y: 0, button: 2 });
  drag([102, 0], [110, 8], [118, 16], [126, 24], [134, 32]);
  send('pointerup', { x: 134, y: 32, button: 2 });
  expect(value.begin).not.toHaveBeenCalled();
  expect(menu).toBeDefined();
});

it('gives a value back when the stroke leaves it aside, is interrupted or draws', () => {
  const value = offered();
  send('pointerdown', { x: 50, y: 60, button: 2 });
  drag([110, 60], [130, 60], [150, 60]);
  drag([150, 300]);
  expect(value.cancel).toHaveBeenCalledTimes(1);
  // The same stroke goes on over the menu as before.
  send('pointerup', { x: 60, y: 300, button: 2 });
  expect(value.end).not.toHaveBeenCalled();
  expect(menu).toBeDefined();

  for (const interrupt of ['pointercancel', 'pointerdown'] as const) {
    controls.toggle();
    value.cancel.mockClear();
    send('pointerdown', { x: 50, y: 60, button: 2 });
    drag([110, 60], [130, 60], [150, 60]);
    send(interrupt, { x: 150, y: 60, button: 0 });
    expect(value.cancel).toHaveBeenCalledTimes(1);
  }

  expect(value.end).not.toHaveBeenCalled();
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

/** Makes the menu's item a value a stroke can take. */
function offered() {
  const value = {
    vertical: () => false,
    begin: vi.fn(() => true),
    move: vi.fn<(delta: { x: number; y: number }) => void>(),
    end: vi.fn(),
    cancel: vi.fn()
  };
  itemMade = (item) => offerStrokeValue(item, value);
  return value;
}

function drag(...points: [number, number][]) {
  for (const [x, y] of points) {
    send('pointermove', { x, y, button: -1, buttons: 2 });
  }
}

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
