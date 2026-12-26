import { attempt } from '../asyncResult';
import { screenToWorld, type Camera, type ViewSize } from '../camera';
import type { DocumentNode, GroupBlendMode } from '../document';
import { shownLayers } from '../layerTree';
import type { Command } from './context';
import type { RuntimeState } from './runtimeState';

/**
 * Pictures of a part of the view with a layer in other blend modes, and the `camera` that shows that part, for asking
 * for more of the same part; `null` where the mode makes no difference in view, as for a layer that is empty, hidden
 * or has nothing below it.
 */
export type BlendPictures = { camera: Camera; pictures: BlendPicture[] } | null;

/** One mode's picture: opaque RGBA over the paper, row by row. */
export type BlendPicture = { mode: GroupBlendMode; width: number; height: number; pixels: Uint8ClampedArray<ArrayBuffer> };

/**
 * Draws what the canvas would show if a layer or folder had each of the asked blend modes, small, as `blend-pictures`
 * asks. The drawing, its history and the canvas stay as they are: each picture is a frame of a target of its own, by
 * the renderer that draws the canvas, so that everything around the layer counts as it does there.
 */
export async function drawBlendPictures(
  runtime: Pick<RuntimeState, 'document' | 'frame' | 'post' | 'view'>,
  { requestId, layer, modes, size, camera }: Command<'blend-pictures'>
) {
  const { document, frame, post, view } = runtime;
  const result = await attempt(async (): Promise<BlendPictures> => {
    const { renderer } = frame;
    if (!renderer || frame.lost) {
      throw new Error('The drawing engine is not ready.');
    }

    const node = document.nodes.find(({ id }) => id === layer);
    if (!node) {
      throw new Error('The layer is no longer there.');
    }

    const target = new OffscreenCanvas(1, 1);
    const draw = async (modes: readonly GroupBlendMode[], camera: Camera, size: ViewSize) => {
      const pictures: Promise<BlendPicture>[] = [];
      for (const [index, mode] of modes.entries()) {
        const nodes = document.nodes.map((other) => (other === node ? ({ ...node, blend: mode } as DocumentNode) : other));
        const layers = [...shownLayers(nodes, document.effectCoverage)];
        // Every mode shows the same pages, so only the first has any to wait for.
        await (index ? renderer.render(layers, camera, size, 1, false, target) : renderer.renderRefined(layers, camera, size, target));
        // The copy is submitted at once; the next mode may be drawn while it is on its way.
        pictures.push(
          renderer.readPresented(target).then(({ width, height, data }) => ({ mode, width, height, pixels: data }))
        );
      }

      return Promise.all(pictures);
    };
    try {
      let shown = camera;
      if (!shown) {
        const whole = { width: size.width, height: Math.round((size.width * view.size.height) / view.size.width) };
        const small = { ...view.camera, zoom: (view.camera.zoom * whole.width) / view.size.width };
        const area = differingArea(await draw(tellingModes, small, whole));
        shown = area && closeUp(area, small, whole, size);
      }

      return shown ? { camera: shown, pictures: await draw(modes, shown, size) } : null;
    } finally {
      renderer.releaseTarget(target);
    }
  });
  post({
    type: 'blend-pictures',
    requestId,
    result: result.ok ? result : { ok: false, error: result.error.message }
  });
}

/** Modes that between them change any color that lies over another. */
const tellingModes = ['normal', 'multiply', 'screen', 'difference'] as const;

/**
 * The box of the pixels in which some of `pictures`, all of one size, differ from the first, without the few farthest
 * out; undefined where hardly any do.
 */
export function differingArea([first, ...rest]: readonly BlendPicture[]): Box | undefined {
  const { width, height, pixels } = first!;
  const columns = new Array<number>(width).fill(0);
  const rows = new Array<number>(height).fill(0);
  let count = 0;
  for (let index = 0; index < width * height; index++) {
    const at = index * 4;
    const differs = rest.some(
      ({ pixels: other }) =>
        Math.abs(other[at]! - pixels[at]!) +
          Math.abs(other[at + 1]! - pixels[at + 1]!) +
          Math.abs(other[at + 2]! - pixels[at + 2]!) >
        visible
    );
    if (differs) {
      count++;
      columns[index % width]!++;
      rows[Math.floor(index / width)]!++;
    }
  }

  if (count < width * height * 0.0005) {
    return undefined;
  }

  const [left, right] = middle(columns, count);
  const [top, bottom] = middle(rows, count);
  return { left, right, top, bottom };
}

/** The camera that shows `area` of a view, drawn by `camera` in `view`, as large as it fits a picture of `size`. */
export function closeUp(area: Box, camera: Camera, view: ViewSize, size: ViewSize): Camera {
  const aspect = size.width / size.height;
  const width = Math.max(
    (area.right - area.left) * surroundings,
    (area.bottom - area.top) * surroundings * aspect,
    view.width * closest
  );
  // A picture covers its area rather than show what lies outside the view.
  const shown = Math.min(width, view.width, view.height * aspect);
  const center = {
    x: clamp((area.left + area.right) / 2, shown / 2, view.width - shown / 2),
    y: clamp((area.top + area.bottom) / 2, shown / aspect / 2, view.height - shown / aspect / 2)
  };
  return { ...camera, ...screenToWorld(center, camera, view), zoom: (camera.zoom * size.width) / shown };
}

/** A part of a picture, in its pixels. */
type Box = { left: number; top: number; right: number; bottom: number };

/** The range of `counts` that holds all of their `total` but a hundredth at either end. */
function middle(counts: readonly number[], total: number): [number, number] {
  const edge = (indexes: Iterable<number>) => {
    let passed = 0;
    for (const index of indexes) {
      passed += counts[index]!;
      if (passed > total / 100) {
        return index;
      }
    }

    return 0;
  };
  return [edge(counts.keys()), edge([...counts.keys()].reverse()) + 1];
}

function clamp(value: number, least: number, most: number) {
  return Math.min(most, Math.max(least, value));
}

/** The least sum of the differences of three channels, 0–765, that counts. */
const visible = 24;
/** How much larger than the area in question its picture's part of the view is. */
const surroundings = 1.15;
/** The least part of the view's width that a picture shows, so that a small mark keeps its surroundings. */
const closest = 0.2;
