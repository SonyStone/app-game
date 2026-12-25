import type { PreviewConfiguration } from './protocol';

/** Reuse the current raster until layout changes by more than 50%. CSS handles intermediate sizes. */
export function thumbnailSize(width: number, previous = 0) {
  if (previous && width >= previous / 1.5 && width <= previous * 1.5) {
    return previous;
  }
  return Math.max(128, Math.min(2048, 2 ** Math.round(Math.log2(width))));
}

/** Content keys include the renderer version and resource bytes, never intermediate stroke packets. */
export async function thumbnailKey(configuration: PreviewConfiguration) {
  const buffers: Uint8Array[] = [];
  const json = JSON.stringify(configuration, (key, value) => {
    if (key === 'name' || key === 'priority' || key === 'thumbnail') {
      return undefined;
    }
    if (value instanceof Uint8Array) {
      buffers.push(value);
      return { buffer: buffers.length - 1 };
    }
    return value;
  });
  const digests = await Promise.all(buffers.map(hashBytes));
  return hashBytes(new TextEncoder().encode(JSON.stringify(['paint-engine-v2', json, digests])));
}

/** Cached PNGs own no GPU resources. Storage failure only disables persistence, never drawing. */
export async function readThumbnail(key: string): Promise<Blob | undefined> {
  const hit = memory.get(key);
  if (hit) {
    memory.delete(key);
    memory.set(key, hit);
    return hit;
  }
  try {
    const cache = await openCache();
    const response = await cache?.match(cacheUrl(key));
    if (!response) {
      return;
    }
    const blob = await response.blob();
    remember(key, blob);
    return blob;
  } catch (error) {
    warn(error);
  }
}

/**
 * Encode a copy before the presentation canvas consumes the transferred bitmap. It is kept on the device, or with
 * `persist` false only in memory.
 */
export function storeThumbnail(key: string, bitmap: ImageBitmap, persist = true) {
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  void canvas
    .convertToBlob({ type: 'image/png' })
    .then(async (blob) => {
      remember(key, blob);
      const cache = persist ? await openCache() : undefined;
      if (!cache) {
        return;
      }
      await cache.put(cacheUrl(key), new Response(blob));
      if (writes++ % trimEvery === 0) {
        await trim(cache);
      }
    })
    .catch(warn);
}

/** Thumbnails are disposable, unlike the user's brush library: past the limit the oldest go. */
async function trim(cache: Cache) {
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - storedLimit)).map((request) => cache.delete(request)));
}

/**
 * How many thumbnails the device keeps, about 8 KB each. It must exceed a large library's brushes at the few sizes they
 * are shown at: the oldest go first, so a library past the limit is drawn anew on every pass over it.
 */
const storedLimit = 4096;
/** Listing the stored thumbnails takes longer than storing one, so the limit is checked once in this many writes. */
const trimEvery = 64;
let writes = 0;

function remember(key: string, blob: Blob) {
  memory.delete(key);
  memory.set(key, blob);
  let bytes = [...memory.values()].reduce((sum, value) => sum + value.size, 0);
  for (const [oldKey, old] of memory) {
    if (bytes <= 16 * 1024 * 1024) {
      break;
    }
    memory.delete(oldKey);
    bytes -= old.size;
  }
}

function hashBytes(bytes?: Uint8Array): Promise<string> {
  if (!bytes) {
    return Promise.resolve('none');
  }
  let result = hashes.get(bytes);
  if (!result) {
    result = crypto.subtle
      .digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
      .then((buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join(''));
    hashes.set(bytes, result);
  }
  return result;
}
function openCache() {
  return typeof caches === 'undefined' ? undefined : caches.open('paint-engine-thumbnails-v1');
}
function cacheUrl(key: string) {
  return new URL(`/__abr_thumbnail__/${key}`, location.origin).href;
}
function warn(error: unknown) {
  if (!warned) {
    console.warn('Brush thumbnail cache unavailable:', error);
  }
  warned = true;
}
const memory = new Map<string, Blob>();
const hashes = new WeakMap<Uint8Array, Promise<string>>();
let warned = false;
