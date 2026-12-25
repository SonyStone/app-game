import type { PsdNewDocumentContext } from '@app-game/psd';
import { attempt, unwrapResult } from '../asyncResult';
import type { PaintRenderer } from '../composition/contracts';
import type { Layer } from '../document';
import type { DocumentRect } from '../layersInView';
import { readPaintFile, writePaintFile } from '../paintFile';
import { isPsdFile, psdRecords, readPsdFile, writePsdFile, type PsdOpened } from '../psdFile';
import { emptySelection } from '../selectionMask';
import { decodeDocument, type restoreDocument } from '../storage';
import type { Command } from './context';
import type { EditTransaction } from './transactions';
import { publishCommit, replaceDocument, reportedFeatures, snapshot } from './drawingState';
import { reset, withoutPreview } from './editService';
import { finishOwnEffects, type CoverageRuntime } from './effectService';
import { dirtyDocumentLayers } from './receiptDocument';
import { changeSelection } from './selectionService';
import { beginImport, endImport, liveTiles, stage } from './storageService';
import { requireStore, type RuntimeState } from './runtimeState';

type DownloadRuntime = Pick<RuntimeState, 'document' | 'post' | 'save' | 'transactions' | 'view'>;

/** Exports the committed drawing in Paint's portable format after settling the current interaction. */
export async function download(runtime: DownloadRuntime, command: Command<'download'>) {
  const { post, transactions } = runtime;
  await transactions.interrupt('download');
  post({
    type: 'download',
    blob: await writePaintFile(snapshot(runtime), requireStore(runtime).read),
    name: 'drawing.paint',
    requestId: command.requestId
  });
}

type ExportRuntime = CoverageRuntime &
  Pick<RuntimeState, 'document' | 'drawInline' | 'edit' | 'emit' | 'frame' | 'post' | 'transactions' | 'view'>;

/** Exports a document rectangle or an exact primary frame with transient previews hidden. */
export async function png(runtime: ExportRuntime, command: Command<'png'>) {
  const { document, post, transactions } = runtime;
  if (!runtime.view.primaryAttached) {
    throw new Error('Attach a primary canvas before exporting the view.');
  }
  await transactions.interrupt('png');
  await finishOwnEffects(runtime);
  // An edit preview is not part of the drawing.
  await withoutPreview(runtime, async () => {
    if (command.region) {
      post({
        type: 'download',
        blob: await regionPng(runtime.frame.renderer!, document.layers, command.region),
        name: command.name ?? 'drawing-region.png',
        requestId: command.requestId
      });
      return;
    }

    await runtime.drawInline('exact-export');
    post({
      type: 'download',
      blob: await presentedPng(runtime.frame.renderer!, runtime.view.canvas!),
      name: 'drawing-view.png',
      requestId: command.requestId
    });
  });
}

