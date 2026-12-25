import { psdEffectPainter, type PsdEffectPainter } from '@app-game/psd';
import { TILE_SIZE } from './brush';
import type { DocumentNode, TileChange } from './document';
import { stageOf, toPsdEffect, type LayerEffect } from './layerEffects';
import { coverageFactors, coverageTile, MASK_TILE_PIXELS, maskCoverage, type LayerMask } from './layerMask';
import { composeStack, tileSources } from './layerStack';
import { shownLayers, shownMask, type EffectCoverage } from './layerTree';
import { tileCoordinates, unpackTile, type TileData } from './tilePixels';

/**
 * Keeps where the effects of layers and folders paint in step with their shapes, a tile at a time: only the tiles a
 * changed one reaches are made again. `read` gives a tile version's bytes. Loads the codec when a drawing first has
 * an effect.
 */
export function createEffectCoverage(
  read: (data: TileData) => Promise<Uint8Array>,
  loadPainter: () => Promise<PsdEffectPainter> = psdEffectPainter
) {
  const styled = new Map<string, StyledNode>();
  let coverage: EffectCoverage = new Map();
  let painter: PsdEffectPainter | undefined;
  const load = async (data: TileData) => (data instanceof Uint8Array ? data : await read(data));

  return {
    /**
     * Brings the coverage up to date with `nodes`, the drawing's layer tree, which blends in linear light with
     * `linear`. The tiles `first` names, such as those in view, are made before the others, and those of one node change
     * together. Stops after the work under way once `pause` returns true; call again to go on. The masks of `coverage`
     * change in place. Returns the tiles that changed; whether the `first` ones are done, and whether all are; and
     * `coverage`, a new map only when a mask was added or removed.
     */
    async update(
      nodes: readonly DocumentNode[],
      linear: boolean,
      { pause = () => false, first = () => true }: { pause?: () => boolean; first?: (key: string) => boolean } = {}
    ) {
      const changes: TileChange[] = [];
      let replaced = retain(nodes);
      const result = (firstDone: boolean, done: boolean) => ({
        changes,
        firstDone,
        done,
        coverage: replaced ? publish() : coverage
      });
      for (const pass of ['first', 'rest'] as const) {
        for (const node of nodes) {
          if (!hasEffects(node)) {
            continue;
          }

          painter ??= await loadPainter();
          const kinds = node.effects.map(({ kind }) => kind).join();
          let state = styled.get(node.id);
          if (state?.kinds !== kinds) {
            state = newStyledNode(node, kinds);
            styled.set(node.id, state);
            replaced = true;
          }

          // The effects of what is inside a folder change its shape, so it is looked at again in each pass.
          const shape = node.kind === 'group' ? folderShape(node, nodes, linear) : layerShape(node);
          findStale(node.effects, state, shape, painter);
          const wanted = pass === 'first' ? first : () => true;
          const paused = await refresh(node.effects, state, shape, painter, wanted, pause);
          if (!paused || pass === 'rest') {
            publishTiles(state, changes);
          }

          if (paused) {
            return result(pass === 'rest', false);
          }
        }
      }

      return result(true, true);
    },

    /** The coverage as the last update left it. */
    coverage: () => coverage
  };

  /** Forgets the nodes that are gone or lost their effects; returns whether there were any. */
  function retain(nodes: readonly DocumentNode[]) {
    const kept = new Set(nodes.filter(hasEffects).map(({ id }) => id));
    let dropped = false;
    for (const id of styled.keys()) {
      if (!kept.has(id)) {
        styled.delete(id);
        dropped = true;
      }
    }

    return dropped;
  }

  function publish() {
    coverage = new Map([...styled].map(([id, { masks }]) => [id, masks]));
    return coverage;
  }

  /** The shape of a painted layer: the alpha of its pixels times its mask. */
  function layerShape(layer: Extract<DocumentNode, { tiles: unknown }>): Shape {
    const mask = shownMask(layer);
    return {
      settings: [mask?.id, mask?.inverted, mask?.outside],
      keys: [...layer.tiles.keys()],
      version: (key) => [layer.tiles.get(key), mask?.tiles.get(key)],
      async alpha(key) {
        const data = layer.tiles.get(key);
        if (!data) {
          return undefined;
        }

        const pixels = unpackTile(await load(data));
        const factors = mask && (await maskFactors(mask, key));
        return alphaTile((index) => pixels[index * 4 + 3]! * (factors ? factors[index]! : 1));
      }
    };
  }

  /** The shape of a folder: the alpha of its contents, effects included, composited on their own, times its mask. */
  function folderShape(folder: DocumentNode, nodes: readonly DocumentNode[], linear: boolean): Shape {
    const inside = new Set([folder.id]);
    // A folder comes after its contents, so the outer ones are seen first from the end.
    const contents = [...nodes]
      .reverse()
      .filter((node) => {
        const contained = node.parentId !== undefined && inside.has(node.parentId);
        if (contained) {
          inside.add(node.id);
        }

        return contained;
      })
      .reverse();
    const mask = shownMask(folder);
    const planes = contents.flatMap((node) => [
      ...(node.kind === 'group' ? [] : [node.tiles]),
      ...(node.mask ? [node.mask.tiles] : []),
      ...(styled.get(node.id)?.masks ?? []).map(({ tiles }) => tiles)
    ]);
    const layers = shownLayers(
      contents.map((node) => (node.parentId === folder.id ? { ...node, parentId: undefined } : node)),
      new Map([...styled].map(([id, { masks }]) => [id, masks]))
    );
    return {
      composited: true,
      // Any change of a node inside makes a new object of it.
      settings: [mask?.id, mask?.inverted, mask?.outside, ...contents],
      keys: [...new Set(planes.flatMap((tiles) => [...tiles.keys()]))],
      version: (key) => [mask?.tiles.get(key), ...planes.map((tiles) => tiles.get(key))],
      async alpha(key) {
        const sources = tileSources(key, load);
        const image = await composeStack(
          layers,
          MASK_TILE_PIXELS,
          sources.read,
          linear,
          undefined,
          sources.readMask,
          undefined,
          { origin: { x: tileCoordinates(key)[0] * TILE_SIZE, y: tileCoordinates(key)[1] * TILE_SIZE } }
        );
        const factors = mask && (await maskFactors(mask, key));
        return alphaTile((index) => Math.min(1, image[index * 4 + 3]!) * (factors ? factors[index]! : 1) * 255);
      }
    };
  }

  async function maskFactors(mask: LayerMask, key: string) {
    const data = mask.tiles.get(key);
    return coverageFactors(maskCoverage(data && (await load(data)), mask.outside), mask.inverted);
  }
}

