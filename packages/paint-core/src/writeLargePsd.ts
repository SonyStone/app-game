import { maxPsdSide, writePsd, type PsdDocument, type PsdNewDocumentContext } from '@app-game/psd';

/**
 * Encode a flat RGB8 export in two passes so compressed layer channels and merged pixels never compete
 * for the writer's WASM32 address space. Only the codec's own fresh output may be split this way.
 * Consumes the private layer and composite buffers allocated by writePsdFile. Never pass borrowed pixels.
 * Both passes keep the original layer order, identities, clocks and color profile. `decorate`, when given, finishes
 * the file of each.
 */
export async function writeLargePsd(
  document: PsdDocument,
  composite: Uint8Array,
  context?: PsdNewDocumentContext,
  decorate: (file: Uint8Array) => Promise<Uint8Array> | Uint8Array = (file) => file
): Promise<Blob> {
  // Canvas dimensions, thumbnail, resources and merged channels depend on the actual composite.
  const layers = document.layers.map(layer => ({
    ...layer, left: 0, top: 0, width: 0, height: 0, pixels: new Uint8Array()
  }));
  const image = sections(await decorate(await writePsd({ ...document, layers }, composite, context)));
  releasePixels(composite);

  // The writer preserves off-canvas layers. A single row selects the same PSD/PSB length fields and
  // merged transparency flag without encoding another full canvas. Its thumbnail is discarded.
  const width = Math.max(document.width, document.height) > maxPsdSide ? maxPsdSide + 1 : 1;
  const blank = new Uint8Array(width * 4).fill(image.channels === 3 ? 255 : 0);
  const source = sections(await decorate(await writePsd({ ...document, width, height: 1 }, blank, context)));

  for (const layer of document.layers) {
    releasePixels(layer.pixels);
  }

  if (source.version !== image.version || source.channels !== image.channels) {
    throw new Error('Incompatible PSD export sections.');
  }

  const blob = new Blob([image.header, source.layers, image.pixels], { type: 'image/vnd.adobe.photoshop' });
  releasePixels(image.header);
  releasePixels(source.layers);
  return blob;
}

/** The layer/mask section follows two 32-bit length-prefixed blocks after the fixed 26-byte header. */
function sections(file: Uint8Array) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const version = view.getUint16(4);
  const channels = view.getUint16(12);
  if (view.getUint32(0) !== 0x38425053 || (version !== 1 && version !== 2) || (channels !== 3 && channels !== 4)) {
    throw new Error('Unexpected PSD export header.');
  }

  let offset = 26;
  offset += 4 + view.getUint32(offset);
  offset += 4 + view.getUint32(offset);
  const end = version === 2 ? offset + 8 + Number(view.getBigUint64(offset)) : offset + 4 + view.getUint32(offset);
  if (end >= file.length) {
    throw new Error('Missing PSD merged image.');
  }

  const bytes = file as Uint8Array<ArrayBuffer>;
  return {
    version, channels,
    header: bytes.subarray(0, offset),
    layers: bytes.subarray(offset, end),
    pixels: bytes.subarray(end)
  };
}

/** Release large private backing stores before a caller can copy or reopen the Blob, even if GC has not run. */
function releasePixels({ buffer }: Uint8Array): void {
  if ('transfer' in buffer && typeof buffer.transfer === 'function') {
    buffer.transfer(0);
  }
}
