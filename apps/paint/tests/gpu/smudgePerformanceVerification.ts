import type { ColorMixing } from '@app-game/abr-brush/effects';
import { brushToFormValues } from '@app-game/abr-brush/form';
import type { BrushAsset as Brush } from '@app-game/abr-brush/library';
import { prepareAbrBrush } from '@app-game/abr-paint/preset';
import { createBrushResources } from '@app-game/abr-paint/resources';
import { initAbr, percent, pixels } from '@app-game/abr-parser';
import { attempt, unwrapResult, type Result } from '@app-game/paint-core/asyncResult';
import { defaultBrush } from '@app-game/paint-core/brush';
import { abrBrush } from '@app-game/paint-core/composition/abrBrushEngine';
import { createStrokeFrameBudget } from '@app-game/paint-core/testing/strokeFrameBudget';
import { createResourceSession } from '@app-game/paint-core/testing/composition/resourceSession';
import { createDocument } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { createPaintRendererForVerification } from '@app-game/paint-core/testing/gpu/rendererVerification';
import { createRawProcessor } from '@app-game/paint-core/strokeProcessors';
import { unpackTile } from '@app-game/paint-core/tilePixels';
import { tgpu } from 'typegpu';

/** Repeatable Smudge workload in an isolated document, using either a real ABR preset or a synthetic dense tip. */
export async function verifySmudgePerformance(
  report: (message: string) => void,
  options: {
    size?: number;
    /** Contact-time quality policy used by the actual brush engine. */
    adaptiveQuality?: boolean;
    zoom?: number;
    lod?: number;
    /** Use a real ABR preset and decoded resources instead of the synthetic tip/settings. */
    preset?: Brush;
    /** Smooth color by default; Classic also exercises mipmaps used by minified canvas pickup. */
    mixing?: ColorMixing;
    distance?: number;
    runs?: number;
    cacheTiles?: number;
    present?: boolean;
    /** Compare full mip chains against view-required levels with identical shaders, pickup and scratch budgets. */
    compareReference?: boolean;
    /** Compare cached/batched view and demand-generated pickup mipmaps against the previous per-level full pickup chain. */
    compareMipBatch?: boolean;
    /** Compare per-tile mip submissions against mip updates encoded with their display draws. */
    compareViewMipmaps?: boolean;
    /** Compare completion-only display against progress frames inside one long pointer segment. */
    compareProgress?: boolean;
    /** Match the editor's adaptive work budget and previous-frame fence instead of draining every 8 ms. */
    runtimeProgress?: boolean;
    /** Isolate per-dab submission batching at the same sampling, mipmap and display settings. */
    compareDabBatch?: boolean;
    /** Compare eight-dab batching against the one-submission-per-dab path. */
    compareMultiDab?: boolean;
  } = {}
) {
  await initAbr();
  const size = options.size ?? 50;
  const distance = options.distance ?? 160;
  const selected = options.preset ? prepareAbrBrush(options.preset) : undefined;
  const root = await tgpu.init();
  const resources = createBrushResources();
  if (selected) selected.resources.forEach((resource) => resources.put(resource));
  else
    resources.put({
      id: 'perf-tip',
      width: 16,
      height: 16,
      format: 'r8unorm',
      pixels: Uint8Array.from({ length: 256 }, (_, i) => (i % 3 ? 255 : 80))
    });
  const values =
    selected?.engine.settings.values ??
    brushToFormValues({
      id: 'perf',
      name: 'Dense smudge',
      preset: {
        kind: 'brush',
        sourceId: 'fixture',
        ...{},
        tip: { kind: 'sampled', diameter: pixels(50), spacing: percent(3) }
      },
      resources: [],
      source: { format: 'photoshop-abr/v1' as const, bytes: new Uint8Array() }
    });
  if (!selected) {
    Object.assign(values.tool, { type: 'SmTl', strength: 90 });
    values.angle = 14;
    values.useShapeDynamics = true;
    Object.assign(values.shapeDynamics, { sizeControl: 2, angleJitter: 100 });
    values.useScattering = true;
    Object.assign(values.scattering, {
      scatter: 208,
      bothAxes: true,
      control: 2,
      count: 3,
      countJitter: 100,
      countControl: 2
    });
  }
  const errors: string[] = [];
  type Stats = ReturnType<Awaited<ReturnType<typeof createPaintRenderer>>['stats']>;
  const measurements: {
    drawMs: number;
    finishMs: number;
    stamps: number;
    submissions: number;
    maxFrameGapMs: number;
    p95FrameGapMs: number;
    /** Stroke start until the first completed display frame, including any cold view uploads. */
    firstFrameGapMs: number;
    /** Input processing and brush submission up to the first view render. */
    firstFrameBrushMs: number;
    /** Wall time inside the first renderer.render call, including view uploads. */
    firstFrameEncodeMs: number;
    /** From render return to fence notification. Includes overlapping CPU work and event loop delay. */
    firstFrameFenceMs: number;
    frames: number;
    frameRenderMs: number;
    frameWaitMs: number;
    gpuBytes: number;
    gpuBytesByOwner: Stats['gpuBytesByOwner'];
    readback: Stats['readback'];
    pixelHash: number;
  }[] = [];
  const warmTimes: number[] = [];
  const referenceTimes: number[] = [];
  const runs = options.runs ?? 7;
  const firstRun = options.compareReference ? -runs : 0;
  let expectedHash: number | undefined;
  let renderer: Awaited<ReturnType<typeof createPaintRenderer>> | undefined;
  const original = root.device.queue.submit;
  let submits = 0,
    stamps = 0;
  root.device.queue.submit = function (buffers) {
    submits++;
    return original.call(this, buffers);
  };
  try {
    const schedule = Array.from({ length: runs }, (_, run) =>
      options.compareReference ? [run - runs, run] : [run]
    ).flat();
    for (const run of schedule) {
      const budget = createStrokeFrameBudget();
      let lastProgress = 0;
      let lastCompleted = 0;
      let previous: Promise<Result<void>> | undefined;
      let firstFrameBrushMs = 0;
      let firstFrameEncodeMs = 0;
      let frameRenderMs = 0;
      let frameWaitMs = 0;
      const frameGaps: number[] = [];
      const presentProgress = async (final = false) => {
        const renderStart = performance.now();
        await renderer!.render(
          document.layers,
          { x: 160 + distance / 2, y: 128, zoom: 512 / (distance + size * 3), angle: 0, mirrored: false },
          { width: 512, height: 256 },
          1
        );
        const waitStart = performance.now();
        if (!previous && !frameGaps.length) {
          firstFrameBrushMs = renderStart - start;
          firstFrameEncodeMs = waitStart - renderStart;
        }

        frameRenderMs += waitStart - renderStart;
        // Sample completion on the GPU fence, even when the CPU is already preparing the next frame.
        const completion = attempt(async () => {
          await renderer!.submitted();
          const now = performance.now();
          frameGaps.push(now - lastCompleted);
          lastCompleted = now;
        });
        if (previous) {
          unwrapResult(await previous);
        }

        if (options.runtimeProgress && !final) {
          previous = completion;
        } else {
          unwrapResult(await completion);
        }

        lastProgress = performance.now();
        frameWaitMs += lastProgress - waitStart;
        if (options.runtimeProgress && !final) {
          budget.presented(lastProgress - waitStart);
        }
      };
      renderer = await createPaintRendererForVerification(new OffscreenCanvas(512, 256), (message) => errors.push(message), {
        device: root.device,
        cacheTiles: options.cacheTiles,
        directSmudge: true,
        batchSmudgeDabs: !options.compareMultiDab || run >= 0,
        batchSmudgePasses: !options.compareDabBatch || run >= 0,
        sharedScratch: true,
        adaptiveMipmaps:
          options.compareMultiDab ||
          options.compareDabBatch ||
          options.compareProgress ||
          options.compareMipBatch ||
          options.compareViewMipmaps ||
          run >= 0,
        batchedMipmaps: !options.compareMipBatch || run >= 0,
        batchViewMipmaps: !options.compareViewMipmaps || run >= 0,
        adaptivePickupMipmaps: !options.compareMipBatch || run >= 0,
        onPaintProgress:
          options.compareProgress && run >= 0
            ? async (work) => {
                const elapsed = performance.now() - lastProgress;
                if (options.runtimeProgress ? budget.due(elapsed, work) : elapsed >= 8) {
                  await presentProgress();
                }
              }
            : undefined
      });
      const activeRenderer = renderer;
      const document = createDocument();
      for (let x = -1; x <= Math.ceil((160 + distance) / 256); x++) {
        const pixels = Uint8Array.from(
          { length: 256 * 256 * 4 },
          (_, i) => [x < 1 ? 255 : 0, x < 1 ? 0 : 255, 0, 255][i % 4]!
        );
        document.active.tiles.set(`${x},0`, pixels);
      }
      const session = createResourceSession(resources, (resources) =>
        abrBrush.engine({
          resources,
          layer: document.active,
          adaptiveQuality: options.adaptiveQuality,
          lod: options.lod,
          view: { zoom: options.zoom ?? 1, angle: 0, mirrored: false },
          layers: document.layers,
          processor: createRawProcessor(),
          renderer: {
            ...activeRenderer,
            paint(dabs) {
              stamps += dabs.length;
              return activeRenderer.paint(dabs);
            }
          },
          brush: { ...defaultBrush(), size, flow: 1, opacity: 1, mixing: options.mixing ?? 'linear' },
          settings: { ...(selected?.engine.settings ?? { tipId: 'perf-tip', values }), seed: 12345 }
        })
      );
      let points = Array.from({ length: Math.floor(distance / 4) + 1 }, (_, i) => ({
        x: 160 + i * 4,
        y: 128 + Math.sin(i / 6) * 20,
        pressure: selected ? 1 : 0.7,
        time: i * 4
      }));
      if (options.compareProgress) points = [points[0]!, { ...points[0]!, x: 160 + distance, time: 50 }];
      await root.device.queue.onSubmittedWorkDone();
      submits = 0;
      stamps = 0;
      const start = performance.now();
      lastProgress = lastCompleted = start;
      for (let offset = 0; offset < points.length; offset += options.present ? 16 : points.length) {
        await session.add(points.slice(offset, offset + (options.present ? 16 : points.length)));
        if (options.present) {
          await activeRenderer.render(
            document.layers,
            { x: points[offset]!.x, y: 128, zoom: 0.25, angle: 0, mirrored: false },
            { width: 512, height: 256 },
            1
          );
          await root.device.queue.onSubmittedWorkDone();
        }
      }
      await root.device.queue.onSubmittedWorkDone();
      if (options.compareProgress) {
        await presentProgress(true);
      }
      const elapsed = performance.now() - start;
      if (options.compareProgress)
        report(
          `Progress ${run < 0 ? 'off' : 'on'}: ${frameGaps.length} frames, first ${frameGaps[0]!.toFixed(1)} ms, longest gap ${Math.max(...frameGaps).toFixed(1)} ms.`
        );
      const finishStart = performance.now();
      const changes = await session.finish();
      const finishMs = performance.now() - finishStart;
      let hash = 2166136261;
      for (const change of changes.slice().sort((a, b) => a.key.localeCompare(b.key)))
        if (change.after) for (const byte of unpackTile(change.after)) hash = Math.imul(hash ^ byte, 16777619);
      if (!changes.length || !stamps) throw new Error('Dense smudge produced no ink.');
      if (expectedHash !== undefined && hash !== expectedHash)
        throw new Error('Smudge pixels differ between reference, optimized, or repeated runs.');
      expectedHash = hash;
      if (run > 0) warmTimes.push(elapsed);
      if (run < 0 && run > firstRun) referenceTimes.push(elapsed);
      const stats = renderer.stats();
      if (options.present) {
        report(
          `Cache: ${stats.residentTiles} pixels, ${stats.samplingScratchTiles} scratch, ${(stats.gpuBytes / 1048576).toFixed(1)} MiB; readback: ${JSON.stringify(stats.readback)}`
        );
      }

      const firstFrameGapMs = frameGaps[0] ?? 0;
      frameGaps.sort((a, b) => a - b);
      measurements.push({
        firstFrameGapMs,
        firstFrameBrushMs,
        firstFrameEncodeMs,
        firstFrameFenceMs: firstFrameGapMs - firstFrameBrushMs - firstFrameEncodeMs,
        frames: frameGaps.length,
        frameRenderMs,
        frameWaitMs,
        p95FrameGapMs: frameGaps[Math.ceil(frameGaps.length * 0.95) - 1] ?? 0,
        drawMs: elapsed,
        finishMs,
        stamps,
        submissions: submits,
        maxFrameGapMs: frameGaps.length ? Math.max(...frameGaps) : 0,
        gpuBytesByOwner: stats.gpuBytesByOwner,
        readback: stats.readback,
        gpuBytes: stats.gpuBytes,
        pixelHash: hash >>> 0
      });
      renderer.destroy();
      renderer = undefined;
      report(
        `${run === firstRun && run < 0 ? 'reference cold' : run < 0 ? 'reference warm' : run === 0 ? 'cold' : 'warm'}: ${elapsed.toFixed(1)} ms + ${finishMs.toFixed(1)} ms finish, ${stamps} stamps, ${submits} submissions including finish, pixel hash ${hash >>> 0}`
      );
    }
    for (const [label, times] of [
      ['Reference warm', referenceTimes],
      ['Warm', warmTimes]
    ] as const) {
      times.sort((a, b) => a - b);
      if (!times.length) continue;
      const middle = Math.floor(times.length / 2);
      const median = times.length % 2 ? times[middle]! : (times[middle - 1]! + times[middle]!) / 2;
      report(`${label} median: ${median.toFixed(1)} ms; ${times.length} runs, pixels identical.`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
    return measurements;
  } finally {
    root.device.queue.submit = original;
    renderer?.destroy();
    resources.dispose();
    root.destroy();
  }
}
