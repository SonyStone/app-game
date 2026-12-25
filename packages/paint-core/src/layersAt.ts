import { TILE_SIZE } from './brush';
import type { DocumentNode } from './document';
import { effectiveCoverage, maskCoverageAt, type LayerMask } from './layerMask';
import { clipBases } from './layerTree';
import type { DocumentRect } from './layersInView';
import { pixelAt, type TileData } from './tilePixels';

/**
 * Ids of the raster layers that show paint of their own somewhere in `area`, in document pixels, topmost first. Counts
 * what a layer lends the picture there: its paint after its mask, opacity and clipping and those of the folders around
 * it, so a hidden, masked or barely visible layer is left out. Whether the paint above covers it does not matter; an
 * adjustment has no paint and is never listed. `read` loads a tile version from storage.
 */
export async function layersAt(
  nodes: readonly DocumentNode[],
  area: DocumentRect,
  read: (tile: TileData) => Promise<Uint8Array>
): Promise<string[]> {
  const points = samplePoints(area);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const bases = clipBases(nodes);
  const loaded = new Map<TileData, Promise<Uint8Array>>();
  const load = (tile: TileData) => {
    const bytes = loaded.get(tile) ?? read(tile);
    loaded.set(tile, bytes);
    return bytes;
  };
  const painted: string[] = [];

  for (const node of nodes) {
    if (node.kind === 'group' || node.adjustment || !around(node).every(({ visible }) => visible)) {
      continue;
    }

    for (const point of points) {
      if ((await coverageAt(node, point)) >= noticeable) {
        painted.push(node.id);
        break;
      }
    }
  }

  return painted.reverse();

  /** `node` with everything that can hide it: its clipping base and the folders around it. */
  function around(node: DocumentNode): DocumentNode[] {
    const base = bases.get(node.id);
    const folder = byId.get(node.parentId!);
    return [node, ...(base ? [base] : []), ...(folder ? around(folder) : [])];
  }

  /** How much of `point` the paint of `node` covers as the drawing shows it, 0–1. */
  async function coverageAt(node: DocumentNode, point: SamplePoint) {
    let coverage = 1;
    for (const { opacity, mask, ...rest } of around(node)) {
      coverage *= opacity;
      if (coverage > 0 && rest.kind !== 'group') {
        const tile = rest.tiles.get(point.key);
        coverage *= tile ? pixelAt(await load(tile), point.index)[3] / 255 : 0;
      }

      if (coverage > 0 && mask?.enabled) {
        coverage *= (await maskAt(mask, point)) / 255;
      }
    }

    return coverage;
  }

  async function maskAt(mask: LayerMask, { key, index }: SamplePoint) {
    const tile = mask.tiles.get(key);
    return effectiveCoverage(maskCoverageAt(tile && (await load(tile)), mask.outside, index), mask.inverted);
  }
}

/** The least coverage that counts as paint: about what a soft brush's rim fades to before the eye loses it. */
const noticeable = 0.05;

/** A document pixel as its tile's key and its row-major place in the tile. */
type SamplePoint = { key: string; index: number };

/** The document pixels of `area` to look at, at least one: all of them, or an even grid over a large area. */
function samplePoints(area: DocumentRect): SamplePoint[] {
  const along = (start: number, length: number) => {
    const first = Math.floor(start);
    const count = Math.max(1, Math.ceil(start + length) - first);
    const steps = Math.min(count, samplesPerSide);
    return Array.from({ length: steps }, (_, step) => first + Math.floor(((step + 0.5) * count) / steps));
  };
  const columns = along(area.left, area.width);

  return along(area.top, area.height).flatMap((y) =>
    columns.map((x) => {
      const tx = Math.floor(x / TILE_SIZE);
      const ty = Math.floor(y / TILE_SIZE);
      return { key: `${tx},${ty}`, index: (y - ty * TILE_SIZE) * TILE_SIZE + x - tx * TILE_SIZE };
    })
  );
}

const samplesPerSide = 16;
