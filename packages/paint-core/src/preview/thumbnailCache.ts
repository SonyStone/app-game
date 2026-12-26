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
  return hashBytes(new TextEncoder().encode(JSON.stringify(['paint-engine-v3', json, digests])));
}

/**
 * The key of a sample whose settings name their images by content, as Paint's presets do, so that it is known at once,
 * before any image is read: a hash of `signature`, the configuration as JSON.
 */
export function sampleKey(signature: string) {
  return `paint-v4-${hash(signature, 0)}${hash(signature, 0x9e3779b9)}`;
}

/** 53 bits of `text` (cyrb53) from `seed`; two seeds make a key no library's samples share by chance. */
function hash(text: string, seed: number) {
  let high = 0xdeadbeef ^ seed;
  let low = 0x41c6ce57 ^ seed;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    high = Math.imul(high ^ code, 2654435761);
    low = Math.imul(low ^ code, 1597334677);
  }

  high = Math.imul(high ^ (high >>> 16), 2246822507) ^ Math.imul(low ^ (low >>> 13), 3266489909);
  low = Math.imul(low ^ (low >>> 16), 2246822507) ^ Math.imul(high ^ (high >>> 13), 3266489909);
  return (4294967296 * (2097151 & low) + (high >>> 0)).toString(16).padStart(14, '0');
}

/**
 * Drawn samples kept ready to show in the frame that asks, the oldest dropped past `readyBytes`. The images are the
 * cache's own: draw them, never transfer or close them.
 */
export const readySamples = {
  get(key: string) {
    const bitmap = ready.get(key);
    if (bitmap) {
      ready.delete(key);
      ready.set(key, bitmap);
    }

    return bitmap;
  },
  put(key: string, bitmap: ImageBitmap) {
    ready.get(key)?.close();
    ready.delete(key);
    ready.set(key, bitmap);
    let bytes = [...ready.values()].reduce((sum, { width, height }) => sum + width * height * 4, 0);
    for (const [oldest, old] of ready) {
      if (bytes <= readyBytes || oldest === key) {
        break;
      }

      ready.delete(oldest);
      bytes -= old.width * old.height * 4;
      old.close();
    }
  }
};

const ready = new Map<string, ImageBitmap>();
/** About three hundred samples of a brush library on a tablet. */
const readyBytes = 32 * 1024 * 1024;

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
  if (typeof caches === 'undefined') {
    return undefined;
  }

  if (!retired) {
    retired = true;
    void caches.delete?.('paint-engine-thumbnails-v1').catch(warn);
  }

  return caches.open('paint-engine-thumbnails-v2');
}
/** Whether the store of samples drawn before 2026-12-26, with a light line along two edges, was asked to go. */
let retired = false;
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
