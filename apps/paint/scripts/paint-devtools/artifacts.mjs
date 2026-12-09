import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { maxArtifactBytes } from './limits.mjs';

const defaultDir = fileURLToPath(new URL('../../test-results/devtools/', import.meta.url));
// Reuse the PNG codec installed for the workspace's ABR reference tests.
const requirePng = createRequire(import.meta.resolve('@app-game/abr-parser'));

/** Writes a stable .paint snapshot and returns file metadata through MCP. */
export async function exportPaintFile(args, invoke) {
  const exported = await invoke('exportPaintFileWithHash', [], 120_000);
  const bytes = decodeBytes(exported?.data);
  if (typeof exported?.documentHash !== 'string') {
    throw new Error('Paint did not return the exported document hash.');
  }

  const path = args.path ? resolve(args.path) : join(await mkdtemp(join(tmpdir(), 'paint-export-')), 'drawing.paint');
  await mkdir(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.paint-export-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }

  return { path, size: bytes.length, documentHash: exported.documentHash };
}

/** Reads a local .paint file, then imports it and waits for settlement on the chosen tab. */
export async function loadPaintFile(args, invoke) {
  const path = resolve(args.path);
  const bytes = await readBoundedFile(path);
  await invoke('loadPaintFile', [bytes.toString('base64')], 120_000);
  return { path, size: bytes.length };
}

/** Writes a PNG and hashes its encoded bytes with SHA-256. */
export async function captureScreenshot(args, invoke) {
  const png = await capturePng(args, invoke);
  const outputDir = resolve(args.outputDir ?? defaultDir);
  await mkdir(outputDir, { recursive: true });
  const path = join(outputDir, `paint-${randomUUID()}.png`);
  await writeFile(path, png.bytes, { flag: 'wx' });
  return { path, width: png.width, height: png.height, hash: createHash('sha256').update(png.bytes).digest('hex') };
}

/** Saves reference, actual, and diff PNGs together under a unique output directory. */
export async function comparePngs(args, invoke) {
  const expected = await readBoundedFile(args.expectedPath);
  const expectedImage = readPng(expected);
  const actual = args.actualPath ? await readBoundedFile(args.actualPath) : (await capturePng(args, invoke)).bytes;
  const { image, ...metrics } = diffImages(expectedImage, readPng(actual), args.threshold);
  const outputDir = resolve(args.outputDir ?? defaultDir);
  await mkdir(outputDir, { recursive: true });
  const dir = await mkdtemp(join(outputDir, 'paint-diff-'));
  const expectedPath = join(dir, 'expected.png');
  const actualPath = join(dir, 'actual.png');
  const diffPath = join(dir, 'diff.png');
  await Promise.all([
    writeFile(expectedPath, expected),
    writeFile(actualPath, actual),
    writeFile(diffPath, pngCodec().write(image))
  ]);
  return { expectedPath, actualPath, diffPath, ...metrics };
}

/** Compares 8-bit RGBA images. Missing pixels are transparent and count as mismatches along changed image edges. */
export function diffImages(expected, actual, threshold = 0) {
  const width = Math.max(expected.width, actual.width);
  const height = Math.max(expected.height, actual.height);
  checkDimensions(width, height);
  const data = Buffer.alloc(width * height * 4);
  let mismatchedPixels = 0;
  let maxChannelDelta = 0;
  let sum = 0;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const hasExpected = x < expected.width && y < expected.height;
      const hasActual = x < actual.width && y < actual.height;
      const expectedOffset = (y * expected.width + x) * 4;
      const actualOffset = (y * actual.width + x) * 4;
      let pixelDelta = 0;
      for (let channel = 0; channel < 4; channel++) {
        const before = hasExpected ? expected.data[expectedOffset + channel] : 0;
        const after = hasActual ? actual.data[actualOffset + channel] : 0;
        const delta = Math.abs(after - before);
        sum += delta;
        pixelDelta = Math.max(pixelDelta, delta);
      }

      maxChannelDelta = Math.max(maxChannelDelta, pixelDelta);
      if (pixelDelta > threshold || hasExpected !== hasActual) {
        mismatchedPixels++;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        const index = (y * width + x) * 4;
        data[index] = 255;
        data[index + 3] = 255;
      }
    }
  }

  return {
    image: { width, height, data },
    mismatchedPixels,
    mismatchRatio: mismatchedPixels / (width * height),
    maxChannelDelta,
    meanDelta: sum / data.length,
    bbox: mismatchedPixels ? { x: left, y: top, width: right - left + 1, height: bottom - top + 1 } : null
  };
}

async function capturePng({ target = 'presented', layerId }, invoke) {
  const pixels = target === 'layer'
    ? await invoke('readLayerPixels', [layerId])
    : await invoke(target === 'composed' ? 'readComposedPixels' : 'readPresentedPixels');
  const data = decodeBytes(pixels?.data);
  const { width, height, channels } = pixels;
  if (target === 'layer' && width === 0 && height === 0 && data.length === 0) {
    return writePng(1, 1, Buffer.alloc(4));
  }

  checkDimensions(width, height);
  if (channels !== 4 || data.length !== width * height * channels) {
    throw new Error('Paint returned an invalid RGBA readback.');
  }

  if (target !== 'presented') {
    // PNG stores unassociated alpha. Paint stores these two readbacks premultiplied.
    for (let offset = 0; offset < data.length; offset += 4) {
      const alpha = data[offset + 3];
      if (alpha > 0 && alpha < 255) {
        for (let channel = 0; channel < 3; channel++) {
          data[offset + channel] = Math.min(255, Math.round(data[offset + channel] * 255 / alpha));
        }
      }
    }
  }

  return writePng(width, height, data);
}

function writePng(width, height, data) {
  return { width, height, bytes: pngCodec().write({ width, height, data }) };
}

function readPng(bytes) {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(pngSignature) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Expected a PNG with an IHDR chunk.');
  }

  checkDimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  return pngCodec().read(bytes);
}

function checkDimensions(width, height) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
    width * height * 4 > maxArtifactBytes) {
    throw new Error(`Invalid or oversized PNG dimensions ${width}×${height}.`);
  }
}

function decodeBytes(data) {
  if (typeof data !== 'string' || data.length > Math.floor(maxArtifactBytes / 3) * 4) {
    throw new Error('Paint did not return an artifact within the bridge byte limit.');
  }

  return Buffer.from(data, 'base64');
}

async function readBoundedFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxArtifactBytes) {
      throw new Error(`Expected a regular file no larger than ${maxArtifactBytes} bytes at ${path}.`);
    }

    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) {
        break;
      }

      offset += bytesRead;
    }

    if (offset !== stat.size) {
      throw new Error(`File size changed while reading ${path}.`);
    }

    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

function pngCodec() {
  return requirePng('pngjs').PNG.sync;
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