/** Marks the tiles of each effect that the changes of `shape` and of the effect's own settings reach. */
function findStale(effects: readonly LayerEffect[], state: StyledNode, shape: Shape, painter: PsdEffectPainter) {
  const before = state.tiles;
  const after = new Map(shape.keys.map((key) => [key, shape.version(key)]));
  const moved = !sameItems(state.settings, shape.settings);
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter(
    (key) => moved || !sameItems(before.get(key) ?? [], after.get(key) ?? [])
  );
  for (const key of changed) {
    state.alphas.delete(key);
  }

  state.settings = shape.settings;
  state.tiles = after;
  for (const [index, effect] of effects.entries()) {
    const geometry = geometryOf(effect);
    const own = state.geometry[index] === geometry ? changed : [...new Set([...changed, ...after.keys()])];
    if (state.geometry[index] !== geometry) {
      state.geometry[index] = geometry;
      state.flat[index]!.clear();
    }

    // A Color Overlay covers the whole canvas and shows where the layer does; an effect that is off waits.
    if (effect.kind === 'colorOverlay' || effect.hidden) {
      continue;
    }

    const stale = state.stale[index]!;
    // Coverage that reached farther before goes too.
    if (own !== changed) {
      for (const key of [...state.masks[index]!.tiles.keys(), ...state.fresh[index]!.keys()]) {
        stale.add(key);
      }
    }

    const reach = Math.ceil(painter.reach(toPsdEffect(effect)) / TILE_SIZE);
    for (const key of own) {
      const [x, y] = tileCoordinates(key);
      for (let dy = -reach; dy <= reach; dy++) {
        for (let dx = -reach; dx <= reach; dx++) {
          stale.add(`${x + dx},${y + dy}`);
        }
      }
    }
  }
}

/**
 * Makes the stale tiles of `state` that are `wanted` again, a block of neighbours at a time, and keeps them in
 * `state.fresh`. Returns true when `pause` stopped it, after at least one block, before the last of them.
 */
