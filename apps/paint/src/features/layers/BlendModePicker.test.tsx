// @vitest-environment jsdom
import type { GroupBlendMode } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BlendModePicker } from './BlendModePicker';

let dispose: (() => void) | undefined;
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.stubGlobal('ResizeObserver', undefined);
  // jsdom has no popovers: opening one only has to succeed.
  HTMLElement.prototype.showPopover ??= function () {};
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('lists the modes as Settings rows, the current one selected, and chooses one by pen, keys and a press', () => {
  const [mode, setMode] = createSignal<GroupBlendMode>('multiply');
  const change = vi.fn(setMode);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <BlendModePicker mode={mode()} linear={false} onChange={change} />, host);
  flush();
  const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!;
  trigger.click();
  flush();

  const list = host.querySelector<HTMLElement>('[role="listbox"][aria-label="Layer blend modes"]')!;
  const options = [...list.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(options.map((option) => [option.textContent, option.getAttribute('aria-selected')])).toEqual([
    ['Normal', 'false'],
    ['Multiply', 'true'],
    ['Screen', 'false'],
    ['Color Dodge', 'false'],
    ['Linear Dodge (Add)', 'false'],
    ['Overlay', 'false'],
    ['Soft Light', 'false'],
    ['Color', 'false']
  ]);
  // Each mode's circles fill its row's tile; what the mode does is its tooltip.
  expect(options.every((option) => option.querySelector('[data-picture] > canvas'))).toBe(true);
  expect(options[2]!.title).toBe('Screen: lightens, like projected light');

  const press = (key: string) =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  options[1]!.focus();
  press('ArrowDown');
  expect(document.activeElement).toBe(options[2]);
  press('End');
  expect(document.activeElement).toBe(options.at(-1));

  const overlay = options.find((option) => option.textContent === 'Overlay')!;
  overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, isPrimary: true, pointerType: 'pen' }));
  flush();
  expect(overlay.hasAttribute('data-pressed')).toBe(true);
  overlay.click();
  flush();
  expect(change).toHaveBeenCalledWith('overlay');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  // Choosing the current mode again only closes the list.
  trigger.click();
  flush();
  host.querySelector<HTMLButtonElement>('[role="option"][aria-selected="true"]')!.click();
  flush();
  expect(change).toHaveBeenCalledOnce();
});

it('lists every mode on demand, and the current one even when it is not common', () => {
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <BlendModePicker mode="linear-burn" linear={false} onChange={() => undefined} />, host);
  flush();
  host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  const names = () => [...host.querySelectorAll('[role="option"]')].map((option) => option.textContent);
  expect(names()).toContain('Linear Burn');
  expect(names()).not.toContain('Hue');
  [...host.querySelectorAll('button')].find((button) => button.textContent?.startsWith('All'))!.click();
  flush();
  expect(names()).toHaveLength(27);
});
