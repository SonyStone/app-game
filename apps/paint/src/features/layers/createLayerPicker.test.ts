// @vitest-environment jsdom
import type { Point } from '@app-game/paint-core/camera';
import { err, ok, type Result } from 'neverthrow';
import { createRoot } from 'solid-js';
import { expect, it, vi } from 'vitest';
import { engineError, type PaintError } from '../../shared/errors';
import { createLayerPicker, layerUnder } from './createLayerPicker';

it('goes down through the layers painted at a place and round to the topmost', () => {
  const found = ['rocks', 'haze', 'sky'];
  expect(layerUnder(found, 'elsewhere')).toBe('rocks');
  expect(layerUnder(found, 'rocks')).toBe('haze');
  expect(layerUnder(found, 'sky')).toBe('rocks');
  expect(layerUnder(['sky'], 'sky')).toBe('sky');
  expect(layerUnder([], 'sky')).toBeUndefined();
});

it('picks the layer where the contact lifts, waiting through empty places and cancelled contacts', async () => {
  const { picker, find, select, dispose } = setup();
  expect(picker.canvasAction.enabled()).toBe(false);
  picker.toggle();
  expect(picker.canvasAction.enabled()).toBe(true);

  find.mockResolvedValueOnce(ok([]));
  press(picker, { x: 1, y: 1 });
  await settled();
  press(picker, { x: 1, y: 1 }, true);
  await settled();
  expect(find).toHaveBeenCalledTimes(1);
  expect(picker.canvasAction.enabled()).toBe(true);

  press(picker, { x: 5, y: 7 });
  await settled();
  // At the last place of the contact, in canvas pixels.
  expect(find).toHaveBeenLastCalledWith({ x: 10, y: 14 });
  expect(select).toHaveBeenCalledExactlyOnceWith('rocks');
  expect(picker.canvasAction.enabled()).toBe(false);
  dispose();
});

it('drops a layer found after the pick was cancelled, and reports a failure', async () => {
  const { picker, find, select, onError, dispose } = setup();
  picker.toggle();
  press(picker, { x: 1, y: 1 });
  picker.cancel();
  await settled();
  expect(select).not.toHaveBeenCalled();

  picker.toggle();
  find.mockResolvedValueOnce(err(engineError('failed', 'No storage')));
  press(picker, { x: 1, y: 1 });
  await settled();
  expect(onError).toHaveBeenCalledTimes(1);
  expect(picker.canvasAction.enabled()).toBe(false);
  dispose();
});

function setup() {
  const find = vi.fn(async (_point: Point): Promise<Result<string[], PaintError>> => ok(['rocks', 'sky']));
  const select = vi.fn();
  const onError = vi.fn();
  return createRoot((dispose) => ({
    picker: createLayerPicker({
      find,
      toScreen: ({ x, y }) => ({ x: x * 2, y: y * 2 }),
      activeId: () => 'sky',
      select,
      onError
    }),
    find,
    select,
    onError,
    dispose
  }));
}

/** A contact that lands at the origin and lifts at `end`. */
function press({ canvasAction }: ReturnType<typeof createLayerPicker>, end: Point, cancelled = false) {
  canvasAction.run({ x: 0, y: 0 });
  canvasAction.move(end);
  canvasAction.end(cancelled);
}

const settled = () => new Promise((resolve) => setTimeout(resolve));