async function refresh(
  effects: readonly LayerEffect[],
  state: StyledNode,
  shape: Shape,
  painter: PsdEffectPainter,
  wanted: (key: string) => boolean,
  pause: () => boolean
) {
  const { alphas } = state;
  const alphaOf = async (key: string) => {
    let alpha = alphas.get(key);
    if (!alpha && state.tiles.has(key)) {
      alpha = await shape.alpha(key);
      if (alpha) {
        if (alphas.size >= MAX_SHAPE_TILES) {
          alphas.clear();
        }

        alphas.set(key, alpha);
      }
    }

    return alpha;
  };
  const work = effects.flatMap((effect, index) =>
    blocks([...state.stale[index]!].filter(wanted), isSlow(effect) ? 1 : BLOCK_SIDE).map((keys) => ({
      effect,
      index,
      keys
    }))
  );
  for (const [done, { effect, index, keys }] of work.entries()) {
    const shown = stageOf(effect) === 'inside' ? keys.filter((key) => state.tiles.has(key)) : keys;
    const covered = shown.length
      ? await coverBlock(effect, shown, alphaOf, painter, state.flat[index]!)
      : new Map<string, Uint8Array>();
    for (const key of keys) {
      state.fresh[index]!.set(key, covered.get(key));
      state.stale[index]!.delete(key);
    }

    if (done < work.length - 1 && pause()) {
      return true;
    }
  }

  if (!shape.composited && state.stale.every(({ size }) => size === 0)) {
    alphas.clear();
  }

  return false;
}

/** Puts the tiles made since the last time into the masks and adds those that differ to `changes`. */
function publishTiles(state: StyledNode, changes: TileChange[]) {
  for (const [index, fresh] of state.fresh.entries()) {
    const mask = state.masks[index]!;
    for (const [key, after] of fresh) {
      const before = mask.tiles.get(key);
      if (after) {
        mask.tiles.set(key, after);
      } else {
        mask.tiles.delete(key);
      }

      if (before || after) {
        changes.push({ layerId: mask.id, key, before, after });
      }
    }

    fresh.clear();
  }
}

/**
 * The covered tiles among `keys`, which lie in one block, of `effect` on the shape `alphaOf` gives. `flat` keeps what
 * a shape of one alpha gives far from its edges, by that alpha: large painted areas are mostly that.
 */
async function coverBlock(
  effect: LayerEffect,
  keys: readonly string[],
  alphaOf: (key: string) => Promise<Uint8Array | undefined>,
  painter: PsdEffectPainter,
  flat: Map<number, number>
): Promise<Map<string, Uint8Array>> {
  const settings = toPsdEffect(effect);
  const reach = painter.reach(settings);
  const tiles = keys.map((key) => ({ key, x: tileCoordinates(key)[0], y: tileCoordinates(key)[1] }));
  const columns = tiles.map(({ x }) => x);
  const rows = tiles.map(({ y }) => y);
  const left = Math.min(...columns) * TILE_SIZE - reach;
  const top = Math.min(...rows) * TILE_SIZE - reach;
  const width = (Math.max(...columns) + 1) * TILE_SIZE + reach - left;
  const height = (Math.max(...rows) + 1) * TILE_SIZE + reach - top;
  const window = new Uint8Array(width * height);
  let any = false;
  for (let y = Math.floor(top / TILE_SIZE); y * TILE_SIZE < top + height; y++) {
    for (let x = Math.floor(left / TILE_SIZE); x * TILE_SIZE < left + width; x++) {
      const alpha = await alphaOf(`${x},${y}`);
      if (alpha) {
        any = true;
        copyRows(alpha, { left: x * TILE_SIZE, top: y * TILE_SIZE, width: TILE_SIZE, height: TILE_SIZE }, window, {
          left,
          top,
          width,
          height
        });
      }
    }
  }

  const covered = new Map<string, Uint8Array>();
  if (!any) {
    return covered;
  }

  const alpha = window.every((value) => value === window[0]) ? window[0]! : undefined;
  const known = alpha === undefined ? undefined : flat.get(alpha);
  if (known !== undefined) {
    const tile = coverageTile(new Uint8Array(MASK_TILE_PIXELS).fill(known), 0);
    return tile ? new Map(keys.map((key) => [key, tile])) : covered;
  }

  const coverage = painter.coverage(settings, window, width);
  if (alpha !== undefined) {
    flat.set(alpha, coverage[reach * width + reach]!);
  }

  for (const { key, x, y } of tiles) {
    const tile = new Uint8Array(MASK_TILE_PIXELS);
    copyRows(coverage, { left, top, width, height }, tile, {
      left: x * TILE_SIZE,
      top: y * TILE_SIZE,
      width: TILE_SIZE,
      height: TILE_SIZE
    });
    const packed = coverageTile(tile, 0);
    if (packed) {
      covered.set(key, packed);
    }
  }

  return covered;
}

/** A tile of the alphas, 0–255, that `at` gives by pixel. */
function alphaTile(at: (index: number) => number) {
  const tile = new Uint8Array(MASK_TILE_PIXELS);
  for (let index = 0; index < tile.length; index++) {
    tile[index] = Math.round(at(index));
  }

  return tile;
}

type Area = { left: number; top: number; width: number; height: number };

