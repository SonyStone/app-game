// @vitest-environment jsdom
import type { GroupBlendMode } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { createSignal, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { blendModeCatalog } from './blendModeCatalog';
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

it('shows every mode at once, the current one selected, and chooses one by keys and a press', () => {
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
  expect(options.map((option) => option.textContent)).toEqual(blendModeCatalog.map(({ label }) => label));
  const selected = () => options.filter((option) => option.getAttribute('aria-selected') === 'true');
  expect(selected().map((option) => option.textContent)).toEqual(['Multiply']);
  // Each mode's picture leads its tile; what the mode does is its tooltip.
  expect(options.every((option) => option.firstElementChild!.matches('canvas'))).toBe(true);
  expect(options[3]!.title).toBe('Multiply: darkens, like layered transparent ink');

  const press = (key: string) =>
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  expect(document.activeElement).toBe(options[3]);
  press('ArrowRight');
  expect(document.activeElement).toBe(options[4]);
  press('ArrowDown');
  expect(document.activeElement).toBe(options[7]);
  press('End');
  expect(document.activeElement).toBe(options.at(-1));
  press('ArrowDown');
  expect(document.activeElement).toBe(options.at(-1));

  options.find((option) => option.textContent === 'Overlay')!.click();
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

it('asks for pictures of the drawing once per opened list', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const pictures = vi.fn(() => () => undefined);
  dispose = render(
    () => <BlendModePicker mode="normal" linear={false} pictures={pictures} onChange={() => undefined} />,
    host
  );
  flush();
  expect(pictures).not.toHaveBeenCalled();
  host.querySelector<HTMLButtonElement>('[aria-label="Layer blend mode"]')!.click();
  flush();
  expect(pictures).toHaveBeenCalledOnce();
});
