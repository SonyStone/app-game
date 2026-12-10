// @vitest-environment jsdom
import type { ColorSample, PickedColor } from '@app-game/paint-core/colorSample';
import { err, ok, type Result } from 'neverthrow';
import { createRoot, createSignal, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { engineError, type PaintError } from '../../shared/errors';
import { createCanvasInteractionRouter } from '../canvas';
import { createCanvasColorPicker } from './createCanvasColorPicker';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  localStorage.clear();
});

it('picks with Alt only for painting tools, or once after arming', () => {
  let paints = true;
  const { picker } = setup(() => paints);
  expect(picker.canvasAction.enabled({ altKey: false })).toBe(false);
  expect(picker.canvasAction.enabled({ altKey: true })).toBe(true);
  paints = false;
  expect(picker.canvasAction.enabled({ altKey: true })).toBe(false);

  picker.arm();
  expect(picker.canvasAction.enabled({ altKey: false })).toBe(true);
  picker.canvasAction.run({ x: 10, y: 20 });
  // Disarmed immediately in the same turn before flush, so a second contact does not re-trigger.
  expect(picker.canvasAction.enabled({ altKey: false })).toBe(false);
  flush();
  expect(picker.armed()).toBe(false);

  picker.arm();
  expect(picker.canvasAction.enabled({ altKey: false })).toBe(true);
  picker.cancel();
  expect(picker.canvasAction.enabled({ altKey: false })).toBe(false);
});

it('previews colors from the presented frame while held and applies an exact pick on release', async () => {
  const { picker, pick, apply } = setup(() => true);
  let answer!: (result: Result<PickedColor, PaintError>) => void;
  pick.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  picker.canvasAction.run({ x: 10, y: 20 });
  flush();
  expect(picker.preview()).toEqual({
    point: { x: 20, y: 40 },
    color: undefined,
    current: '#000000',
    size: 1,
    loupeSide: 11
  });
  expect(pick).toHaveBeenLastCalledWith({ x: 20, y: 40 }, { source: 'view', size: 1, exact: false, loupe: 11 });

  // Moves while a sample is in flight are sampled once it arrives, at the latest point only.
  picker.canvasAction.move!({ x: 11, y: 20 });
  picker.canvasAction.move!({ x: 12, y: 20 });
  expect(pick).toHaveBeenCalledTimes(1);
  answer(ok({ color: '#112233' }));
  await vi.waitFor(() => expect(pick).toHaveBeenCalledTimes(2));
  expect(pick).toHaveBeenLastCalledWith({ x: 24, y: 40 }, { source: 'view', size: 1, exact: false, loupe: 11 });
  // The preview shows the latest sample.
  await vi.waitFor(() => {
    flush();
    expect(picker.preview()).toMatchObject({ point: { x: 24, y: 40 }, color: '#336699', loupe: { side: 2 } });
  });

  picker.settings.update({ source: 'layer', size: 5 });
  picker.canvasAction.end!(false);
  flush();
  expect(picker.preview()).toBeUndefined();
  await vi.waitFor(() => expect(apply).toHaveBeenCalledWith('#336699'));
  expect(pick).toHaveBeenLastCalledWith({ x: 24, y: 40 }, { source: 'layer', size: 5, exact: true });
});

it('picks nothing when cancelled or over a layer without paint', async () => {
  const { picker, pick, apply } = setup(() => true);
  picker.canvasAction.run({ x: 0, y: 0 });
  picker.canvasAction.end!(true);
  await Promise.resolve();
  expect(pick).toHaveBeenCalledTimes(1);

  pick.mockResolvedValue(ok({ color: null }));
  picker.canvasAction.run({ x: 5, y: 5 });
  picker.canvasAction.move!({ x: 6, y: 5 });
  picker.canvasAction.end!(false);
  await vi.waitFor(() => expect(pick.mock.calls.at(-1)![1].exact).toBe(true));
  await Promise.resolve();
  expect(apply).not.toHaveBeenCalled();
});

it('reports a failed pick and drops a color arriving after disposal', async () => {
  const failure = engineError('failed', 'The drawing engine is not ready.');
  const { picker, pick, apply, onError } = setup(() => true);
  pick.mockResolvedValueOnce(ok({ color: '#000000' })).mockResolvedValueOnce(err(failure));
  picker.canvasAction.run({ x: 0, y: 0 });
  picker.canvasAction.end!(false);
  await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));

  picker.canvasAction.run({ x: 0, y: 0 });
  picker.canvasAction.end!(false);
  dispose?.();
  dispose = undefined;
  await new Promise((resolve) => setTimeout(resolve));
  expect(apply).not.toHaveBeenCalled();
});

