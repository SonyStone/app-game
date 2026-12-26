import type { Camera, ViewSize } from '@app-game/paint-core/camera';
import type { GroupBlendMode } from '@app-game/paint-core/document';
import type { PaintEvent } from '@app-game/paint-core/protocol';
import type { Result } from 'neverthrow';
import { createEffect, createSignal, onCleanup, type Accessor } from 'solid-js';
import type { PaintError } from '../../shared/errors';

/**
 * Keeps small pictures of the drawing with `layer` in each of `modes`, for a list to choose a mode by, from the engine
 * that draws the canvas. Draws them at once and again when `layer` or `drawing` changes, a moment after the last
 * change of a series such as a slider's drag; until the new ones are all there it keeps the ones before. Asks for a few
 * at a time, so that a stroke begun meanwhile waits for no more than those. Must be created within a Solid owner,
 * whose disposal ends it.
 *
 * Returns `undefined` until the first pictures are there, then either them by mode or `alike`: the modes make no
 * difference to this layer, as when it is empty, hidden or has nothing below it, or the engine could not draw them, so
 * that the list had better show samples.
 */
export function createBlendPictures(options: {
  draw: DrawBlendPictures;
  layer: Accessor<string>;
  modes: Accessor<readonly GroupBlendMode[]>;
  /** Anything that is replaced when the drawing changes, such as the document's state. */
  drawing: Accessor<unknown>;
}): Accessor<ReadonlyMap<GroupBlendMode, BlendPicture> | 'alike' | undefined> {
  const [pictures, setPictures] = createSignal<ReadonlyMap<GroupBlendMode, BlendPicture> | 'alike'>();
  /** Counts the series asked for; an earlier one stops at its next reply. */
  let latest = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  createEffect(
    () => ({ layer: options.layer(), modes: options.modes(), drawing: options.drawing() }),
    ({ layer, modes }, before) => {
      clearTimeout(timer);
      const series = ++latest;
      timer = setTimeout(() => void drawAll(series, layer, modes), before?.layer === layer ? settleMs : 0);
    }
  );
  onCleanup(() => {
    clearTimeout(timer);
    latest++;
  });

  return pictures;

  async function drawAll(series: number, layer: string, modes: readonly GroupBlendMode[]) {
    const drawn = new Map<GroupBlendMode, BlendPicture>();
    let camera: Camera | undefined;
    for (let start = 0; start < modes.length; start += atOnce) {
      const result = await options.draw(layer, modes.slice(start, start + atOnce), pictureSize, camera);
      if (series !== latest) {
        return;
      }

      if (result.isErr()) {
        setPictures((shown) => shown ?? 'alike');
        return;
      }

      if (!result.value) {
        setPictures('alike');
        return;
      }

      camera = result.value.camera;
      result.value.pictures.forEach((picture) => drawn.set(picture.mode, picture));
    }

    setPictures(drawn);
  }
}

/** Draws the view with `layer` in each of `modes`; see `PaintEngine.blendPictures`. */
export type DrawBlendPictures = (
  layer: string,
  modes: readonly GroupBlendMode[],
  size: ViewSize,
  camera?: Camera
) => Promise<Result<BlendPictures, PaintError>>;

type BlendPictures = Extract<Extract<PaintEvent, { type: 'blend-pictures' }>['result'], { ok: true }>['value'];

/** The view with a layer in one blend mode: opaque RGBA, row by row. */
export type BlendPicture = NonNullable<BlendPictures>['pictures'][number];

/** Pixels of a picture, two for each CSS pixel of its tile. */
const pictureSize: ViewSize = { width: 210, height: 140 };
/** How many modes one request asks for. */
const atOnce = 9;
/** How long the drawing stays as it is before the pictures follow it. */
const settleMs = 200;
