import { paintDebugEnabled } from './paintDebugEnabled';
import type { PsdNewDocumentContext } from '@app-game/psd';
import { makeTimer } from '@solid-primitives/timer';
import { createRoot, onCleanup } from 'solid-js';
import { attempt, createTaskQueue, unwrapResult, type Result } from './asyncResult';
import { defaultCamera, screenToWorld } from './camera';
import { averageOpaque, defaultColorSample, sampleLayer, type PickedColor } from './colorSample';
import { layersInRect, layersInView, type DocumentRect } from './layersInView';
import { siblingBelow } from './layerTree';
import type { CanvasTargetValue } from './composition/CanvasTarget';
import type { BrushEngine, BrushSession, DocumentObserver, PaintModules, PaintRenderer, PaintStorage } from './composition/contracts';
import type { PreviewTile } from './composition/documentEdit';
import { createReplacementProcessor } from './strokeProcessors';
import { nodeShows, type Layer, type TileChange } from './document';
import type { FloatingPixels } from './gpu/floatingPixels';
import { createResourceSession } from './composition/resourceSession';
import { restoreFeatureData } from './composition/documentFeature';
import { readPaintFile, writePaintFile } from './paintFile';
import { isPsdFile, psdExportLayers, readPsdFile, writePsdFile } from './psdFile';
import srgbProfileUrl from './assets/sRGB.icc?url';
import type { PaintEvent, PaintRuntimeCommand } from './protocol';
import type { DebugProbe, DebugProbePhase, DebugProbeReply } from './debugProtocol';
import { checkPixelRect, debugDocumentHash, debugLayerPixels, debugLayerTileHashes, pixelReadout } from './debugDocument';
import { coverageReader } from './layerMask';
import { maskStrokeBrush, maskStrokeRefusal } from './maskStroke';
import { maskPlane } from './gpu/maskPlane';
import { appliedMaskTiles, mergeDownTiles } from './layerMerge';
import { captureSelection, editSelection, type SelectionPixels } from './selection';
import { applyLiveState, listLiveTiles, readLiveTiles } from './liveDrawing';
import { lockStorage, lockedStorage, type StorageLock } from './storageLock';
import {
  emptySelection,
  isSelected,
  summarizeSelection,
  translateSelection,
  type SelectionMask,
  type SelectionPreview
} from './selectionMask';
import { decodeDocument, snapshotDocument, type EngineHandoff, type restoreDocument } from './storage';
import { unpackTile, type TileData } from './tilePixels';
import { withPrediction } from './strokePrediction';
import type { Brush, Sample } from './brush';
import { errorMessage, type GpuError } from '@app-game/solid-gpu/errors';

/** Owns document, persistence and GPU resources in either execution mode. Commands stay ordered.
 * The caller supplies event delivery and closes its transport after a graceful dispose.
 */
