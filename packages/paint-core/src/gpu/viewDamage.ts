import type { Camera, ViewSize } from '../camera';
import { dirtyRegion, type DirtyRegion } from './dirtyRegion';
import type { PaintBounds } from './paintBounds';

/** Tracks one viewport independently. A dormant view falls back to a full redraw after 4096 distinct tiles.
 * A completed frame acknowledges only its own revision, preserving invalidations received during GPU/I/O waits.
 */
export function createViewDamage(limit = 4096) {
  let revision = 0;
  /** Counts the changes of pixels alone: another way of compositing the same pixels leaves it as it is. */
  let content = 0;
  let signature: string | undefined;
  let full = true;
  const tiles = new Map<string, PaintBounds | undefined>();
  return {
    /** Accumulates tile-local writes. A whole-tile invalidation dominates until presentation. */
    mark(key: string, bounds?: PaintBounds) {
      revision++;
      content++;
      if (full) {
        return;
      }

      const previous = tiles.get(key);
      if (!bounds || !tiles.has(key)) {
        tiles.set(key, bounds);
      } else if (previous) {
        const x = Math.min(previous.x, bounds.x);
        const y = Math.min(previous.y, bounds.y);
        tiles.set(key, {
          x,
          y,
          width: Math.max(previous.x + previous.width, bounds.x + bounds.width) - x,
          height: Math.max(previous.y + previous.height, bounds.y + bounds.height) - y
        });
      }

      if (tiles.size > limit) {
        full = true;
        tiles.clear();
      }
    },
    /** Invalidates the whole view: any of its pixels may have changed, as when page coverage was refined. */
    invalidate() {
      content++;
      this.recompose();
    },
    /** Redraws the whole view because its layers composite in another way; their pixels are the same but for marks. */
    recompose() {
      revision++;
      full = true;
      tiles.clear();
    },
    /** Captures the work for one frame; camera, layer settings and backing dimensions belong in signature. */
    plan(nextSignature: string, camera: Camera, size: ViewSize, pixels: ViewSize): DamagePlan {
      const redraw = full || signature !== nextSignature;
      return {
        revision,
        content,
        signature: nextSignature,
        full: redraw,
        region: redraw ? { x: 0, y: 0, ...pixels } : dirtyRegion(tiles, camera, size, pixels)
      };
    },
    /** Call only after successful presentation, including a cached view with exclusively offscreen changes. */
    presented(plan: DamagePlan) {
      if (plan.revision !== revision) {
        return;
      }

      signature = plan.signature;
      full = false;
      tiles.clear();
    }
  };
}

/** Immutable frame decision, retained across asynchronous tile reads. */
export type DamagePlan = {
  revision: number;
  /** Equal in two frames of a target when every pixel of every layer is the same in both. */
  content: number;
  signature: string;
  full: boolean;
  region: DirtyRegion | undefined;
};