/** Copies the pixels, a byte each, that the areas `from` and `to` share. */
function copyRows(source: Uint8Array, from: Area, target: Uint8Array, to: Area) {
  const left = Math.max(from.left, to.left);
  const right = Math.min(from.left + from.width, to.left + to.width);
  const bottom = Math.min(from.top + from.height, to.top + to.height);
  for (let y = Math.max(from.top, to.top); y < bottom && left < right; y++) {
    const start = (y - from.top) * from.width + left - from.left;
    target.set(source.subarray(start, start + right - left), (y - to.top) * to.width + left - to.left);
  }
}

/** `keys` in groups of neighbours `side` tiles across, which share most of the shape around them. */
function blocks(keys: Iterable<string>, side: number): string[][] {
  const groups = new Map<string, string[]>();
  for (const key of keys) {
    const [x, y] = tileCoordinates(key);
    const block = `${Math.floor(x / side)},${Math.floor(y / side)}`;
    groups.set(block, [...(groups.get(block) ?? []), key]);
  }

  return [...groups.values()];
}

/** Whether `effect` measures distances from the shape's edge, which takes tens of times longer than a blur. */
function isSlow(effect: LayerEffect) {
  return (
    effect.kind === 'stroke' || ('spread' in effect && (effect.spread > 0 || ('precise' in effect && effect.precise)))
  );
}

/** Tiles along each side of a block that is covered at once; the slow effects go one by one, for shorter pauses. */
const BLOCK_SIDE = 3;

/** Tiles of a shape kept while its effects are covered. */
const MAX_SHAPE_TILES = 128;

/** The settings of `effect` that its coverage depends on. */
function geometryOf(effect: LayerEffect) {
  return JSON.stringify({ ...effect, blend: undefined, opacity: undefined, color: undefined });
}

function sameItems(a: readonly unknown[], b: readonly unknown[]) {
  return a.length === b.length && a.every((item, index) => sameVersion(item, b[index]));
}

/** Whether two items name the same thing; a stored tile's reference is a new object each time it is read. */
function sameVersion(a: unknown, b: unknown) {
  return a === b || (isReference(a) && isReference(b) && a.storageId === b.storageId);
}

function isReference(value: unknown): value is { storageId: string } {
  return !!value && typeof value === 'object' && 'storageId' in value;
}

function newStyledNode(node: Styled, kinds: string): StyledNode {
  return {
    kinds,
    masks: node.effects.map(({ kind }, index) => ({
      id: `${node.id}:effect-${index}`,
      outside: kind === 'colorOverlay' ? 255 : 0,
      enabled: true,
      linked: true,
      inverted: false,
      tiles: new Map()
    })),
    geometry: [],
    stale: node.effects.map(() => new Set()),
    fresh: node.effects.map(() => new Map()),
    flat: node.effects.map(() => new Map()),
    alphas: new Map(),
    settings: [],
    tiles: new Map()
  };
}

/** A node's effects as they were last covered. */
type StyledNode = {
  /** The kinds of effects, whose masks these are. */
  kinds: string;
  masks: LayerMask[];
  /** The settings each mask was made with. */
  geometry: string[];
  /** The tiles of each mask that are out of date. */
  stale: Set<string>[];
  /** Tiles made again that the masks do not have yet. */
  fresh: Map<string, Uint8Array | undefined>[];
  /** The coverage each mask has far inside a shape of one alpha, by that alpha. */
  flat: Map<number, number>[];
  /** Tiles of the shape read so far: while an update is under way, or for good where `Shape.composited` says so. */
  alphas: Map<string, Uint8Array>;
  /** What the coverage was made of, apart from the shape's tiles. */
  settings: readonly unknown[];
  /** The version of every tile of the shape that the coverage was made of. */
  tiles: Map<string, readonly unknown[]>;
};

/** The shape effects follow, in tiles. */
type Shape = {
  /** Its tiles take a composite of many layers each, so they are worth keeping between updates. */
  composited?: true;
  /** Equal, item by item, while only the tiles that change version change the shape. */
  settings: readonly unknown[];
  /** The tiles that may hold a part of it. */
  keys: readonly string[];
  /** What tile `key` is made of; equal item by item for an unchanged one. */
  version: (key: string) => readonly unknown[];
  /** The shape's alpha in tile `key`; undefined for an empty tile. */
  alpha: (key: string) => Promise<Uint8Array | undefined>;
};

type Styled = DocumentNode & { effects: readonly LayerEffect[] };

/** Whether `node` has effects that follow its shape. An adjustment has no shape. */
function hasEffects(node: DocumentNode): node is Styled {
  return !!node.effects?.length && (node.kind === 'group' || !node.adjustment);
}