export function createPaintRuntime(post: (event: PaintEvent) => void, close: () => void, modules: PaintModules) {
  return createRoot((dispose) => {
    const document = modules.document();
    const resources = modules.resources();
    let renderer: PaintRenderer | undefined;
    let canvas: OffscreenCanvas | HTMLCanvasElement;
    const targets = new Map<string, CanvasTargetValue>();
    // Camera/size updates cannot revive a canvas that failed in this runtime. A replacement canvas may attach.
    const failedTargets = new WeakSet<CanvasTargetValue['canvas']>();
    let primaryAttached = true;
    let storageName = 'paint-studio';
    let tileStore: PaintStorage;
    /** Tile data by version of the latest live listing, which `live-read` reads from. */
    let liveVersions = new Map<string, TileData>();
    /** The drawing's storage belongs to this engine while it holds the lock; see `lockStorage`. */
    let storageLock: StorageLock | undefined;
    let importing = false;
    let clipboard: SelectionPixels | undefined;
    let editingSelection = false;
    /** The selection that strokes and edits stay inside, and the selection gesture shown before it applies. */
    let selection: SelectionMask = emptySelection;
    let selectionPreview: SelectionPreview | undefined;
    let selectionAnimate = true;
    let selectionTimer: ReturnType<typeof setTimeout> | undefined;
    let saveVersion = 0;
    let savedVersion = 0;
    let pendingSaves = 0;
    const pendingWrites = paintDebugEnabled
      ? new Set<Promise<void>>()
      : undefined;
    let debugBridge = false;
    let injectSettledCheckpointFailure: (() => void) | undefined;
    let reportGpuFault: (() => void) | undefined;
    let camera = defaultCamera();
    /** Data of the document's features by feature ID, including features this runtime does not have. */
    let featureData = restoreFeatureData(modules.features);
    /** Data of the runtime's own features, as reported to the UI. */
    const reportedFeatures = () =>
      Object.fromEntries(modules.features.map((feature) => [feature.id, featureData[feature.id]]));
    let debug = false;
    let liveTail = true;
    let adaptiveQuality = true;
    /** Whether the renderer composites in linear light; it starts in encoded sRGB and follows the document. */
    let rendererLinear = false;
    /** Has the renderer composite as the document blends, and redraw when that changed. */
    const syncBlending = () => {
      if (renderer && rendererLinear !== document.linearBlending()) {
        rendererLinear = document.linearBlending();
        renderer.setLinearBlending(rendererLinear);
        scheduleDraw();
      }
    };
    /** How pixels show up close; a replacement renderer keeps it. */
    let pixelView = { smooth: true, grid: false };
    /** Whether the red overlay of the mask being painted shows; see the `mask-overlay` command. */
    let maskOverlay = false;
    /** What strokes and fills on a mask paint; see the `mask-paint` command. */
    let maskPaint: 'reveal' | 'hide' = 'reveal';
    let size = { width: 1, height: 1 },
      dpr = 1;
    let strokeSession: BrushSession | undefined;
    /** How the current stroke began, so `replace-stroke` can paint it again from its start. */
    let strokeStart:
      | {
          engine: BrushEngine;
          context: Omit<Parameters<BrushEngine>[0], 'resources' | 'processor'>;
        }
      | undefined;
    /** The current stroke was replaced: its samples are complete, so it has no idle clock. */
    let strokeReplaced = false;
    /** A replacement is painting; showing it half done would flash, so it presents only when complete. */
    let replacing = false;
    let pendingReplace: Extract<PaintRuntimeCommand, { type: 'replace-stroke' }> | undefined;
    let saved = true,
      lost = false,
      renderMs = 0;
    let redraw = false;
    let renderTimer: ReturnType<typeof setTimeout> | undefined;
    let collectTimer: ReturnType<typeof setTimeout> | undefined;
    let folderTimer: ReturnType<typeof setInterval> | undefined;
    /** Read by storage when collection runs, after any saves queued ahead of it. */
    const stagedLayerTiles = new Set<TileData>();
    const liveTiles = () => [...document.snapshots(), ...stagedLayerTiles, ...(clipboard?.tiles.values() ?? [])];
    let saveTimer: ReturnType<typeof setTimeout> | undefined;
    let viewTimer: ReturnType<typeof setTimeout> | undefined;
    const queue = createTaskQueue();
    let active = true;
    let previousFrame: Promise<Result<void>> | undefined;
    let diagnostics = false;
    let oldestInputTime: number | undefined;
    let processedInputTime: number | undefined;
    let receivedInputTime: number | undefined;
    let pendingSamples: Extract<PaintRuntimeCommand, { type: 'samples' }> | undefined;
    /** Where the browser predicts the pen of the current stroke goes next; see `withPrediction`. */
    let prediction: readonly Sample[] = [];
    let clearIdle: (() => void) | undefined;
    let idleGeneration = 0;
    const stopIdle = () => {
      idleGeneration++;
      clearIdle?.();
      clearIdle = undefined;
    };
    let documentState = document.state();
    let debugAt = 0;
    /** The latest `layersInView` result and the document revision, camera and size it describes. */
    let inView = { signature: '', ids: [] as string[] };
    /** Regions named by `watch-regions` and their layers, for the document revision `revision`. */
    let watched: { regions: Record<string, DocumentRect>; revision: number; layers: Record<string, string[]> } = {
      regions: {},
      revision: -1,
      layers: {}
    };
    const status = () => {
      if (documentState.revision !== document.revision) documentState = document.state();
      const viewSignature = `${document.revision}|${camera.x},${camera.y},${camera.zoom},${camera.angle}|${size.width},${size.height}`;
      if (inView.signature !== viewSignature)
        inView = { signature: viewSignature, ids: layersInView(document.layers, camera, size) };
      if (watched.revision !== document.revision)
        watched = {
          ...watched,
          revision: document.revision,
          layers: Object.fromEntries(
            Object.entries(watched.regions).map(([name, rect]) => [name, layersInRect(document.layers, rect)])
          )
        };
      const sendDebug = debug && performance.now() >= debugAt;
      if (sendDebug) debugAt = performance.now() + 100;
      const stats = renderer?.stats();
      post({
        type: 'state',
        ...(sendDebug
          ? { debugTiles: renderer?.debugTiles(document.layers) ?? [], debugPages: renderer?.debugPages(canvas) ?? [] }
          : {}),
        virtual: stats?.virtual,
        readback: stats?.readback,
        rasterDraws: { preview: stats?.previewTileDraws ?? 0, committed: stats?.sourceTileDraws ?? 0 },
        document: documentState,
        camera,
        maskOverlay,
        maskPaint,
        layersInView: inView.ids,
        layersInRegions: watched.layers,
        features: reportedFeatures(),
        saved,
        saveState: strokeSession ? 'unsaved' : pendingSaves > 0 ? 'saving' : saved ? 'saved' : 'unsaved',
        ...(paintDebugEnabled && debugBridge
          ? { debugPendingSaves: pendingSaves }
          : {}),
        renderMs,
        gpuBytes: stats?.gpuBytes ?? 0,
        storage: tileStore && { ...tileStore.stats(), folder: tileStore.folder?.status() },
        residentTiles: stats?.residentTiles ?? 0
      });
    };
    const failure = (
      error: unknown,
      recoverable = false,
      code = rendererErrorCode(error),
      background = false
    ) =>
      post({
        type: 'error',
        message: errorMessage(error),
        recoverable,
        ...(code ? { code } : {}),
        ...(background ? { background } : {})
      });
    const observers = new Map<string, ReturnType<DocumentObserver['open']>>();
    for (const observer of modules.observers ?? []) {
      observers.set(observer.id, observer.open({
        document,
        storage: () => tileStore,
        idle: () =>
          active && !!tileStore && !strokeSession && !importing && !editingSelection && performance.now() >= warmUntil,
        post,
        onError: (error) => failure(error, false, undefined, true)
      }));
    }

    /** Replaces the selection, outlines it and tells the editor. */
    const changeSelection = (next: SelectionMask) => {
      selection = next;
      renderer?.setSelection(selection, selectionAnimate);
      post({ type: 'selection', selection: summarizeSelection(selection), hasClipboard: !!clipboard });
      scheduleDraw();
    };
    /** Replaces the drawing with an opened one, its tiles already in storage, and starts showing it. */
    const replaceDrawing = async (next: ReturnType<typeof restoreDocument>) => {
      cancel();
      // A selection belongs to the drawing it was made in.
      changeSelection(emptySelection);
      document.replace(next.nodes, next.activeId, next.linearBlending, next.psdIdentity, next.maskTarget);
      syncBlending();
      camera = next.camera;
      featureData = restoreFeatureData(modules.features, next.features);
      editStates.clear();
      lastEdit = undefined;
      floating = undefined;
      renderer?.setFloating(undefined);
      tilePreview = undefined;
      changed();
      renderer?.reset();
      await renderer?.prepareOverview(document.layers);
      post({ type: 'restored', camera, features: reportedFeatures() });
    };
    /** Continues the undo history a previous engine handed over with the drawing; see `EngineHandoff`. */
    const continueHistory = (handoff: EngineHandoff | undefined) => {
      if (!handoff) {
        return;
      }

      try {
        document.restoreHistory(handoff.history);
      } catch {
        // It belongs to another drawing; this one opens with an empty history.
      }
    };
    const reportResult = (result: Awaited<ReturnType<typeof attempt>>) => {
      if (!result.ok) failure(result.error);
    };
    const enqueue = (action: () => Promise<void>) => {
      void queue.run(() => (active ? action() : undefined)).then(reportResult);
    };
    /**
     * Bakes a raster layer into the raster layer right below it in the same folder with its blend mode and opacity,
     * clipped to the lower layer when that is its clipping base. Both must show, folders included; they are next to
     * each other on the canvas, so the result composites as they did. Returns the lower layer's changed tiles for
     * `renderer.restore`, which reloads them by key.
     */
    const mergeDown = async (upperId: string) => {
      const below = siblingBelow(document.nodes, upperId);
      const upper = document.layers.find((layer) => layer.id === upperId),
        lower = document.layers.find((layer) => layer.id === below?.id);
      if (!upper || !lower) throw new Error('There is no layer below to merge into.');
      if (!upper.visible || !lower.visible) throw new Error('Show both layers before merging them.');
      // Layers clipped to the same base merge unclipped; the merged layer stays clipped to that base.
      const merged = await mergeDownTiles(upper, lower, {
        clipped: !!upper.clipping && !lower.clipping,
        linear: document.linearBlending(),
        read: loadTile,
        stage: stageLayerTile
      });
      const masks = [upper.mask, lower.mask].flatMap((mask) => (mask ? [mask] : []));
      document.mergeDown(upperId, merged);
      return [
        ...[...merged.keys()].map((key) => ({ layerId: lower.id, key, before: undefined, after: undefined })),
        ...masks.flatMap((mask) =>
          [...mask.tiles.keys()].map((key) => ({ layerId: mask.id, key, before: undefined, after: undefined }))
        )
      ];
    };
    /** A tile version's bytes, read from storage when it is there. */
    const loadTile = async (data: TileData) => (data instanceof Uint8Array ? data : await tileStore.read(data));
    /**
     * Multiplies the mask of raster layer `id` into its pixels and removes the mask, as one undo step. Returns the
     * changed tiles, of the pixels and of the mask, for `renderer.restore`.
     */
    const applyMask = async (id: string) => {
      const layer = document.node(id);
      if (!layer || layer.kind === 'group' || !layer.mask) {
        throw new Error('Only a raster layer with a mask can apply it.');
      }

      const mask = layer.mask;
      const masked = await appliedMaskTiles({ tiles: layer.tiles, mask }, loadTile, stageLayerTile);
      document.applyMask(id, masked);
      return [
        ...[...masked.keys()].map((key) => ({ layerId: id, key, before: undefined, after: undefined })),
        ...[...mask.tiles.keys()].map((key) => ({ layerId: mask.id, key, before: undefined, after: undefined }))
      ];
    };
    /**
     * What a stroke beginning now paints, pinned for the whole stroke: the active raster layer's pixels with `brush` as
     * it is, or the active mask's plane (`maskPlane`) with `brush` painting the `mask-paint` goal, Reveal or Hide (see
     * `maskStrokeBrush`). Undefined when the target does not show or nothing can be painted; throws, changing nothing,
     * for a tool that cannot paint a mask (`maskStrokeRefusal`).
     */
    const strokeTarget = (brush: Brush, modifiers: Extract<PaintRuntimeCommand, { type: 'begin' }>['modifiers']) => {
      const target = document.activeTarget;
      if (target.type === 'pixels') {
        const layer = document.activeLayer;
        return layer?.visible ? { layer: layer as Layer, brush } : undefined;
      }

      const mask = document.activeMask;
      if (target.type !== 'mask' || !mask || !nodeShows(document.nodes, document.activeId)) return undefined;
      const refusal = maskStrokeRefusal(brush, modifiers, modules.selectEngine(brush));
      if (refusal) throw new Error(refusal);
      return { layer: maskPlane(mask) as Layer, brush: maskStrokeBrush(brush, mask, maskPaint === 'reveal' ? 255 : 0) };
    };
    /** The active raster layer, for a command that edits its pixels; throws while a folder is active. */
    const paintTarget = () => {
      const layer = document.activeLayer;
      if (!layer) throw new Error('Select a layer to edit its pixels: a folder has none of its own.');
      if (document.activeTarget.type === 'mask') throw new Error(maskRefusal);
      return layer;
    };
    /** Data that each document edit keeps between its commands; see `DocumentEditContext.state`. */
    const editStates = new Map<string, unknown>();
    /** The edit whose command committed the latest undo step, which its next command may amend. */
    let lastEdit: { edit: string; historyId: number } | undefined;
    /** Pixels an edit in progress shows moved; a replacement renderer shows them again. */
    let floating: FloatingPixels | undefined;
    /**
     * Tiles an edit in progress shows in place of the layers' own, by `previewId`, and the document revision they were
     * made for; see `DocumentEditContext.preview`. A replacement renderer shows them again.
     */
    let tilePreview: { tiles: Map<string, PreviewTile>; revision: number } | undefined;
    /** Exports draw the document's own tiles while this is set; see `withoutPreview`. */
    let previewHidden = false;
    /** The latest `shownLayers` result and what it was made from. */
    let shown: { layers: Layer[]; revision: number; preview: typeof tilePreview; result: Layer[] } | undefined;
    /**
     * The layers as the views show them: the document's, with the tiles of the edit preview in place of their own, as
     * new maps over the same immutable tiles. Overview pages derived from previewed tiles may stay in the renderer's
     * page cache, which is content-addressed and pruned like any other derived page.
     */
    const shownLayers = (): Layer[] => {
      if (!tilePreview || previewHidden) return document.layers;
      if (
        shown?.layers === document.layers &&
        shown.revision === document.revision &&
        shown.preview === tilePreview
      ) {
        return shown.result;
      }

      const byLayer = new Map<string, PreviewTile[]>();
      for (const tile of tilePreview.tiles.values()) {
        const tiles = byLayer.get(tile.layerId);
        if (tiles) tiles.push(tile);
        else byLayer.set(tile.layerId, [tile]);
      }

      const result = document.layers.map((layer) => {
        const tiles = byLayer.get(layer.id);
        if (!tiles) return layer;
        const replaced = new Map(layer.tiles);
        for (const tile of tiles) {
          if (tile.pixels) replaced.set(tile.key, tile.pixels);
          else replaced.delete(tile.key);
        }

        return { ...layer, tiles: replaced };
      });
      shown = { layers: document.layers, revision: document.revision, preview: tilePreview, result };
      return result;
    };
    /** Stops showing the edit preview and reloads the document's own tiles in its place. */
    const dropPreview = () => {
      if (!tilePreview) return;
      const tiles = [...tilePreview.tiles.values()].map(previewChange);
      tilePreview = undefined;
      renderer?.restore(tiles, document.layers);
      scheduleDraw();
    };
    /** Runs an export with the document's own tiles in place of the edit preview, which shows again afterwards. */
    const withoutPreview = async (action: () => Promise<void>) => {
      const tiles = tilePreview && [...tilePreview.tiles.values()].map(previewChange);
      if (!tiles?.length) return action();
      previewHidden = true;
      renderer?.restore(tiles, document.layers);
      try {
        await action();
      } finally {
        previewHidden = false;
        renderer?.restore(tiles, document.layers);
        scheduleDraw();
      }
    };
    /** Runs a module edit, committing or amending its undo step; returns the edit's reply. */
    const runEdit = async (command: Extract<PaintRuntimeCommand, { type: 'edit' }>) => {
      const edit = modules.edits.find((candidate) => candidate.id === command.edit);
      if (!edit) throw new Error(`Document edit "${command.edit}" is not installed.`);
      await end();
      if (lost || !renderer) throw new Error('Restore the renderer before editing the drawing.');
      /** The edit asked to stop showing its floating pixels once its changes are committed. */
      let clearFloating = false;
      /** The edit showed a preview, or asked to stop showing it once its changes are committed. */
      let showedPreview = false,
        clearPreview = false;
      const hideFloating = (hold: boolean) => {
        if (!clearFloating || !floating) return;
        floating = undefined;
        renderer?.setFloating(undefined);
        if (hold) renderer?.holdPresented();
        scheduleDraw();
      };
      let reverted: readonly TileChange[] = [];
      let editState = editStates.get(edit.id);
      let result: Awaited<ReturnType<typeof edit.run>>;
      try {
        result = await edit.run(
          {
            layers: document.layers,
            active: document.activeLayer,
            mask: document.activeMask,
            maskGoal: maskPaint === 'reveal' ? 255 : 0,
            readTile: async (pixels) =>
              unpackTile(pixels instanceof Uint8Array ? pixels : await tileStore.read(pixels)),
            readCoverage: coverageReader(loadTile),
            linearBlending: document.linearBlending(),
            selection,
            state: { get: () => editState, set: (value) => { editState = value; } },
            floating: {
              show(pixels) {
                floating = { ...pixels };
                renderer?.setFloating(floating);
                scheduleDraw();
              },
              move(matrix, interpolation, warp) {
                if (!floating) return;
                floating = { ...floating, matrix, interpolation, warp };
                renderer?.moveFloating(matrix, interpolation, warp);
                scheduleDraw();
              },
              async clear() {
                // The frame kept on screen until the result has loaded shows the latest move.
                if (floating && redraw) await draw();
                clearFloating = true;
              }
            },
            history: document.undoSteps(),
            revision: document.revision,
            preview: {
              show(tiles) {
                const previous = tilePreview?.tiles ?? new Map<string, PreviewTile>();
                const next = new Map(tiles.map((tile) => [previewId(tile), { ...tile }]));
                tilePreview = { tiles: next, revision: document.revision };
                showedPreview = true;
                clearPreview = false;
                // Only tiles whose shown pixels changed reload.
                const changed = [
                  ...[...next].filter(([id, tile]) => previous.get(id)?.pixels !== tile.pixels || !previous.has(id)),
                  ...[...previous].filter(([id]) => !next.has(id))
                ].map(([, tile]) => previewChange(tile));
                renderer?.restore(changed, document.layers);
                scheduleDraw();
              },
              clear() {
                clearPreview = true;
              }
            }
          },
          command.command
        );

        if (result.amend) {
          if (lastEdit?.edit !== edit.id) {
            throw new Error('The drawing changed while this edit was in progress.');
          }

          reverted = document.amendLatest(lastEdit.historyId, result.changes, result.layer);
        } else if (result.changes.length || result.layer) {
          document.commit(result.changes, result.layer);
        }
        editStates.set(edit.id, editState);
      } catch (error) {
        // A failed result leaves the document unchanged; floating pixels must not stay on screen for it.
        hideFloating(false);
        if (clearPreview) dropPreview();
        throw error;
      }

      /** The tiles of a preview the edit stopped showing, which reload with the committed changes. */
      const previewed = clearPreview && tilePreview ? [...tilePreview.tiles.values()].map(previewChange) : [];
      if (clearPreview) tilePreview = undefined;

      if (result.changes.length) {
        lastEdit = { edit: edit.id, historyId: document.latestHistoryId! };
      } else if (result.amend) {
        lastEdit = undefined;
      }

      const restored = [...reverted, ...result.changes];
      if (restored.length || result.layer) {
        changed();
      }

      if (restored.length || result.layer || previewed.length) {
        renderer.restore([...restored, ...previewed], document.layers);
      }

      if (restored.length || result.layer) {
        await renderer.prepareOverview(document.layers);
      } else if (previewed.length) {
        scheduleDraw();
      }

      // After `restore`, which drops held frames: the presented frame stays until the result has loaded.
      hideFloating(restored.length > 0);
      if (previewed.length && restored.length) renderer.holdPresented();

      // A preview shown by a command that also committed describes the document after its changes.
      if (showedPreview && tilePreview) tilePreview.revision = document.revision;

      if (result.selection) {
        changeSelection(result.selection);
      }

      return result.reply;
    };
    const background = (action: () => Promise<unknown>) => {
      return attempt(action).then((result) => {
        if (!result.ok) failure(result.error, false, undefined, true);
      });
    };
    /** Tracks storage work that can outlive a command or a probe deadline. */
    const trackWrite = (pending: Promise<void>) => {
      if (paintDebugEnabled && debugBridge && pendingWrites) {
        pendingWrites.add(pending);
        const done = () => pendingWrites.delete(pending);
        void pending.then(done, done);
      }

      return pending;
    };
    let presentedAt = performance.now();
    const draw = async (exact = false) => {
      if (!renderer || lost) return;
      // An edit preview describes the document it was made for; anything else that changed the document ends it.
      if (tilePreview && tilePreview.revision !== document.revision) dropPreview();
      // The overlay follows the mask being painted, which edits replace with new objects.
      renderer.setMaskOverlay(maskOverlay ? document.activeMask : undefined);
      const layers = shownLayers();
      const start = performance.now();
      if (primaryAttached) {
        await renderer.render(layers, camera, size, dpr, exact, canvas);
      }

      // Present and report the editing view before optional targets can wait or fail.
      renderMs = performance.now() - start;
      status();
      if (!exact) {
        for (const [id, target] of targets) {
          try {
            await renderer.render(layers, target.camera, target.size, target.dpr, false, target.canvas);
          } catch (error) {
            targets.delete(id);
            failedTargets.add(target.canvas);
            failure(error, false, undefined, true);
            try {
              renderer.releaseTarget(target.canvas);
            } catch {
              // The render failure is already reported; failed cleanup must not stop the editing view either.
            }
          }
        }
      }

      renderer.drawSurfaces?.(canvas);
      const waitStart = performance.now();
      const timing = { processedInputTime, receivedInputTime, oldestInputTime, renderMs };
      oldestInputTime = undefined;
      const frameRenderer = renderer;
      const completion = attempt(async () => {
        await frameRenderer.submitted();
        if (diagnostics && active && renderer === frameRenderer)
          post({ type: 'frame', ...timing, queueWaitMs: performance.now() - waitStart });
      });
      // While drawing, prepare the next frame while this one runs on GPU. Waiting
      // for the preceding fence caps this at two frames; idle/exact draws drain both.
      const ready = strokeSession && !exact ? previousFrame : completion;
      previousFrame = completion;
      if (ready) {
        const result = await ready;
        if (!result.ok) throw result.error;
      }
      presentedAt = performance.now();
      if (!exact) {
        clearTimeout(selectionTimer);
        if (renderer?.showsSelection() && selectionAnimate && !lost) selectionTimer = setTimeout(scheduleDraw, 33);
      }
    };
    const scheduleDraw = () => {
      redraw = true;
      scheduleFrame();
    };
    const scheduleFrame = () => {
      if (renderTimer !== undefined) return;
      renderTimer = setTimeout(() => {
        enqueue(async () => {
          try {
            if (redraw) {
              redraw = false;
              await draw();
            } else if (!lost) {
              renderer?.drawSurfaces?.(canvas);
            }
          } finally {
            renderTimer = undefined;
            if (redraw) scheduleDraw();
          }
        });
      }, 0);
    };
    /** Until when pen hover keeps the GPU busy, in `performance.now()` time; see `warmGpu`. */
    let warmUntil = 0;
    let warmTimer: ReturnType<typeof setTimeout> | undefined;
    let warming = false;
    /**
     * Redraws the whole view about once a display frame until `warmWindowMs` after the latest call, while no stroke
     * draws frames itself. Mobile GPUs such as the MovinkPad's Adreno lower their clock after about 200 ms idle and
     * need several loaded frames to raise it, which made the first frames of a stroke two to three times slower.
     */
    const warmGpu = () => {
      warmUntil = performance.now() + warmWindowMs;
      if (warming) return;
      warming = true;
      const tick = () => {
        warmTimer = undefined;
        if (!active || performance.now() >= warmUntil) {
          warming = false;
          return;
        }

        enqueue(async () => {
          try {
            if (!strokeSession && renderer && !lost) {
              renderer.invalidateView();
              await draw();
            }
          } finally {
            warmTimer = setTimeout(tick, warmIntervalMs);
          }
        });
      };
      tick();
    };
    /** Writes a checkpoint, with a `handoff` for the next engine when this one hands the drawing over. */
    const save = async (handoff?: () => Promise<EngineHandoff>) => {
      if (strokeSession || importing) return;
      const version = saveVersion;
      document.persist(tileStore.capture);
      pendingSaves++;
      status();
      try {
        await tileStore.save(
          snapshotDocument(
            document.nodes,
            document.activeId,
            camera,
            featureData,
            document.linearBlending(),
            document.psdIdentity(),
            document.activeTarget.type === 'mask'
          ),
          await handoff?.()
        );
        savedVersion = Math.max(savedVersion, version);
        saved = savedVersion === saveVersion && !strokeSession;
        scheduleCollect();
        reportFolder();
      } finally {
        pendingSaves--;
        status();
      }
    };
    /** While the drawing's folder is being written, reports its progress every second, and once more when done. */
    const reportFolder = () => {
      const folder = tileStore.folder;
      if (!folder?.status()?.writing || folderTimer) return;
      folderTimer = setInterval(status, 1000);
      void folder.idle().then(() => {
        clearInterval(folderTimer);
        folderTimer = undefined;
        status();
      });
    };
    /** Collects unreachable tile versions after edits settle; strokes, imports and selection edits postpone it. */
    const scheduleCollect = () => {
      clearTimeout(collectTimer);
      collectTimer = setTimeout(() => {
        if (!strokeSession && !importing && !editingSelection) {
          trackWrite(background(() => tileStore.collect(liveTiles)));
        }
      }, collectDelay);
    };
    const changed = () => {
      saved = false;
      saveVersion++;
      document.persist(tileStore.capture);
      status();
      scheduleSave();
      scheduleDraw();
      for (const observer of observers.values()) {
        observer.changed();
      }
    };
    /** Autosaves once input has paused for `saveDelay`; a later change restarts the delay. */
    const scheduleSave = () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        enqueue(async () => {
          if (!saved) {
            trackWrite(background(save));
          }
        });
      }, saveDelay);
    };
    /** Persists navigation in the small view record, without a full checkpoint or marking the drawing unsaved. */
    const viewChanged = () => {
      clearTimeout(viewTimer);
      const timer = setTimeout(() => {
        enqueue(async () => {
          if (viewTimer === timer && tileStore) {
            trackWrite(background(saveView));
          }
        });
      }, 300);
      viewTimer = timer;
    };
    /** Starts the write for the latest camera and invalidates the queued debounce callback. */
    const saveView = () => {
      clearTimeout(viewTimer);
      viewTimer = undefined;
      return tileStore.saveView(camera);
    };
    /** Drops a stroke whose engine failed; the session already cancelled itself and released its pins. */
    const abandonStroke = () => {
      strokeSession = undefined;
      renderer?.reset();
      changed();
    };
    const updatePreview = () => {
      try {
        strokeSession?.preview(liveTail);
      } catch (error) {
        abandonStroke();
        throw error;
      }
    };
    const addSamples = async (samples: Parameters<BrushSession['add']>[0]) => {
      stopIdle();
      try {
        // Backpressure can merge many pointer packets. Present progress between
        // bounded chunks instead of hiding the whole stroke until that backlog ends.
        presentedAt = performance.now();
        for (let offset = 0; offset < samples.length; offset += 16) {
          oldestInputTime ??= samples[offset]?.time;
          await strokeSession?.add(samples.slice(offset, offset + 16));
          processedInputTime = samples[Math.min(samples.length, offset + 16) - 1]?.time;
          if (!replacing && offset + 16 < samples.length && performance.now() - presentedAt >= progressFrameInterval) {
            strokeSession?.preview(liveTail);
            await draw();
            presentedAt = performance.now();
          }
        }
        strokeSession?.preview(liveTail);
        scheduleIdle();
      } catch (error) {
        abandonStroke();
        throw error;
      }
    };
    /** At most one idle operation is queued. Input/end invalidates even a timer already waiting in the GPU queue. */
    const scheduleIdle = (previousTime = performance.now()) => {
      const session = strokeSession;
      if (!session?.idle || strokeReplaced || !active || lost) return;
      const generation = idleGeneration;
      clearIdle = makeTimer(
        () => {
          clearIdle = undefined;
          enqueue(async () => {
            if (generation !== idleGeneration || strokeSession !== session || lost) return;
            const now = performance.now();
            try {
              if (!(await session.idle!(now - previousTime))) return;
              if (generation !== idleGeneration || strokeSession !== session || lost) return;
              session.preview(liveTail);
              await draw();
              scheduleIdle(now);
            } catch (error) {
              stopIdle();
              abandonStroke();
              throw error;
            }
          });
        },
        16,
        setTimeout
      );
    };
    /**
     * Discards the current stroke's pixels and paints `samples` with a new session of the same engine and context,
     * bypassing smoothing; see the `replace-stroke` command. The prediction shown ahead of the old stroke goes with it.
     * Nothing is presented in between, so the old stroke does not flash away.
     */
    const replaceStroke = async (start: NonNullable<typeof strokeStart>, samples: Parameters<BrushSession['add']>[0]) => {
      stopIdle();
      prediction = [];
      const previous = strokeSession;
      strokeSession = undefined;
      previous?.cancel();
      strokeReplaced = true;
      replacing = true;
      try {
        strokeSession = createResourceSession(resources, (resources) =>
          start.engine({ ...start.context, resources, processor: createReplacementProcessor() })
        );
        await addSamples(samples);
      } finally {
        replacing = false;
      }
    };
    const end = async () => {
      stopIdle();
      if (!strokeSession || !renderer) return;
      try {
        // Readback can fail before commit. Discard that preview and release the strokeSession too,
        // otherwise every later begin/save retries the same rejected stroke.
        const changes = await strokeSession.finish();
        document.commit(changes);
        document.persist(tileStore.capture);
        await renderer.prepareOverview(document.layers);
      } catch (error) {
        const cancellation = await attempt(() => strokeSession?.cancel());
        if (!cancellation.ok) failure(cancellation.error);
        renderer.reset();
        changed();
        throw error;
      } finally {
        strokeSession = undefined;
      }
      changed();
    };
    const cancel = () => {
      stopIdle();
      try {
        strokeSession?.cancel();
      } finally {
        strokeSession = undefined;
      }
      if (!saved) scheduleSave();
      scheduleDraw();
    };
    /** Captures pixels of a large edit, flushing about every 8 MiB so RAM does not grow with the edit's area. */
    const stage = async (pixels: Uint8Array, pending?: Set<TileData>) => {
      const ref = tileStore.capture(pixels);
      pending?.add(ref);
      if (tileStore.stats().dirtyBytes >= stagedFlushBytes) await tileStore.flush();
      return ref;
    };
    const stageLayerTile = (pixels: Uint8Array) => stage(pixels, stagedLayerTiles);
    const startRenderer = async () => {
      renderer?.destroy();
      // A failed restart must not leave the destroyed renderer reachable by draw, recover or cleanup.
      renderer = undefined;
      renderer = await modules.renderer(
        canvas,
        (message, error) => {
          if (lost) return;
          lost = true;
          stopIdle();
          // A paint command may be suspended inside the session. Cancelling here would release its
          // renderer stroke mid-await, so the abandoned session is cancelled after that command ends.
          enqueue(async () => {
            const abandoned = strokeSession;
            strokeSession = undefined;
            abandoned?.cancel();
          });
          const code = error?.code ?? 'lost';
          failure(
            new Error(`${rendererFailureMessage(code, message)} Your completed strokes are preserved. Restore the renderer to continue.`),
            true,
            code
          );
          reportGpuFault?.();
        },
        {
          readTile: tileStore.read,
          overviewStorage: tileStore.overviews,
          virtualTexture: true,
          ...(paintDebugEnabled && debugBridge ? { debugBridge } : {}),
          onRefine: scheduleDraw,
          onPaintProgress: async () => {
            // One pointer segment can contain hundreds of dependent sampling dabs.
            // Present only after a whole dab, without enqueueing behind the stroke itself.
            if (strokeSession && !replacing && active && !lost && performance.now() - presentedAt >= progressFrameInterval)
              await draw();
          },
          onSurfaceError: (error) => failure(error, false, undefined, true),
          onError: failure
        }
      );
      lost = false;
      previousFrame = undefined;
      renderer.setSelection(selection, selectionAnimate);
      renderer.previewSelection(selectionPreview);
      renderer.setFloating(floating);
      rendererLinear = false;
      syncBlending();
      // A new renderer starts smooth and without a grid.
      if (!pixelView.smooth || pixelView.grid) renderer.setPixelView(pixelView);
      await renderer.prepareOverview(document.layers);
      await tileStore.save(
        snapshotDocument(
          document.nodes,
          document.activeId,
          camera,
          featureData,
          document.linearBlending(),
          document.psdIdentity(),
          document.activeTarget.type === 'mask'
        )
      );
    };
    onCleanup(() => {
      active = false;
      storageLock?.release();
      stopIdle();
      clearTimeout(selectionTimer);
      clearTimeout(collectTimer);
      clearTimeout(renderTimer);
      clearTimeout(saveTimer);
      clearTimeout(viewTimer);
      clearTimeout(warmTimer);
      for (const observer of observers.values()) {
        observer.dispose();
      }
      try {
        strokeSession?.cancel();
      } finally {
        strokeSession = undefined;
        try {
          renderer?.destroy();
        } finally {
          resources.dispose();
        }
      }
    });
    const send = (command: PaintRuntimeCommand) => {
      if (!active) return;
      if (command.type === 'selection-view') {
        selectionAnimate = command.animate;
        selectionPreview = command.preview;
        renderer?.setSelection(selection, selectionAnimate);
        renderer?.previewSelection(selectionPreview);
        clearTimeout(selectionTimer);
        scheduleDraw();
        return;
      }
      if (command.type === 'warm') {
        warmGpu();
        return;
      }
      if (command.type === 'mask-overlay') {
        maskOverlay = command.enabled;
        status();
        scheduleDraw();
        return;
      }
      if (command.type === 'watch-regions') {
        watched = { regions: command.regions, revision: -1, layers: {} };
        status();
        return;
      }
      if (command.type === 'view' && renderer) {
        camera = command.camera;
        size = command.size;
        dpr = command.dpr;
        viewChanged();
        scheduleDraw();
        return;
      }
      // Merge only consecutive, not-yet-started input packets. Keep every point and pressure,
      // but render their latest state once after GPU backpressure clears. Commands such as
      // end/cancel/begin seal the batch so points never cross a stroke boundary.
      if (command.type === 'diagnostics') {
        diagnostics = command.enabled;
        return;
      }
      if ((command.type === 'begin' || command.type === 'samples') && command.samples.length)
        receivedInputTime = command.samples.at(-1)?.time;
      if (command.type === 'samples' && pendingSamples) {
        for (const sample of command.samples) pendingSamples.samples.push(sample);
        if (command.predicted) pendingSamples.predicted = command.predicted;
        return;
      }
      // Only the latest of consecutive waiting replacements matters.
      if (command.type === 'replace-stroke' && pendingReplace) {
        pendingReplace.samples = command.samples;
        return;
      }
      if (command.type === 'replace-stroke') command = { ...command };
      pendingReplace = command.type === 'replace-stroke' ? command : undefined;
      // Later packets append to this batch, so it must not share the caller's array.
      if (command.type === 'samples') command = { ...command, samples: [...command.samples] };
      pendingSamples = command.type === 'samples' ? command : undefined;
      enqueue(async () => {
        if (pendingSamples === command) pendingSamples = undefined;
        if (pendingReplace === command) pendingReplace = undefined;
        const commandType = command.type;
        switch (command.type) {
          case 'mask-paint':
            maskPaint = command.paint;
            status();
            break;
          case 'init': {
            diagnostics = command.diagnostics ?? false;
            if (paintDebugEnabled) {
              debugBridge = command.debugBridge === true;
            }

            canvas = command.canvas;
            storageName = command.storageName ?? 'paint-studio';
            size = command.size;
            dpr = command.dpr;
            storageLock = await lockStorage(storageName, {
              waitMs: command.storageWaitMs ?? storageLockWaitMs,
              takeOver: command.takeOver ?? false,
              onLost() {
                // Another engine has the drawing now; this one stops writing it.
                clearTimeout(saveTimer);
                clearTimeout(viewTimer);
                viewTimer = undefined;
                clearTimeout(collectTimer);
                post({ type: 'storage-lock', state: 'lost' });
              }
            });
            if (!storageLock) {
              post({ type: 'storage-lock', state: 'busy' });
              break;
            }

            const lock = storageLock;
            tileStore = lockedStorage(await modules.storage(storageName), lock.held);
            const previous = await tileStore.load();
            if (previous) {
              document.replace(
                previous.nodes,
                previous.activeId,
                previous.linearBlending,
                previous.psdIdentity,
                previous.maskTarget
              );
              camera = previous.camera;
              featureData = restoreFeatureData(modules.features, previous.features);
              document.persist(tileStore.capture);
              continueHistory(previous.handoff);
            }
            await startRenderer();
            if (command.historySource) document.restoreHistorySource(command.historySource);
            const tools = command.tools ?? previous?.handoff?.tools;
            if (tools !== undefined) renderer!.restoreTools(tools);
            await draw();
            post({ type: 'ready' });
            break;
          }
          case 'debug-probe':
            if (paintDebugEnabled && debugBridge) {
              const result = await attempt(() => runDebugProbe(command.probe, (phase) => {
                post({ type: 'debug-progress', requestId: command.requestId, phase });
              }));
              post({
                type: 'debug-probed',
                requestId: command.requestId,
                result: result.ok ? result : { ok: false, error: result.error.message }
              });
            }

            break;
          case 'brush-resources': {
            const result = await attempt(() => {
              const evicted = command.action === 'put' ? resources.put(command.resource) : [];
              if (command.action === 'delete') resources.delete(command.id);
              return { evicted, stats: resources.stats() };
            });
            post({
              type: 'brush-resources',
              requestId: command.requestId,
              result: result.ok ? result : { ok: false, error: result.error.message }
            });
            break;
          }
          case 'brush-command': {
            const result = await attempt(async () => {
              if (!renderer || lost) throw new Error('The drawing engine is not ready.');
              if (strokeSession) throw new Error('Lift the pen before changing the brush load.');
              const id = command.brush.engine?.id ?? modules.selectEngine(command.brush);
              const engine = Object.hasOwn(modules.engines, id) ? modules.engines[id] : undefined;
              if (!engine?.command) throw new Error(`Brush engine "${id}" does not support commands.`);
              const layer = paintTarget();
              const scope = resources.open();
              try {
                await engine.command({
                  resources: scope,
                  renderer,
                  brush: command.brush,
                  settings: command.brush.engine?.settings,
                  layer,
                  layers: document.layers,
                  command: command.command
                });
              } finally {
                scope.release();
              }
            });
            post({
              type: 'brush-command',
              requestId: command.requestId,
              result: result.ok ? result : { ok: false, error: result.error.message }
            });
            break;
          }
          case 'feature': {
            const feature = modules.features.find((candidate) => candidate.id === command.feature);
            if (!feature?.apply) throw new Error(`Document feature "${command.feature}" does not accept commands.`);
            const next = feature.apply(featureData[feature.id], command.command);
            await end();
            featureData = { ...featureData, [feature.id]: next };
            changed();
            break;
          }
          case 'history-source':
            await end();
            document.selectHistorySource(command.id);
            status();
            break;
          case 'debug':
            debug = command.enabled;
            debugAt = 0;
            status();
            break;
          case 'adaptive-quality':
            adaptiveQuality = command.enabled;
            break;
          case 'blending':
            document.setLinearBlending(command.linear);
            syncBlending();
            changed();
            break;
          case 'pixel-view':
            pixelView = { smooth: command.smooth, grid: command.grid };
            renderer?.setPixelView(pixelView);
            scheduleDraw();
            break;
          case 'live-tail':
            liveTail = command.enabled;
            updatePreview();
            scheduleDraw();
            break;
          case 'view': {
            const moved = JSON.stringify(camera) !== JSON.stringify(command.camera);
            camera = command.camera;
            size = command.size;
            dpr = command.dpr;
            if (moved) viewChanged();
            scheduleDraw();
            break;
          }
          case 'begin': {
            processedInputTime = undefined;
            prediction = [];
            // A stroke needs a target that shows, a raster layer's pixels or a mask; otherwise it is ignored, and the
            // editor reads why from `activePaintable`. A tool that cannot paint a mask throws, telling the user.
            const resolved = renderer && !lost ? strokeTarget(command.brush, command.modifiers) : undefined;
            if (!renderer || !resolved) return;
            const { layer: target, brush } = resolved;
            await end();
            // Strokes paint over the layer's own resident tiles.
            dropPreview();
            const engineId = brush.engine?.id ?? modules.selectEngine(brush);
            const processorId = modules.selectProcessor(brush);
            const engine = Object.hasOwn(modules.engines, engineId) ? modules.engines[engineId] : undefined;
            const processor = Object.hasOwn(modules.processors, processorId)
              ? modules.processors[processorId]
              : undefined;
            if (!engine) throw new Error(`Brush engine "${engineId}" is not registered.`);
            if (!processor) throw new Error(`Stroke processor "${processorId}" is not registered.`);
            // A stroke paints only inside the selection, when there is one.
            renderer.clipStroke(isSelected(selection) ? selection : undefined);
            const strokeRenderer = modules.features.reduce(
              (decorated, feature) =>
                feature.decorateStroke?.({ data: featureData[feature.id], brush, renderer: decorated }) ??
                decorated,
              renderer
            );
            const zoom = command.zoom ?? camera.zoom;
            strokeStart = {
              engine,
              context: {
                settings: brush.engine?.settings,
                brush,
                layer: target,
                layers: document.layers,
                historySource: document.historySourceLayer(target.id),
                modifiers: command.modifiers,
                view: { zoom, angle: camera.angle, mirrored: camera.mirrored },
                adaptiveQuality,
                lod: renderer.brushLod?.(document.layers, target, camera, size, dpr) ?? 0,
                seed: crypto.getRandomValues(new Uint32Array(1))[0]!,
                renderer: strokeRenderer
              }
            };
            strokeReplaced = false;
            const start = strokeStart;
            strokeSession = createResourceSession(resources, (resources) =>
              start.engine({
                ...start.context,
                resources,
                processor: withPrediction(processor(brush, zoom), () => prediction)
              })
            );
            saved = false;
            saveVersion++;
            await addSamples(command.samples);
            // Present contact before a queued release can start readback/overview preparation.
            // Movement also presents directly, with pending packets batched behind GPU completion.
            await draw();
            break;
          }
          case 'samples':
            if (command.predicted) prediction = command.predicted;
            if (strokeSession && renderer && !lost) {
              await addSamples(command.samples);
              await draw();
            }
            break;
          case 'replace-stroke':
            if (strokeSession && strokeStart && renderer && !lost) {
              await replaceStroke(strokeStart, command.samples);
              await draw();
            }
            break;
          case 'end':
            await end();
            break;
          case 'cancel':
            cancel();
            break;
          case 'undo':
          case 'redo': {
            cancel();
            const restored = command.type === 'undo' ? document.undo() : document.redo();
            changed();
            if (restored) {
              renderer?.restore(restored, document.layers);
              await renderer?.prepareOverview(document.layers);
            }

            break;
          }
          case 'layer': {
            await end();
            const before = document.layers.map((layer) => layer.id);
            let merged: TileChange[] | undefined;
            try {
              if (command.action.type === 'merge-down') {
                merged = await mergeDown(command.action.id);
              } else if (command.action.type === 'apply-mask') {
                merged = await applyMask(command.action.id);
              }
            } finally {
              stagedLayerTiles.clear();
            }
            if (command.action.type !== 'merge-down' && command.action.type !== 'apply-mask') {
              document.changeLayer(command.action);
            }

            // A new mask is painted at once, with its red overlay.
            if (command.action.type === 'add-mask') maskOverlay = true;
            changed();
            // Selection changes no pixels or composition, but may change the mask the overlay shows. Other actions
            // recomposite; only a deleted layer's resident tiles are released, and every other layer's GPU cache
            // survives.
            if (command.action.type !== 'select' && renderer) {
              const kept = new Set(document.layers.map((layer) => layer.id));
              for (const id of before) {
                if (!kept.has(id)) renderer.releaseLayer(id);
              }
              if (merged) renderer.restore(merged, document.layers);
              renderer.recomposite();
              await renderer.prepareOverview(document.layers);
            }
            break;
          }
          case 'selection': {
            let next = selection;
            editingSelection = true;
            clearTimeout(collectTimer);
            try {
              await end();
              if (lost || !renderer) throw new Error('Restore the renderer before editing a selection.');
              if (document.activeId !== command.layerId || document.revision !== command.revision)
                throw new Error('The layer changed. Select the pixels again.');
              const target = paintTarget();
              if (!target.visible) throw new Error('Show the active layer before editing its pixels.');
              const storage = { read: tileStore.read, write: stage };
              const selected =
                command.action === 'paste' ? clipboard : await captureSelection(target, selection, storage);
              if (!selected) throw new Error('Copy or cut a selection before pasting.');
              if (command.action === 'copy') {
                await tileStore.flush();
                clipboard = selected;
                break;
              }
              // A layer made from the selection takes the active layer's own properties, not those it shows with.
              const { tiles: _tiles, ...properties } = document.activeNode as Layer;
              const added =
                command.action === 'new-layer'
                  ? { ...properties, id: crypto.randomUUID(), name: `${properties.name} selection`, tiles: new Map() }
                  : undefined;
              const removing = command.action !== 'paste';
              const destination =
                command.action === 'cut' || command.action === 'delete' ? undefined : (added ?? target);
              const changes = await editSelection({
                selection: selected,
                source: removing ? target : undefined,
                destination,
                offset: command.action === 'move' ? command.offset : undefined,
                storage
              });
              await tileStore.flush();
              const addedInfo = added ? { ...properties, id: added.id, name: added.name } : undefined;
              document.commit(changes, addedInfo);
              if (command.action === 'cut') clipboard = selected;
              next =
                command.action === 'cut' || command.action === 'delete'
                  ? emptySelection
                  : command.action === 'move'
                    ? translateSelection(selected.mask, command.offset ?? { x: 0, y: 0 })
                    : selected.mask;
              renderer.restore(changes, document.layers);
              // Mark the committed edit dirty even if preparing derived GPU pages fails.
              changed();
              await renderer.prepareOverview(document.layers);
            } finally {
              editingSelection = false;
              scheduleCollect();
              changeSelection(next);
            }
            break;
          }
          case 'checkpoint':
            await end();
            clearTimeout(saveTimer);
            await save();
            post({
              type: 'checkpointed',
              ...(command.includeTools
                ? { tools: await renderer!.snapshotTools(), historySource: document.historySourceSnapshot() }
                : {})
            });
            break;
          case 'save':
            await end();
            clearTimeout(saveTimer);
            await save();
            break;
          case 'download':
            await end();
            post({
              type: 'download',
              blob: await writePaintFile(
                snapshotDocument(
                  document.nodes,
                  document.activeId,
                  camera,
                  featureData,
                  document.linearBlending(),
                  document.psdIdentity(),
                  document.activeTarget.type === 'mask'
                ),
                tileStore.read
              ),
              name: 'drawing.paint',
              requestId: command.requestId
            });
            break;
          case 'live-list': {
            const result = await attempt(async () => {
              // While a folder is active, a viewer sees the topmost layer active.
              const listed = listLiveTiles(
                {
                  layers: document.layers,
                  nodes: document.nodes,
                  activeId: document.activeLayer?.id ?? document.layers.at(-1)!.id,
                  linearBlending: document.linearBlending()
                },
                command.region,
                tileStore.capture,
                command.limit
              );
              liveVersions = listed.versions;
              return listed.listing;
            });
            post({
              type: 'live-listed',
              requestId: command.requestId,
              result: result.ok ? result : { ok: false, error: result.error.message }
            });
            break;
          }
          case 'live-read': {
            const result = await attempt(() => readLiveTiles(liveVersions, command.versions, tileStore.read));
            post({
              type: 'live-tiles',
              requestId: command.requestId,
              result: result.ok ? result : { ok: false, error: result.error.message }
            });
            break;
          }
          case 'live-apply': {
            await end();
            const applied = await applyLiveState(document.nodes, command.state);
            document.replace(applied.layers, command.state.activeId, command.state.linearBlending, document.psdIdentity());
            changed();
            syncBlending();
            if (renderer && !lost) {
              for (const id of applied.removed) renderer.releaseLayer(id);
              renderer.restore(applied.changes, document.layers);
              await renderer.prepareOverview(document.layers);
            }

            break;
          }
          case 'pick-color': {
            const sample = command.sample ?? defaultColorSample;
            const result = await attempt(async (): Promise<PickedColor> => {
              if (!primaryAttached || !renderer || lost) throw new Error('The drawing engine is not ready.');
              if (sample.exact) await end();
              if (sample.exact && sample.source === 'view') await draw(true);
              const color =
                sample.source === 'layer'
                  ? await sampleLayer(
                      // A folder has no paint of its own to pick.
                      document.activeLayer ?? { ...document.layers[0]!, tiles: new Map() },
                      screenToWorld(command.point, camera, size),
                      sample.size,
                      (pixels) => (pixels instanceof Uint8Array ? Promise.resolve(pixels) : tileStore.read(pixels))
                    )
                  : averageOpaque(await renderer.readPresentedArea(command.point, size, sample.size, canvas));
              if (!sample.loupe) return { color };
              const pixels = await renderer.readPresentedArea(command.point, size, sample.loupe, canvas);
              return { color, loupe: { side: Math.round(Math.sqrt(pixels.length / 4)), pixels } };
            });
            post({
              type: 'picked-color',
              requestId: command.requestId,
              result: result.ok ? result : { ok: false, error: result.error.message }
            });
            break;
          }
          case 'png':
            if (!primaryAttached) throw new Error('Attach a primary canvas before exporting the view.');
            await end();
            // An edit preview is not part of the drawing.
            await withoutPreview(async () => {
              if (command.region) {
                post({
                  type: 'download',
                  blob: await regionPng(renderer!, document.layers, command.region),
                  name: command.name ?? 'drawing-region.png',
                  requestId: command.requestId
                });
                return;
              }

              await draw(true);
              post({
                type: 'download',
                blob: await presentedPng(renderer!, canvas),
                name: 'drawing-view.png',
                requestId: command.requestId
              });
            });
            break;
          case 'psd': {
            await end();
            const name = command.name ?? 'drawing.psd';
            const profileResponse = await fetch(srgbProfileUrl);
            if (!profileResponse.ok) {
              throw new Error('Cannot load the document sRGB profile.');
            }

            const profile = new Uint8Array(await profileResponse.arrayBuffer());
            const identity = document.psdIdentity();
            // A folder rasterized for the file is one layer there; it keeps the identity of its topmost layer.
            const layers = await psdExportLayers(
              document.layers,
              (id) => document.node(id)?.name ?? 'Group',
              tileStore.read,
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
              blob: await writePsdFile(layers, tileStore.read, command.region, document.linearBlending(), context),
              name,
              requestId: command.requestId
            });
            break;
          }
          case 'edit': {
            const result = await attempt(() => runEdit(command));
            if (command.requestId !== undefined) {
              post({
                type: 'edited',
                requestId: command.requestId,
                result: result.ok ? result : { ok: false, error: result.error.message }
              });
            } else if (!result.ok) {
              throw result.error;
            }

            break;
          }
          case 'import': {
            const result = await attempt(() => importDrawing(command));
            if (command.requestId !== undefined) {
              post({
                type: 'imported',
                requestId: command.requestId,
                result: result.ok ? result : { ok: false, error: result.error.message }
              });
            } else {
              unwrapResult(result);
            }

            break;
          }
          case 'folder': {
            const folder = tileStore.folder;
            if (!folder) throw new Error('This storage cannot keep drawings in folders.');
            if (command.action === 'save') {
              await folder.save(command.directory);
              changed();
            } else if (command.action === 'open') {
              importing = true;
              clearTimeout(collectTimer);
              try {
                await replaceDrawing(await folder.open(command.directory));
              } finally {
                importing = false;
                if (!saved) scheduleSave();
              }
            } else if (command.action === 'unlink') {
              await folder.unlink(liveTiles);
            } else {
              await folder.access();
            }

            scheduleDraw();
            break;
          }
          case 'surface/register':
          case 'surface/update':
          case 'surface/release':
            if (!lost) {
              renderer?.updateSurface?.(command);
              scheduleFrame();
            }
            break;
          case 'recover':
            cancel();
            await startRenderer();
            await draw();
            post({ type: 'ready' });
            break;
          case 'dispose':
            // An engine that never got its storage has nothing to save.
            if (tileStore) {
              await end();
              clearTimeout(saveTimer);
              await save(
                command.handoff
                  ? async () => ({
                      version: 1,
                      history: document.history(),
                      ...(renderer ? { tools: await renderer.snapshotTools() } : {})
                    })
                  : undefined
              );
              dispose();
              unwrapResult(await tileStore.close());
            }

            storageLock?.release();
            post({ type: 'disposed' });
            close();
            break;
          default: {
            const observer = observers.get(commandType);
            if (!observer) {
              throw new Error(`No document observer handles "${commandType}".`);
            }

            observer.receive(command);
          }
        }
      });
    };

    /** Opens a portable drawing using the normal import pipeline. */
    async function importDrawing(command: Extract<PaintRuntimeCommand, { type: 'import' }>) {
      importing = true;
      clearTimeout(collectTimer);
      try {
        const next =
          'file' in command
            ? (await isPsdFile(command.file))
              ? await readPsdFile(command.file, size, stage)
              : await readPaintFile(command.file, stage)
            : decodeDocument(command.text);
        await tileStore.flush();
        // The opened drawing is not the one kept in a folder, if any.
        tileStore.folder?.detach();
        await replaceDrawing(next);
      } finally {
        importing = false;
        if (!saved) {
          scheduleSave();
        }
      }
    }

    /** Handles probes from inside the command queue, with the same ordering in both execution modes. */
    async function runDebugProbe(probe: DebugProbe, progress: (phase: DebugProbePhase) => void): Promise<DebugProbeReply> {
      if (!tileStore) {
        throw new Error('The drawing store is still opening.');
      }

      const wait = debugProbeDeadline(probe.kind);
      switch (probe.kind) {
        case 'settle': {
          if (strokeSession) {
            return { kind: probe.kind, drawing: true, pendingSaves };
          }

          await settleDebugFrame(progress, wait);
          progress('observers');
          await wait(Promise.all([...observers.values()].map((observer) => observer.whenIdle?.())), 'document observers');
          await settleDebugFrame(progress, wait);
          if (probe.persisted) {
            progress('checkpoint');
            await wait(Promise.all(pendingWrites ?? []), 'in-flight storage writes');
            if (viewTimer !== undefined) {
              await wait(trackWrite(saveView()), 'the camera save');
            }

            if (!saved || injectSettledCheckpointFailure) {
              clearTimeout(saveTimer);
              if (injectSettledCheckpointFailure) {
                injectSettledCheckpointFailure();
                injectSettledCheckpointFailure = undefined;
                saved = false;
              }

              const checkpoint = save().catch((error: unknown) => {
                failure(error, false, undefined, true);
                throw error;
              });
              await wait(trackWrite(checkpoint), 'the document checkpoint');
            }

            // Collection can start during the camera or checkpoint write.
            await wait(Promise.all(pendingWrites ?? []), 'in-flight storage writes');
          }

          status();
          return { kind: probe.kind, drawing: false, pendingSaves };
        }
        case 'document-hash':
          return {
            kind: probe.kind,
            hash: await wait(debugDocumentHash(document.nodes, document.linearBlending(), tileStore.read), 'the document hash')
          };
        case 'layer-tile-hashes':
          return {
            kind: probe.kind,
            hashes: await wait(debugLayerTileHashes(document.nodes, tileStore.read), 'the layer tile hashes')
          };
        case 'presented-pixels': {
          if (probe.rect) {
            checkPixelRect(probe.rect);
          }

          await settleDebugFrame(progress, wait);
          if (!primaryAttached || !renderer?.readDebugPresented) {
            throw new Error('Attach the primary canvas before reading its pixels.');
          }

          const { width, height, data } = await wait(
            renderer.readDebugPresented(shownLayers(), camera, size, dpr, probe.rect),
            'the presented pixels'
          );
          renderer.drawSurfaces?.(canvas);
          return { kind: probe.kind, pixels: pixelReadout({ x: probe.rect?.x ?? 0, y: probe.rect?.y ?? 0, width, height }, 4, data) };
        }
        case 'layer-pixels': {
          const node = document.node(probe.layerId);
          if (!node) {
            throw new Error(`Unknown layer "${probe.layerId}".`);
          }

          return {
            kind: probe.kind,
            pixels: await wait(debugLayerPixels(node, probe.target, tileStore.read, probe.rect), 'the layer pixels')
          };
        }
        case 'inject-fault': {
          if (probe.fault === 'storage-error') {
            if (!tileStore.injectCheckpointFailure) {
              throw new Error('This drawing store does not support fault injection.');
            }

            injectSettledCheckpointFailure = tileStore.injectCheckpointFailure;
          } else {
            if (lost || !renderer?.injectGpuFault) {
              throw new Error('A ready WebGPU renderer is required to inject this fault.');
            }

            const reported = new Promise<void>((resolve) => (reportGpuFault = resolve));
            try {
              await wait(renderer.injectGpuFault(probe.fault), 'GPU fault injection');
              await wait(reported, 'the GPU fault report');
            } finally {
              reportGpuFault = undefined;
            }
          }

          return { kind: probe.kind };
        }
      }
    }

    /** Runs a deferred draw immediately because the timer's task might be queued behind this probe. */
    async function settleDebugFrame(
      progress: (phase: DebugProbePhase) => void,
      wait: ReturnType<typeof debugProbeDeadline>
    ) {
      const current = renderer;
      if (!current || lost) {
        throw new Error('The renderer is waiting for recovery.');
      }

      do {
        progress('draw');
        if (redraw) {
          redraw = false;
          await wait(draw(), 'the frame draw');
        } else if (renderTimer !== undefined) {
          current.drawSurfaces?.(canvas);
        }

        progress('overview');
        await wait(current.whenOverviewIdle?.(), 'overview refinement');
      } while (redraw && !lost);

      progress('gpu');
      if (previousFrame) {
        unwrapResult(await wait(previousFrame, 'the previous GPU frame'));
      }

      await wait(current.submitted(), 'submitted GPU work');
      if (lost) {
        throw new Error('The renderer was lost while waiting for GPU work.');
      }
    }

    return {
      send,
      /** Serializes reactive attachment with input/GPU work. Removing a target releases only its view resources. */
      setTarget(id: string, value: CanvasTargetValue | undefined) {
        const target = value ? { ...value, camera: { ...value.camera }, size: { ...value.size } } : undefined;
        enqueue(async () => {
          if (
            target &&
            ((id !== 'main' && primaryAttached && target.canvas === canvas) ||
              [...targets].some(([otherId, other]) => otherId !== id && other.canvas === target.canvas))
          )
            throw new Error('A canvas cannot be attached to two targets.');
          if (id === 'main') {
            if (canvas && canvas !== target?.canvas) renderer?.releaseTarget(canvas);
            primaryAttached = !!target;
            if (target) {
              const moved = JSON.stringify(camera) !== JSON.stringify(target.camera);
              canvas = target.canvas;
              camera = target.camera;
              size = target.size;
              dpr = target.dpr;
              if (moved && tileStore) viewChanged();
            }
          } else {
            const previous = targets.get(id);
            if (previous && previous.canvas !== target?.canvas) renderer?.releaseTarget(previous.canvas);
            if (target && !failedTargets.has(target.canvas)) {
              targets.set(id, target);
            } else {
              targets.delete(id);
            }
          }
          scheduleDraw();
        });
      },
      /** Releases local resources after in-flight commands finish, including failed initialization. */
      terminate() {
        enqueue(async () => {
          try {
            dispose();
          } finally {
            if (tileStore) unwrapResult(await tileStore.close());
          }
        });
      }
    };
  });
}

