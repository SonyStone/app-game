import type { Point } from '@app-game/paint-core/camera';
import type { Result } from 'neverthrow';
import { getOwner, isDisposed } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import type { PaintError } from '../../shared/errors';

/**
 * Chooses the active layer by its paint on the canvas instead of its row in a list. After `toggle` the next contact
 * picks the layer under it, following the contact until it lifts: the topmost layer painted there, or the one under
 * the active layer when that is painted there too, so that repeated picks go down through them (see `layerUnder`). It
 * stays armed over empty canvas, until a layer is found or the pick is cancelled. Must be created within a Solid owner.
 */
export function createLayerPicker(options: {
  /** Finds the layers painted at a canvas point, topmost first; see `PaintEngine.layersAt`. */
  find: (point: Point) => Promise<Result<string[], PaintError>>;
  /** Converts a document point to CSS pixels of the canvas. */
  toScreen: (point: Point) => Point;
  activeId: () => string;
  /** Makes the found layer active. */
  select: (id: string) => void;
  onError: (error: PaintError) => void;
}) {
  const owner = getOwner()!;
  const state = createTransactionalStore({ armed: false });
  const setArmed = (armed: boolean) =>
    state.transact((draft) => {
      draft.armed = armed;
    });
  /** The contact's latest document point. */
  let contact: Point | undefined;

  return {
    /** The next canvas contact picks a layer instead of painting. */
    armed: () => state.state.armed,
    toggle: () => setArmed(!state.peek((s) => s.armed)),
    cancel: () => setArmed(false),
    find: options.find,
    /** Canvas contact handler for `attachInput`. */
    canvasAction: {
      enabled: () => state.peek((s) => s.armed),
      run(point: Point) {
        contact = point;
      },
      move(point: Point) {
        contact = point;
      },
      end(cancelled: boolean) {
        if (contact && !cancelled) {
          void pick(options.toScreen(contact));
        }

        contact = undefined;
      }
    }
  };

  async function pick(point: Point) {
    const found = await options.find(point);
    if (isDisposed(owner) || !state.peek((s) => s.armed)) {
      return;
    }

    if (found.isErr()) {
      setArmed(false);
      options.onError(found.error);
      return;
    }

    const id = layerUnder(found.value, options.activeId());
    if (id !== undefined) {
      setArmed(false);
      options.select(id);
    }
  }
}

/**
 * The layer of `found`, topmost first, that a pick takes while `activeId` is active: the one below the active layer,
 * going round to the topmost, which is also the first; undefined where nothing is painted.
 */
export function layerUnder(found: readonly string[], activeId: string): string | undefined {
  return found[(found.indexOf(activeId) + 1) % (found.length || 1)];
}