/** Exports the committed document and its PSD identity after settling the current interaction. */
export async function psd(
  runtime: CoverageRuntime &
    Pick<RuntimeState, 'document' | 'frame' | 'post' | 'save' | 'transactions'>,
  command: Command<'psd'>
) {
  const { document, post, transactions } = runtime;
  await transactions.interrupt('psd');
  await finishOwnEffects(runtime);
  const name = command.name ?? 'drawing.psd';
  const { default: profileUrl } = await import('../assets/sRGB.icc?url');
  const profileResponse = await fetch(profileUrl);
  if (!profileResponse.ok) {
    throw new Error('Cannot load the document sRGB profile.');
  }

  const profile = new Uint8Array(await profileResponse.arrayBuffer());
  const identity = document.psdIdentity();
  const records = psdRecords(document.nodes);
  const layerTimes = records.map(({ node }) => identity.layers[node.id]?.time ?? Date.parse(identity.creation.when) / 1000);
  // Folders have no identity of their own: their two records take IDs after the layers'.
  let folderId = identity.nextLayerId;
  const saveTime = new Date().toISOString().replace(/\.\d{3}Z$/, '+00:00');
  const context: PsdNewDocumentContext = {
    creation: identity.creation,
    save: {
      basename: name.split(/[\\/]/).at(-1)!.replace(/\.(psd|psb)$/i, ''),
      saveTime,
      exifTime: saveTime.slice(0, 19).replaceAll('-', ':').replace('T', ' '),
      instanceId: `xmp.iid:${crypto.randomUUID()}`,
      documentId: `adobe:docid:photoshop:${crypto.randomUUID()}`,
      softwareAgent: 'Paint',
      linearBlending: document.linearBlending()
    },
    // New Paint documents use 72 ppi, a 32-pixel grid and English PSD labels. These are export defaults;
    // Paint has no document resolution, guide color, proof selection or lighting controls to preserve.
    resources: {
      writerName: 'Paint',
      readerName: 'Paint',
      mergedComposite: true,
      displayUnit: 1,
      missingResolution: [72 * 65536, 1],
      missingGrid: [32 * 32, 32 * 32],
      legacyGuideColor: [255, 0, 255, 255],
      transparencyName: 'Transparency',
      taggedSrgb: true
    },
    document: {
      // The export merger is CPU-only and single-threaded. These are the PSD compatibility identifiers
      // for that policy, not a claim that Paint runs Adobe's compositor. Paint has no OCIO display/view.
      compositor: { engine: 'compCore', gpu: 'off', threads: 'off', gpuSupport: 'supported' },
      iccDisplay: '',
      iccView: '',
      newCredentialsEnabled: false
    },
    profile,
    layerIds: records.map(({ node }) => identity.layers[node.id]?.id ?? folderId++),
    layerTimes,
    globalAngle: 90,
    globalAltitude: 30,
    proofSetupName: 'Working CMYK'
  };
  const { renderer } = runtime.frame;
  const composer = renderer && regionComposer(renderer, document.layers);
  try {
    post({
      type: 'download',
      blob: await writePsdFile(document.nodes, requireStore(runtime).read, command.region, document.linearBlending(), context, {
        source: document.psdSource,
        compose: composer?.compose
      }),
      name,
      requestId: command.requestId
    });
  } finally {
    composer?.release();
  }
}

/** Composites rectangles of the drawing on the GPU at 100%, premultiplied, in a target of its own until released. */
function regionComposer(renderer: PaintRenderer, layers: Layer[]) {
  let target: OffscreenCanvas | undefined;
  return {
    async compose({ left, top, width, height }: DocumentRect) {
      target ??= new OffscreenCanvas(1, 1);
      const camera = { x: left + width / 2, y: top + height / 2, zoom: 1, angle: 0, mirrored: false };
      await renderer.render(layers, camera, { width, height }, 1, true, target);
      const { data } = await renderer.readComposed(target);
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    },
    release() {
      if (target) {
        renderer.releaseTarget(target);
      }
    }
  };
}

type ReplaceRuntime = Pick<
  RuntimeState,
  | 'document' | 'edit' | 'emit' | 'frame' | 'modules' | 'post' | 'selection' | 'transactions'
  | 'view'
>;

type ImportRuntime = ReplaceRuntime & Pick<RuntimeState, 'allocateId' | 'clock' | 'enqueue' | 'save'>;

/** Stages an imported drawing and replies with its settlement when the command carries a request ID. */
export async function open(runtime: ImportRuntime, command: Command<'import'>, throwFailure = false) {
  const { post, transactions } = runtime;
  const result = await attempt(() => transactions.run('import', (op) => importDrawing(runtime, command, op), command.requestId));
  if (command.requestId !== undefined) {
    post({
      type: 'imported',
      requestId: command.requestId,
      result: result.ok ? result : { ok: false, error: result.error.message }
    });
  }
  if (command.requestId === undefined || throwFailure) {
    unwrapResult(result);
  }
}