/** Shares one deadline across the probe's awaits so an idle hook or device cannot pin the command queue. */
function debugProbeDeadline(kind: DebugProbe['kind']) {
  const timeoutMs = 15_000;
  const expires = Date.now() + timeoutMs;
  return async <Value>(work: Value | PromiseLike<Value>, stage: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_resolve, reject) => {
        const remaining = expires - Date.now();
        const expire = () => reject(new Error(`Paint ${kind} probe timed out after ${timeoutMs} ms waiting for ${stage}.`));
        if (remaining <= 0) {
          expire();
        } else {
          timer = setTimeout(expire, remaining);
        }
      });
      return await Promise.race([timeout, work]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Encodes the presented view as PNG from a GPU readback; the WebGPU canvas itself cannot be read after presenting. */
/** Renders a document rectangle at 100% into its own target and encodes it as a PNG. */
/** Identifies a preview tile by its layer and key; tile keys never contain '/'. */
function previewId(tile: Pick<PreviewTile, 'layerId' | 'key'>) {
  return `${tile.layerId}/${tile.key}`;
}

/** A preview tile as the tile change that `renderer.restore` reloads by layer and key. */
function previewChange(tile: PreviewTile): TileChange {
  return { layerId: tile.layerId, key: tile.key, before: undefined, after: undefined };
}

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

async function presentedPng(renderer: PaintRenderer, target: OffscreenCanvas | HTMLCanvasElement): Promise<Blob> {
  const { width, height, data } = await renderer.readPresented(target);
  const image = new OffscreenCanvas(width, height);
  const context = image.getContext('2d');
  if (!context) throw new Error('Could not export the canvas.');
  context.putImageData(new ImageData(data, width, height), 0, 0);
  return image.convertToBlob({ type: 'image/png' });
}

/**
 * The GPU code of a renderer failure, which carries its `GpuError` as the Error's `cause`, so the editor can tell a
 * browser that cannot open a GPU adapter from a failed command.
 */
function rendererErrorCode(error: unknown): GpuError['code'] | undefined {
  const cause = error instanceof Error ? error.cause : undefined;
  return typeof cause === 'object' && cause !== null && 'kind' in cause && cause.kind === 'gpu' && 'code' in cause
    ? (cause.code as GpuError['code'])
    : undefined;
}

/** Names the failure class so a validation bug is not reported to the user as a disconnected device. */
function rendererFailureMessage(code: GpuError['code'], message: string) {
  if (code === 'validation') {
    return `The renderer stopped after a graphics validation error: ${message}`;
  }

  return message;
}

/** Why a command that changes pixels refuses while a mask is the paint target. */
const maskRefusal = 'This tool cannot change a mask yet. Tap the layer’s pixels to use it, or paint the mask with a brush.';

/** At most 60 intermediate redraws per second; first contact and packet completion still present immediately. */
const progressFrameInterval = 16;

/** How long one pen hover report keeps the GPU warm, in milliseconds; see `warmGpu`. */
const warmWindowMs = 400;

/** Pause between warming frames, in milliseconds: about one 60 Hz display frame. */
const warmIntervalMs = 16;

/** Autosave waits for this pause after a change, so consecutive strokes share one checkpoint. */
const saveDelay = 300;

/** Garbage collection of old tile versions waits this long after a save or selection edit. */
const collectDelay = 5000;

/** How long a starting engine waits for the storage, while an engine replaced by a reload saves and closes. */
const storageLockWaitMs = 5000;

/** Selection edits and imports flush captured tiles to IndexedDB once this many bytes are pending. */
const stagedFlushBytes = 8 * 1048576;
