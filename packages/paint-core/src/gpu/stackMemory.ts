import type { ShownLayer } from '../layerTree';

/**
 * Decides which layers of a view need not be composited again. While one layer changes from frame to frame, as its
 * opacity or an adjustment follows the pen, everything below it stays the same: the first such frame keeps the image
 * of the layers below, and the next ones start from it.
 */
export function createStackMemory() {
  /** What the latest whole frame composited: `context` is everything besides the settings of the layers. */
  let last: { context: string; keys: readonly string[] } | undefined;
  /** The layers the kept image holds, from the bottom. */
  let kept: { context: string; keys: readonly string[] } | undefined;

  return {
    /**
     * Compares the frame about to be composited with the latest one, given the `layers` and a key of each for all that
     * its composite depends on besides `context`. `from` counts the layers the kept image already holds. With `keep`
     * set, the image of that many layers is to be kept for the frames that follow.
     */
    plan(context: string, keys: readonly string[], layers: readonly ShownLayer[]) {
      const changed = last?.context === context ? sharedStart(last.keys, keys) : 0;
      last = { context, keys };

      if (kept && (kept.context !== context || sharedStart(kept.keys, keys) < kept.keys.length)) {
        kept = undefined;
      }

      const from = kept?.keys.length ?? 0;
      let keep = Math.min(changed, layers.length - 1);
      while (keep > from && !startsAnew(layers, keep)) {
        keep--;
      }

      if (keep - from < minimumLayers) {
        return { from, keep: undefined };
      }

      kept = { context, keys: keys.slice(0, keep) };
      return { from, keep };
    },

    /** Whether an image is kept. */
    get active() {
      return !!kept;
    },

    /** Forgets the kept image, for example when a frame could not composite it. */
    forget() {
      last = undefined;
      kept = undefined;
    }
  };
}

/** Whether nothing below layer `index` matters to it but the finished image: no folder or clipping base spans both. */
function startsAnew(layers: readonly ShownLayer[], index: number) {
  const layer = layers[index]!;
  const outer = outermost(layer);
  return outer
    ? !outer.clipping && !outer.clipGroup && outer !== outermost(layers[index - 1]!)
    : !layer.clipping && !layer.clipGroup;
}

function outermost({ group }: ShownLayer) {
  while (group?.parent) {
    group = group.parent;
  }

  return group;
}

/** How many items `a` and `b` have in common from the start. */
function sharedStart(a: readonly string[], b: readonly string[]) {
  const end = Math.min(a.length, b.length);
  let index = 0;
  while (index < end && a[index] === b[index]) {
    index++;
  }

  return index;
}

/** Fewer layers are composited again as fast as their image is copied. */
const minimumLayers = 2;