it('keeps the sampling settings across editors', () => {
  setup(() => true).picker.settings.update({ source: 'layer', size: 3 });
  dispose?.();
  const { picker } = setup(() => true);
  expect(picker.settings.sample()).toEqual({ source: 'layer', size: 3 });
});

it('runs the first canvas action enabled at contact, and gives it the drag and release', () => {
  const mixer = { enabled: vi.fn(() => false), run: vi.fn() };
  const picker = { enabled: vi.fn(() => true), run: vi.fn(), move: vi.fn(), end: vi.fn() };
  const action = createCanvasInteractionRouter([
    { id: 'mixer', priority: 'mixer pick wins over color picker', action: mixer },
    { id: 'color-picker', action: picker }
  ]);
  expect(action.enabled({ altKey: true, pointerType: 'pen' })).toBe(true);
  const contact = { pressure: 0.5, altKey: true, shiftKey: false };
  action.run({ x: 1, y: 2 }, contact);
  action.move!({ x: 2, y: 2 }, contact);
  action.end!(false);
  expect(picker.run).toHaveBeenCalledWith({ x: 1, y: 2 }, contact);
  expect(picker.move).toHaveBeenCalledWith({ x: 2, y: 2 }, contact);
  expect(picker.end).toHaveBeenCalledWith(false);
  expect(mixer.run).not.toHaveBeenCalled();

  mixer.enabled.mockReturnValue(true);
  action.enabled({ altKey: true, pointerType: 'pen' });
  action.run({ x: 3, y: 4 }, contact);
  action.move!({ x: 5, y: 4 }, contact);
  action.end!(true);
  expect(mixer.run).toHaveBeenCalledWith({ x: 3, y: 4 }, contact);
  expect(picker.move).toHaveBeenCalledTimes(1);
});

it('previews the color under a hovering pointer while Alt is held, without picking', async () => {
  const { picker, pick, apply, setHovered } = setup(() => true);
  setHovered({ x: 30, y: 30 });
  flush();
  expect(picker.preview()).toBeUndefined();

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt', altKey: true }));
  flush();
  expect(picker.preview()).toMatchObject({ point: { x: 30, y: 30 } });
  expect(pick).toHaveBeenLastCalledWith({ x: 30, y: 30 }, { source: 'view', size: 1, exact: false, loupe: 11 });
  await vi.waitFor(() => {
    flush();
    expect(picker.preview()?.color).toBe('#336699');
  });
  setHovered({ x: 40, y: 30 });
  flush();
  expect(picker.preview()?.point).toEqual({ x: 40, y: 30 });

  // Leaving the canvas or releasing Alt ends the preview; nothing is picked.
  setHovered(undefined);
  flush();
  expect(picker.preview()).toBeUndefined();
  setHovered({ x: 50, y: 30 });
  flush();
  expect(picker.preview()).toBeDefined();
  window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Alt' }));
  flush();
  expect(picker.preview()).toBeUndefined();
  expect(apply).not.toHaveBeenCalled();
});

it('previews under a hovering pointer while armed, until the pick', async () => {
  const { picker, apply, setHovered } = setup(() => false);
  setHovered({ x: 10, y: 10 });
  flush();
  expect(picker.preview()).toBeUndefined();
  picker.arm();
  flush();
  expect(picker.preview()).toMatchObject({ point: { x: 10, y: 10 } });

  // The contact picks; afterwards nothing is armed and the hover preview ends.
  picker.canvasAction.run({ x: 5, y: 5 });
  picker.canvasAction.end!(false);
  flush();
  await vi.waitFor(() => expect(apply).toHaveBeenCalledWith('#336699'));
  setHovered({ x: 12, y: 10 });
  flush();
  expect(picker.preview()).toBeUndefined();
});

function setup(paints: () => boolean) {
  const pick = vi.fn<
    (point: { x: number; y: number }, sample: ColorSample) => Promise<Result<PickedColor, PaintError>>
  >(async () => ok({ color: '#336699', loupe: { side: 2, pixels: new Uint8ClampedArray(16) } }));
  const apply = vi.fn();
  const onError = vi.fn();
  const [hovered, setHovered] = createSignal<{ x: number; y: number }>();
  const picker = createRoot((stop) => {
    dispose = stop;
    return createCanvasColorPicker({
      paints,
      hovered,
      toScreen: (point) => ({ x: point.x * 2, y: point.y * 2 }),
      pick,
      current: () => '#000000',
      apply,
      onError
    });
  });
  return { picker, pick, apply, onError, setHovered };
}
