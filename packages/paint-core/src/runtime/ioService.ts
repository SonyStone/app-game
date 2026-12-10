import type { PsdNewDocumentContext } from '@app-game/psd';
import { attempt, unwrapResult } from '../asyncResult';
import type { PaintRenderer } from '../composition/contracts';
import type { Layer } from '../document';
import type { DocumentRect } from '../layersInView';
import { readPaintFile, writePaintFile } from '../paintFile';
import { isPsdFile, psdExportLayers, readPsdFile, writePsdFile } from '../psdFile';
import { decodeDocument, type restoreDocument, type snapshotDocument } from '../storage';
import type { Command, RuntimeContext } from './context';
import type { createEditService } from './editService';
import type { createStorageService } from './storageService';
import type { EditTransaction } from './transactions';
import type { createViewportService } from './viewportService';

type IoDependencies = {
  viewport: Pick<ReturnType<typeof createViewportService>, 'primaryAttached' | 'size' | 'renderer' | 'canvas' | 'draw'>;
  storage: Pick<ReturnType<typeof createStorageService>, 'requireStore' | 'beginImport' | 'endImport' | 'stage'>;
  edit: Pick<ReturnType<typeof createEditService>, 'withoutPreview'>;
  snapshot: () => ReturnType<typeof snapshotDocument>;
  replaceDrawing: (next: ReturnType<typeof restoreDocument>, op: EditTransaction) => Promise<void>;
};

/** Opens and exports portable drawings and exports renderer views. */
export function createIoService(
  { document, post, transactions, allocateId }: RuntimeContext,
  { viewport, storage, edit, snapshot, replaceDrawing }: IoDependencies
) {
  return { download, png, psd, open, importDrawing };

  async function download(command: Command<'download'>) {
    await transactions.interrupt('download');
    post({
      type: 'download',
      blob: await writePaintFile(snapshot(), storage.requireStore().read),
      name: 'drawing.paint',
      requestId: command.requestId
    });
  }

  async function png(command: Command<'png'>) {
    if (!viewport.primaryAttached) {
      throw new Error('Attach a primary canvas before exporting the view.');
    }
    await transactions.interrupt('png');
    // An edit preview is not part of the drawing.
    await edit.withoutPreview(async () => {
      if (command.region) {
        post({
          type: 'download',
          blob: await regionPng(viewport.renderer!, document.layers, command.region),
          name: command.name ?? 'drawing-region.png',
          requestId: command.requestId
        });
        return;
      }

      await viewport.draw(true);
      post({
        type: 'download',
        blob: await presentedPng(viewport.renderer!, viewport.canvas),
        name: 'drawing-view.png',
        requestId: command.requestId
      });
    });
  }

  async function psd(command: Command<'psd'>) {
    await transactions.interrupt('psd');
    const name = command.name ?? 'drawing.psd';
    const { default: profileUrl } = await import('../assets/sRGB.icc?url');
    const profileResponse = await fetch(profileUrl);
    if (!profileResponse.ok) {
      throw new Error('Cannot load the document sRGB profile.');
    }

    const profile = new Uint8Array(await profileResponse.arrayBuffer());
    const identity = document.psdIdentity();
    // A folder rasterized for the file is one layer there; it keeps the identity of its topmost layer.
    const layers = await psdExportLayers(
      document.layers,
      (id) => document.node(id)?.name ?? 'Group',
      storage.requireStore().read,
      document.linearBlending()
    );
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
      layerIds: layers.map((layer) => identity.layers[layer.sources.at(-1)!]!.id),
      layerTimes: layers.map((layer) => Math.max(...layer.sources.map((id) => identity.layers[id]!.time))),
      globalAngle: 90,
      globalAltitude: 30,
      proofSetupName: 'Working CMYK'
    };
    post({
      type: 'download',
      blob: await writePsdFile(layers, storage.requireStore().read, command.region, document.linearBlending(), context),
      name,
      requestId: command.requestId
    });
  }

  async function open(command: Command<'import'>, recordedMutation: boolean) {
    const result = await attempt(() => transactions.run('import', (op) => importDrawing(command, op), command.requestId));
    if (command.requestId !== undefined) {
      post({
        type: 'imported',
        requestId: command.requestId,
        result: result.ok ? result : { ok: false, error: result.error.message }
      });
    }
    if (command.requestId === undefined || recordedMutation) {
      unwrapResult(result);
    }
  }

  /** Opens a portable drawing using the normal import pipeline. */
  async function importDrawing(command: Command<'import'>, op: EditTransaction) {
    storage.beginImport();
    try {
      const next =
        'file' in command
          ? (await isPsdFile(command.file))
            ? await readPsdFile(command.file, viewport.size, storage.stage, allocateId)
            : await readPaintFile(command.file, storage.stage)
          : decodeDocument(command.text);
      await storage.requireStore().flush();
      // The opened drawing is not the one kept in a folder, if any.
      storage.requireStore().folder?.detach();
      await replaceDrawing(next, op);
    } finally {
      storage.endImport();
    }
  }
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
