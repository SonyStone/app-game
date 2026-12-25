import type { DocumentNode } from './document';
import { canonicalJson } from './documentFeatures';
import { MASK_TILE_PIXELS, maskCoverage } from './layerMask';
import { isEmptyPackedTile, tileHasAlpha, unpackTile, type TileData, type TileReference } from './tilePixels';

/**
 * Content at one commit. IDs select nodes by their position in the ordered tree so replay may allocate fresh IDs.
 * The legacy debug probe supplies null for activeId because its protocol input has no selection.
 */
export type DocumentHashState = {
  nodes: readonly DocumentNode[];
  linearBlending: boolean;
  activeId: string | null;
  maskTarget: boolean;
  features?: Readonly<Record<string, unknown>>;
  /** Version 1 is the layer-only hash used by legacy intent tapes. */
  version?: 1 | 2;
};

/**
 * Hashes the ordered layer tree, all layer and mask properties, plane roots, edit target, and persisted features.
 * Resident and previously hashed versions work synchronously. Supply a reader for cold storage references.
 */
export function documentHash(state: DocumentHashState): string;
export function documentHash(state: DocumentHashState, read: ReadTile): Promise<string>;
export function documentHash(state: DocumentHashState, read?: ReadTile): string | Promise<string> {
  const { nodes, linearBlending, activeId, maskTarget } = state;
  const positions = new Map(nodes.map((node, index) => [node.id, index]));
  const active = activeId === null ? null : [positions.get(activeId), maskTarget];
  const root = (planes: Map<string, Plane>) => {
    const layers = nodes.map((node) => [
      node.parentId === undefined ? null : positions.get(node.parentId),
      node.kind ?? 'raster', node.name, node.visible, node.opacity, node.blend, !!node.clipping,
      node.kind !== 'group' && !!node.alphaLock,
      node.kind === 'group' ? null : planes.get(node.id)!.hash,
      node.mask
        ? [node.mask.enabled, node.mask.linked, node.mask.inverted, planes.get(node.mask.id)!.hash]
        : null,
      // Only where present, so that the hashes of drawings without them stay what they were.
      ...((node.fill ?? 1) !== 1 || node.clipsApart || node.alphaFills
        ? [node.fill ?? 1, !!node.clipsApart, !!node.alphaFills]
        : []),
      ...(node.kind !== 'group' && node.adjustment ? [
            hashBytes(node.adjustment.ramp),
            node.psd?.label ?? null,
            ...(node.adjustmentSettings ? [canonicalJson(node.adjustmentSettings)] : [])
          ] : []),
      ...(node.effects ? [canonicalJson(node.effects)] : [])
    ]);
    return state.version === 1
      ? hashRecord([linearBlending, active, layers])
      : hashRecord([2, linearBlending, active, layers, canonicalJson(state.features ?? {})]);
  };

  if (read) {
    return readPlanes(nodes, read).then(root);
  }

  return root(new Map(mapPlanes(nodes, (tiles, outside) => digestPlane(tiles, outside))));
}

/**
 * FNV-1a-64 over unpacked premultiplied RGBA (zero RGB at zero alpha), or one stored coverage byte per pixel
 * when mask outside coverage is supplied. A cold reference requires a reader through documentHash first.
 *
 * The digest is cached per tile object. That relies on the document's guarantee that committed tile versions are
 * immutable: `document.commit` takes ownership of the bytes it is given (a dense tile is stored as the same buffer),
 * and undo history and storage already depend on nobody writing into them afterwards.
 */
export function tileHash(tile: TileData, outside?: number): string {
  return digestTile(tile, outside, leafCache(outside)).hash;
}

/**
 * The hash `readLayerTileHashes` reports for tile version `tile`, whose loaded bytes are `bytes` (`tile` itself for a
 * resident one), or null where that report omits the tile: it is implicit, as a transparent color tile, a mask tile
 * uniformly equal to `outside` or a version storage lost. A digest already cached for the version is reused.
 */
