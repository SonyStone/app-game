import { createOperationCommand, documentOperations } from '@app-game/paint-core/operations/document';
import { equalDocuments } from './equalDocuments';
import { defaultBrush } from '@app-game/paint-core/brush';
import { defaultCamera } from '@app-game/paint-core/camera';
import { verifyBrushResourceTransport } from './resourceVerification';
import { sampledFixture } from '../gpu/sampledFixture';
import { openHarnessEngine } from './openHarnessEngine';
import type { EngineCommand } from '../../src/features/engine/openPaintTransport';
import { readPaintFile } from '@app-game/paint-core/testing/paintFile';
import type { PaintCommand, PaintConnectionEvent } from '@app-game/paint-core/protocol';
import { unpackTile } from '@app-game/paint-core/tilePixels';
import { createPaintEvents } from './paintEvents';

/** Exercises the production worker protocol and IndexedDB using a unique disposable database. */
export async function verifyWorker(report: (message: string) => void) {
  const storageName = `paint-studio-qa-${crypto.randomUUID()}`;
  let worker!: ReturnType<typeof openHarnessEngine>;
  let latest: Extract<PaintConnectionEvent, { type: 'state' }> | undefined;
  let latestTelemetry: Extract<PaintConnectionEvent, { type: 'telemetry' }> | undefined;
  const events = createPaintEvents();
  const wait = (predicate: (event: PaintConnectionEvent) => boolean) => events.waitFor(predicate);
  const send = (command: EngineCommand) => worker.send(command);
  const init = async () => {
    latest = undefined;
    latestTelemetry = undefined;
    worker = openHarnessEngine('worker', { size: { width: 400, height: 300 }, dpr: 1, storageName, telemetry: true }, (event) => {
      if (event.type === 'state') {
        latest = event;
      }
      if (event.type === 'telemetry') {
        latestTelemetry = event;
      }
      events.receive(event);
    });
    await events.wait('ready');
    await verifyBrushResourceTransport(async (command) => {
      const reply = wait((e) => e.type === 'brush-resources' && e.requestId === command.requestId);
      send(command);
      const event = await reply;
      if (event.type !== 'brush-resources') throw new Error('Missing resource reply.');
      return event;
    }, report);
  };
  const download = async () => {
    const result = wait((e) => e.type === 'download');
    send({ type: 'download' });
    const event = await result;
    if (event.type !== 'download') throw new Error('Missing file');
    return event.blob;
  };
  const assert = (value: boolean, message: string) => {
    if (!value) throw new Error(message);
  };
  try {
    await init();
    const sampled = await sampledFixture();
    const uploaded = wait((e) => e.type === 'brush-resources' && e.requestId === 'sampled-tip');
    send({
      type: 'brush-resources',
      requestId: 'sampled-tip',
      action: 'put',
      resource: sampled.resource
    });
    const upload = await uploaded;
    if (upload.type !== 'brush-resources' || !upload.result.ok) throw new Error('Sampled tip upload failed.');
    const committed = wait((e) => e.type === 'state' && e.document.canUndo);
    const drawing = wait((e) => e.type === 'state' && !e.saved);
    send({
      type: 'begin',
      brush: sampled.brush,
      samples: [{ x: -30, y: 0, pressure: 1, time: 0 }]
    });
    send({ type: 'samples', samples: [{ x: 30, y: 0, pressure: 0.5, time: 20 }] });
    const active = await drawing;
    assert(active.type === 'state' && active.saveState === 'unsaved', 'An active stroke is mislabeled as saving');
    send({ type: 'end' });
    await committed;
    const original = await download();
    const decoded = await readPaintFile(original);
    assert(decoded.layers[0]!.tiles.size > 0, 'Worker did not commit stroke pixels');
    report('PASS: production worker commits sampled batched pressure input and exports a valid .paint document');
    const undone = wait((e) => e.type === 'state' && e.document.tileCount === 0);
    send(createOperationCommand({ id: documentOperations.undo.id }));
    await undone;
    const redone = wait((e) => e.type === 'state' && e.document.tileCount > 0);
    send(createOperationCommand({ id: documentOperations.redo.id }));
    await redone;
    assert(await equalDocuments(await download(), original), 'Worker undo/redo changed exported pixels');
    report('PASS: worker undo/redo restores every exported tile');
    const points = [
      { x: -100, y: -100 },
      { x: 100, y: -100 },
      { x: 100, y: 100 },
      { x: -100, y: 100 }
    ];
    const selection = async (
      action: Extract<PaintCommand, { type: 'selection' }>['action'],
      offset?: { x: number; y: number }
    ) => {
      const done = wait((e) => e.type === 'selection');
      send(createOperationCommand({
        id: documentOperations.selectionPixels.id,
        params: { action, offset, layerId: latest!.document.activeId, layerRevision: latest!.document.layerRevision }
      }));
      await done;
    };
    /** Selects the square through the selection tools' edit; pixel commands act on the engine's selection. */
    const select = async () => {
      const done = wait((e) => e.type === 'selection');
      send({ type: 'edit', edit: 'select', command: { op: 'shape', points, mode: 'replace' } });
      await done;
    };
    await select();
    await selection('copy');
    await selection('move', { x: 256, y: -256 });
    const moved = await readPaintFile(await download());
    for (const [key, data] of decoded.layers[0]!.tiles) {
      const [x, y] = key.split(',').map(Number);
      const shifted = moved.layers[0]!.tiles.get(`${x! + 1},${y! - 1}`);
      const shiftedPixels = shifted ? unpackTile(shifted) : undefined;
      assert(
        !!shiftedPixels && unpackTile(data).every((v, i) => v === shiftedPixels[i]),
        'Selection move changed pixels'
      );
    }
    send(createOperationCommand({ id: documentOperations.undo.id }));
    // Downloads run after prior edits in the worker queue.
    assert(await equalDocuments(await download(), original), 'Selection move undo did not restore the source');
    // The selection moved with the pixels; undo restores pixels, not the selection.
    await select();
    await selection('cut');
    assert(latest!.document.tileCount === 0, 'Cut left selected pixels behind');
    await selection('paste');
    assert(await equalDocuments(await download(), original), 'Clipboard paste did not restore exact pixels');
    await selection('new-layer');
    const separated = await readPaintFile(await download());
    assert(
      separated.layers.length === 2 && separated.layers[0]!.tiles.size === 0 && separated.layers[1]!.tiles.size > 0,
      'Move to new layer did not transfer the selected pixels'
    );
    send(createOperationCommand({ id: documentOperations.undo.id }));
    assert(await equalDocuments(await download(), original), 'New layer transfer was not one undoable edit');
    send(createOperationCommand({ id: documentOperations.redo.id }));
    await download();
    assert(latest!.document.layers.length === 2, 'New layer transfer redo did not restore the layer');
    report(
      'PASS: lasso copy, cut, paste, tile-crossing move, and transfer to a new layer preserve exact pixels and undo atomically'
    );
    const camera = { ...defaultCamera(), x: -128, y: 200, zoom: 0.05, angle: 0.3 };
    send({ type: 'view', camera, size: { width: 400, height: 300 }, dpr: 1 });
    const saved = wait((e) => e.type === 'state' && e.saved);
    send({ type: 'save' });
    await saved;
    const checkpoint = await download();
    const disposed = wait((e) => e.type === 'disposed');
    send({ type: 'dispose' });
    await disposed;
    worker?.close();
    await init();
    assert(
      latestTelemetry?.storage?.reads === 0 && (latestTelemetry?.storage?.overviewReads ?? 0) > 0,
      'Worker reopened far zoom by decoding high-resolution pixels'
    );
    assert(await equalFiles(await download(), checkpoint), 'Restart did not restore saved document and camera');
    report(
      'PASS: a fresh worker restores pixels/camera and renders far zoom from saved low-res with zero high-res reads'
    );
    const recovered = wait((e) => e.type === 'ready');
    send({ type: 'recover' });
    await recovered;
    assert(await equalFiles(await download(), checkpoint), 'Renderer recovery changed the document');
    report('PASS: worker recovery preserves committed document state');
    const restored = wait((e) => e.type === 'restored');
    send(createOperationCommand({ id: documentOperations.import.id, params: { file: original } }));
    await restored;
    assert(await equalDocuments(await download(), original), 'Imported document changed its pixels or camera');
    const pngResult = wait((e) => e.type === 'download');
    send({ type: 'png' });
    const png = await pngResult;
    assert(png.type === 'download' && png.blob.type === 'image/png' && png.blob.size > 100, 'PNG export failed');
    report('PASS: file import and visible-canvas PNG export work through the worker');
    const lock = await holdCheckpoint(storageName);
    let allStrokes: Blob;
    try {
      // Trigger the actual debounce timer, then draw while its transaction is blocked.
      const writing = wait((e) => e.type === 'state' && e.saveState === 'saving');
      send({ type: 'view', camera: defaultCamera(), size: { width: 400, height: 300 }, dpr: 1 });
      await writing;
      for (let i = 0; i < 8; i++) {
        const revision = latest!.document.revision;
        const committed = wait((e) => e.type === 'state' && e.document.revision > revision);
        const drawing = wait((e) => e.type === 'state' && e.saveState === 'unsaved');
        send({
          type: 'begin',
          brush: { ...defaultBrush(), size: 8, opacity: 1, flow: 1, pressureSize: false },
          samples: [{ x: -80, y: 30 + i * 12, pressure: 1, time: 0 }]
        });
        send({ type: 'samples', samples: [{ x: 80, y: 30 + i * 12, pressure: 1, time: 20 }] });
        await drawing;
        send({ type: 'end' });
        await committed;
      }
      allStrokes = await download();
      const painted = await readPaintFile(allStrokes);
      for (let i = 0; i < 8; i++) {
        const tile = painted.layers[0]!.tiles.get('0,0')!;
        if (unpackTile(tile)[((30 + i * 12) * 256 + 20) * 4 + 3]! < 200)
          throw new Error(`Stroke ${i} disappeared during blocked autosave`);
      }
    } finally {
      await lock.release();
    }
    const flushed = wait((e) => e.type === 'state' && e.saved);
    send({ type: 'save' });
    await flushed;
    assert(await equalFiles(await download(), allStrokes), 'Autosave completion changed live stroke pixels');
    const closed = wait((e) => e.type === 'disposed');
    send({ type: 'dispose' });
    await closed;
    worker?.close();
    await init();
    assert(await equalFiles(await download(), allStrokes), 'Overlapping autosave lost strokes on restart');
    report(
      'PASS: eight strokes survive blocked autosave and restart; active strokes report unsaved, checkpoint writes report saving'
    );
    const done = wait((e) => e.type === 'disposed');
    send({ type: 'dispose' });
    await done;
    report('ALL WORKER CHECKS PASSED');
  } finally {
    worker?.close();
    indexedDB.deleteDatabase(storageName);
  }
}

/** Holds a real IndexedDB write lock while the production worker continues accepting input. */
async function holdCheckpoint(name: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  let holding = true;
  const tx = db.transaction('documents', 'readwrite');
  const completed = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onabort = tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
  await new Promise<void>((resolve, reject) => {
    const poll = () => {
      const request = tx.objectStore('documents').get('qa-lock');
      request.onsuccess = () => {
        resolve();
        if (holding) poll();
      };
      request.onerror = () => reject(request.error);
    };
    poll();
  });
  return {
    release: () => {
      holding = false;
      return completed;
    }
  };
}

async function equalFiles(a: Blob, b: Blob) {
  const left = new Uint8Array(await a.arrayBuffer());
  const right = new Uint8Array(await b.arrayBuffer());
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}