/** Opens a portable drawing using the normal import pipeline. */
export async function importDrawing(runtime: ImportRuntime, command: Command<'import'>, op: EditTransaction) {
  const { allocateId } = runtime;
  beginImport(runtime);
  try {
    const next =
      'file' in command
        ? (await isPsdFile(command.file))
          ? await readPsdFile(command.file, runtime.view.size, (pixels) => stage(runtime, pixels), allocateId)
          : await readPaintFile(command.file, (pixels) => stage(runtime, pixels))
        : decodeDocument(command.text);
    await requireStore(runtime).flush();
    // The opened drawing is not the one kept in a folder, if any.
    requireStore(runtime).folder?.detach();
    await replaceDrawing(runtime, next, op);
  } finally {
    endImport(runtime);
  }
}

/** Opens, links or unlinks a folder within the command's document and storage fences. */
export async function folder(runtime: ImportRuntime & Pick<RuntimeState, 'middleware'>, command: Command<'folder'>, requestId?: string) {
  const { transactions } = runtime;
  if (command.action === 'open') {
    await transactions.run('import', async (op) => {
      const folder = requireFolder(runtime);
      beginImport(runtime);
      try {
        await replaceDrawing(runtime, await folder.open(command.directory), op);
      } finally {
        endImport(runtime);
      }
    }, requestId);
    runtime.emit({ frameDirty: true });
    return false; // The replacement transaction reports whether it committed.
  }

  const folder = requireFolder(runtime);
  let updated: boolean;
  if (command.action === 'save') {
    await folder.save(command.directory);
    publishCommit(runtime);
    updated = true;
  } else if (command.action === 'unlink') {
    updated = await folder.unlink(() => liveTiles(runtime));
  } else {
    updated = await folder.access();
  }

  runtime.emit({ frameDirty: true });
  return updated;
}

function requireFolder(runtime: Pick<RuntimeState, 'save'>) {
  const folder = requireStore(runtime).folder;
  if (!folder) {
    throw new Error('This storage cannot keep drawings in folders.');
  }
  return folder;
}

/** Installs a fully staged drawing and publishes its commit before preparing renderer-derived data. */
async function replaceDrawing(
  runtime: ReplaceRuntime,
  next: ReturnType<typeof restoreDocument> & { psdOpened?: PsdOpened },
  op: EditTransaction
) {
  const { document, emit, frame, post, transactions, view } = runtime;
  await transactions.interrupt('replace-drawing');
  changeSelection(runtime, emptySelection);
  const before = document.nodes;
  replaceDocument(runtime, next);
  op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
  emit({ blendingChanged: true, camera: next.camera });
  reset(runtime);
  publishCommit(runtime);
  frame.renderer?.reset();
  await frame.renderer?.prepareOverview(document.layers);
  post({ type: 'restored', camera: view.camera, features: reportedFeatures(runtime), psdOpened: next.psdOpened });
}

/** Renders a document rectangle at 100% into its own target and encodes it as a PNG. */
async function regionPng(renderer: PaintRenderer, layers: Layer[], region: DocumentRect): Promise<Blob> {
  const target = new OffscreenCanvas(1, 1);
  const camera = { x: region.left + region.width / 2, y: region.top + region.height / 2, zoom: 1, angle: 0, mirrored: false };
  try {
    await renderer.render(layers, camera, { width: region.width, height: region.height }, 1, true, target);
    return await presentedPng(renderer, target);
  } finally {
    renderer.releaseTarget(target);
  }
}

/** Encodes the presented view from a GPU readback, since the WebGPU canvas cannot be read after presenting. */
async function presentedPng(renderer: PaintRenderer, target: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  const { width, height, data } = await renderer.readPresented(target);
  const image = new OffscreenCanvas(width, height);
  const context = image.getContext('2d');
  if (!context) {
    throw new Error('Could not export the canvas.');
  }
  context.putImageData(new ImageData(data, width, height), 0, 0);
  return image.convertToBlob({ type: 'image/png' });
}