export function leafHash(tile: TileData, bytes: Uint8Array, outside?: number): string | null {
  const leaves = leafCache(outside);
  const cached = leaves.get(tile);
  if (cached) {
    return cached.implicit ? null : cached.hash;
  }

  const leaf = digestBytes(bytes, outside);
  // Storage substitutes the eight-byte empty packet on loss, as `readLeaves` notes; that says nothing of the version.
  if (tile instanceof Uint8Array || bytes.byteLength === tile.byteLength || !isEmptyPackedTile(bytes)) {
    leaves.set(tile, leaf);
  }

  return leaf.implicit ? null : leaf.hash;
}

/**
 * Hashes the sorted [key, tile hash] pairs, including the mask's outside coverage. A transparent color tile and
 * a mask tile uniformly equal to outside each contribute exactly as a missing tile on their respective planes.
 */
export function planeHash(tiles: ReadonlyMap<string, TileData>, outside?: number): string {
  return digestPlane(tiles, outside).hash;
}

/** The debug bridge's sparse per-plane tile hashes, keyed by the actual layer and mask IDs. */
export async function readLayerTileHashes(nodes: readonly DocumentNode[], read: ReadTile) {
  const planes = await readPlanes(nodes, read);
  return Object.fromEntries(Array.from(planes, ([id, plane]) => [id, Object.fromEntries(plane.entries)] as const));
}

type ReadTile = (tile: TileData) => Promise<Uint8Array>;
type TileMap = ReadonlyMap<string, TileData>;
type Plane = { hash: string; entries: [string, string][] };

/**
 * Captures every plane's versions before the first read, so edits made while storage reads cannot change what is
 * hashed. Reads run one at a time: a reader may hand back one reused scratch buffer.
 */
async function readPlanes(nodes: readonly DocumentNode[], read: ReadTile) {
  const captured = mapPlanes(nodes, (tiles, outside) => ({ tiles, versions: new Map(tiles), outside }));
  const planes = new Map<string, Plane>();
  for (const [id, { tiles, versions, outside }] of captured) {
    planes.set(id, await digestPlane(tiles, outside, read, versions));
  }

  return planes;
}

function mapPlanes<T>(nodes: readonly DocumentNode[], visit: (tiles: TileMap, outside?: number) => T) {
  const planes: [string, T][] = [];
  for (const node of nodes) {
    if (node.kind !== 'group') {
      planes.push([node.id, visit(node.tiles)]);
    }

    if (node.mask) {
      planes.push([node.mask.id, visit(node.mask.tiles, node.mask.outside)]);
    }
  }

  return planes;
}

function digestPlane(tiles: TileMap, outside?: number): Plane;
function digestPlane(tiles: TileMap, outside: number | undefined, read: ReadTile, versions: TileMap): Plane | Promise<Plane>;
/** `versions` is the plane's content as captured; the cache stays keyed by the live map, which it re-validates. */
function digestPlane(tiles: TileMap, outside?: number, read?: ReadTile, versions: TileMap = tiles): Plane | Promise<Plane> {
  const leaves = leafCache(outside);
  const previous = planeCache.get(tiles);
  if (previous && previous.outside === outside && sameLeaves(versions, previous.byKey, leaves)) {
    return previous.plane;
  }

  const finish = (fallbacks?: Map<TileReference, Leaf>) => {
    const entries: Plane['entries'] = [];
    const byKey = new Map<string, Leaf>();
    for (const [key, tile] of versions) {
      const fallback = tile instanceof Uint8Array ? undefined : fallbacks?.get(tile);
      const leaf = fallback ?? digestTile(tile, outside, leaves);
      byKey.set(key, leaf);
      if (!leaf.implicit) {
        entries.push([key, leaf.hash]);
      }
    }

    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const plane = { hash: hashRecord([outside ?? null, entries]), entries };
    if (!fallbacks?.size) {
      planeCache.set(tiles, { byKey, outside, plane });
    }

    return plane;
  };

  if (read) {
    const cold = new Set<TileReference>();
    for (const tile of versions.values()) {
      if (!(tile instanceof Uint8Array) && !leaves.has(tile)) {
        cold.add(tile);
      }
    }

    if (cold.size) {
      return readLeaves(cold, outside, leaves, read).then(finish);
    }
  }

  return finish();
}

/** Tile maps mutate on commit and undo. Retaining only digests lets storage evict the corresponding pixel buffers. */
function sameLeaves(tiles: TileMap, byKey: ReadonlyMap<string, Leaf>, leaves: LeafCache) {
  if (tiles.size !== byKey.size) {
    return false;
  }

  for (const [key, tile] of tiles) {
    const leaf = leaves.get(tile);
    if (!leaf || byKey.get(key) !== leaf) {
      return false;
    }
  }

  return true;
}

const planeCache = new WeakMap<TileMap, { byKey: Map<string, Leaf>; outside?: number; plane: Plane }>();

/** Leaves are cached on the reference only: a reader may hand back a reused scratch buffer. */
async function readLeaves(cold: Set<TileReference>, outside: number | undefined, leaves: LeafCache, read: ReadTile) {
  const fallbacks = new Map<TileReference, Leaf>();
  for (const ref of cold) {
    if (leaves.has(ref)) {
      continue;
    }

    const bytes = await read(ref);
    const leaf = digestBytes(bytes, outside);
    // Storage substitutes the eight-byte empty packet on loss. Only an actual empty RGBA version has that size.
    if (bytes.byteLength !== ref.byteLength && isEmptyPackedTile(bytes)) {
      fallbacks.set(ref, leaf);
    } else {
      leaves.set(ref, leaf);
    }
  }

  return fallbacks;
}

type Leaf = { hash: string; implicit: boolean };
type LeafCache = WeakMap<TileData, Leaf>;

function digestTile(tile: TileData, outside: number | undefined, leaves: LeafCache): Leaf {
  const cached = leaves.get(tile);
  if (cached) {
    return cached;
  }

  if (!(tile instanceof Uint8Array)) {
    throw new Error('A tile hash needs a storage reader for an unloaded version.');
  }

  const leaf = digestBytes(tile, outside);
  leaves.set(tile, leaf);
  return leaf;
}

/** Hashes tile bytes without caching them, for buffers whose identity says nothing about their content. */
function digestBytes(tile: Uint8Array, outside: number | undefined): Leaf {
  if (outside === undefined) {
    const rgba = unpackTile(tile);
    return { hash: hashBytes(rgba, true), implicit: !tileHasAlpha(rgba) };
  }

  const coverage = tile.byteLength === MASK_TILE_PIXELS ? tile : maskCoverage(tile, outside);
  return { hash: hashBytes(coverage), implicit: coverage.every((value) => value === outside) };
}

function leafCache(outside: number | undefined): LeafCache {
  let leaves = caches.get(outside);
  if (!leaves) {
    leaves = new WeakMap();
    caches.set(outside, leaves);
  }

  return leaves;
}

const caches = new Map<number | undefined, LeafCache>();

function hashRecord(record: readonly unknown[]) {
  return hashBytes(encoder.encode(JSON.stringify(record)));
}

const encoder = new TextEncoder();

/** FNV-1a-64 using two 32-bit words and exact intermediate arithmetic. */
function hashBytes(bytes: Uint8Array, rgba = false) {
  let high = 0xcbf29ce4;
  let low = 0x84222325;
  for (let index = 0; index < bytes.length; index++) {
    const byte = rgba && bytes[index | 3] === 0 ? 0 : bytes[index]!;
    const word = (low ^ byte) >>> 0;
    const product = word * 435;
    high = (Math.imul(high, 435) + (word << 8) + Math.floor(product / 0x1_0000_0000)) >>> 0;
    low = product >>> 0;
  }

  return high.toString(16).padStart(8, '0') + low.toString(16).padStart(8, '0');
}
