import { studioBrushRecipe } from '../composition/studioBrushRecipe';
import { generatePreviewTip } from '@app-game/abr-brush/physical-tip';
import { syntheticPath, type PreviewPoint } from '@app-game/abr-brush/stroke';
import { createBrushResources } from '@app-game/abr-paint/resources';
import { initAbr } from '@app-game/abr-parser';
import { TILE_SIZE, type Sample } from '../brush';
import { brushStrokeRenderer } from '../composition/brushStrokeRenderer';
import type { BrushSession, PaintModules } from '../composition/contracts';
import { createResourceSession } from '../composition/resourceSession';
import type { Layer } from '../document';
import { createPaintRenderer } from '../gpu/renderer';
import { pressureMapping } from '../pressureCurve';
import { polygonSelection } from '../selectionMask';
import { unpackTile } from '../tilePixels';
import { barsFixture, retouchFixture } from './fixture';
import { abrTool, preparePreview, rubsPaint } from './prepare';
import type { PreviewConfiguration, PreviewJob, PreviewReply } from './protocol';
import { createPreviewResourceCache } from './resourceCache';
import { renderResourcePixels } from './resourcePixels';

/** One serial engine/renderer owner for every preview. The active document lasts for one gesture. */
export function createPreviewRuntime(rendererFactory = createPaintRenderer) {
  const canvas = new OffscreenCanvas(1, 1);
  const cache = createBrushResources();
  const decoded = createPreviewResourceCache();
  const loaded = new Set<string>();
  let renderer: Awaited<ReturnType<typeof createPaintRenderer>> | undefined;
  let session: BrushSession | undefined;
  let current:
    | {
        target: number;
        revision: number;
        configuration: PreviewConfiguration;
        layers: Layer[];
        /** Starts another stroke of the sample on `layer`, for a brush that rubs paint (`rubsPaint`) only. */
        rub?: { layer: Layer; stroke: (seed: number) => BrushSession; most: number };
      }
    | undefined;
  let documentId = 0;
  let lost: string | undefined;

  function close() {
    session?.cancel();
    session = undefined;
    for (const layer of current?.layers ?? []) {
      renderer?.releaseLayer(layer.id);
    }
    current = undefined;
  }

  return {
    /** Called serially by the worker; no stroke input is reprocessed or cached as an intermediate bitmap. */
    async run(job: PreviewJob): Promise<PreviewReply> {
      const start = performance.now();
      if (job.action === 'cancel') {
        if (current?.target === job.target) {
          close();
        }
        return { type: 'done', id: job.id };
      }

      try {
        if (lost) {
          throw new Error(lost);
        }
        if (job.action === 'sample' || job.action === 'begin') {
          close();
          const configuration = job.configuration!;
          await initAbr();
          if (configuration.kind === 'abr' && configuration.input.resourcePreview) {
            const input = configuration.input;
            const tip = configuration.tip ?? generatePreviewTip(input.values);
            const image = new ImageData(
              renderResourcePixels(input, tip, decoded.read(configuration.resources ?? {})),
              input.width,
              input.height
            );
            const bitmap = await createImageBitmap(image);
            return { type: 'image', id: job.id, bitmap, renderMs: performance.now() - start };
          }

          renderer ??= await rendererFactory(canvas, (message) => {
            lost = message;
          });
          if (lost) {
            throw new Error(lost);
          }
          renderer.restoreTools({ version: 1 });
          const prepared = preparePreview(configuration, job.action === 'begin', decoded.read);
          for (const resource of prepared.resources) {
            if (!loaded.has(resource.id)) {
              for (const id of cache.put(resource)) {
                loaded.delete(id);
              }
              loaded.add(resource.id);
            }
          }

          const { layers, layer, historySource } = previewLayers(configuration, ++documentId, prepared.brush);
          const brush = prepared.brush;
          renderer.setLinearBlending(brush.mixing === 'linear');
          const width = configuration.width / configuration.dpr;
          const height = configuration.height / configuration.dpr;
          renderer.clipStroke(
            polygonSelection([
              { x: 0, y: 0 },
              { x: width, y: 0 },
              { x: width, y: height },
              { x: 0, y: height }
            ])
          );
          const engine = engines[brush.engine?.id ?? 'round'];
          if (!engine) {
            throw new Error(`Preview engine ${brush.engine?.id} is not registered.`);
          }
          const processor = () =>
            configuration.variant === 'dab'
              ? studioBrushRecipe.processors.none()
              : studioBrushRecipe.processors[studioBrushRecipe.selectProcessor(brush)](brush, 1);
          const stroke = (seed: number) => createResourceSession(cache, (resources) =>
            engine({
              brush,
              settings: brush.engine?.settings,
              resources,
              renderer: brushStrokeRenderer(renderer!),
              layer,
              layers,
              historySource,
              processor: processor(),
              seed,
              adaptiveQuality: false
            })
          );
          // A sample that follows a slider must keep up with it; one kept on the device is worth its time.
          const most = configuration.thumbnail === true && abrTool(brush)?.type !== 'MixB' ? mostPasses : fewPasses;
          current = {
            target: job.target,
            revision: job.revision,
            configuration,
            layers,
            rub: configuration.kind === 'brush' && rubsPaint(brush) ? { layer, stroke, most } : undefined
          };
          session = stroke(12345);
        }

        if (!session || !current || current.target !== job.target || current.revision !== job.revision) {
          return { type: 'done', id: job.id };
        }

        const { configuration, layers, rub } = current;
        const points = job.action === 'sample' ? samplePath(configuration) : job.points;
        const untouched = rub && new Map(rub.layer.tiles);
        let idle = !!session.idle;
        if (points.length) {
          await session.add(toSamples(points, configuration));
        } else if (job.action === 'add') {
          idle = (await session.idle?.(job.elapsedMs ?? 0)) ?? false;
          if (!idle) {
            return { type: 'done', id: job.id };
          }
        }

        if (job.action === 'finish' || job.action === 'sample' || job.end) {
          applyChanges(layers, await session.finish());
          session = undefined;
          // As a painter does with a weak smudge: there and back until it shows.
          for (let passes = 4; job.action === 'sample' && rub && passes <= rub.most; passes *= 2) {
            if (tileChange(untouched!, rub.layer.tiles, configuration) >= shows) {
              break;
            }

            session = rub.stroke(12345 + passes);
            await session.add(toSamples(rubbed(points, passes), configuration));
            applyChanges(layers, await session.finish());
            session = undefined;
          }

          idle = false;
        } else {
          session.preview(true);
        }

        await renderer!.render(
          layers,
          {
            x: configuration.width / configuration.dpr / 2,
            y: configuration.height / configuration.dpr / 2,
            zoom: 1,
            angle: 0,
            mirrored: false
          },
          { width: configuration.width / configuration.dpr, height: configuration.height / configuration.dpr },
          configuration.dpr
        );
        const bitmap = canvas.transferToImageBitmap();
        if (!session) {
          close();
        }
        return { type: 'image', id: job.id, bitmap, renderMs: performance.now() - start, idle };
      } catch (error) {
        if (lost) {
          return { type: 'error', id: job.id, message: lost, lost: true };
        }
        close();
        return { type: 'error', id: job.id, message: error instanceof Error ? error.message : String(error) };
      }
    },
    /** Cancels borrowed resources before releasing renderer/device ownership. */
    dispose() {
      close();
      cache.dispose();
      decoded.clear();
      renderer?.destroy();
    }
  };
}

const engines: PaintModules['engines'] = studioBrushRecipe.engines;

function applyChanges(layers: readonly Layer[], changes: Awaited<ReturnType<BrushSession['finish']>>) {
  for (const change of changes) {
    const layer = layers.find((layer) => layer.id === change.layerId)!;
    if (change.after) {
      layer.tiles.set(change.key, change.after);
    } else {
      layer.tiles.delete(change.key);
    }
  }
}

/** How much the sample's pixels changed on the average, in 8-bit levels of their coverage or color. */
function tileChange(before: Layer['tiles'], after: Layer['tiles'], { width, height, dpr }: PreviewConfiguration) {
  let sum = 0;
  for (const [key, tile] of before) {
    const now = after.get(key);
    if (now && now !== tile) {
      const [was, is] = [tile, now].map((pixels) => unpackTile(pixels as Uint8Array));
      for (let index = 0; index < was!.length; index += 4) {
        sum += Math.max(Math.abs(was![index]! - is![index]!), Math.abs(was![index + 3]! - is![index + 3]!));
      }
    }
  }

  return sum / ((width / dpr) * (height / dpr));
}

/** The change at which a rubbed sample tells its brush: about half of its bars blended away where the brush went. */
const shows = 26;
/** The longest rub, after shorter ones each half of the next: the weakest smudges of Photoshop's packs show by then. */
const mostPasses = 64;
/** For a sample that passes, and for a mixer brush, whose dabs come one after another, many times slower. */
const fewPasses = 4;

/** The sample path for `variant` (`stroke`, `short`, or `dab`), mapped through `pressureCurve` when supplied. */
export function samplePath(configuration: Pick<PreviewConfiguration, 'pressureCurve' | 'variant'>): PreviewPoint[] {
  const path =
    configuration.variant === 'dab'
      ? dabSamplePath()
      : configuration.variant === 'short'
        ? shortSamplePath()
        : syntheticPath();
  if (!configuration.pressureCurve) {
    return path;
  }

  const map = pressureMapping(configuration.pressureCurve);
  return path.map((point) => ({ ...point, pressure: map(point.pressure) }));
}

/** `path` there and back without lifting, `passes` times in all, pressed firmly all along. */
function rubbed(path: readonly PreviewPoint[], passes: number): PreviewPoint[] {
  const lasts = path.at(-1)!.time;
  return Array.from({ length: passes }, (_, pass) =>
    (pass % 2 ? path.toReversed() : path).map((point) => ({
      ...point,
      pressure: Math.max(point.pressure, 0.6),
      time: lasts * pass + (pass % 2 ? lasts - point.time : point.time)
    }))
  ).flat();
}

/** One centered full-pressure contact for square compact brush tiles. */
function dabSamplePath(): PreviewPoint[] {
  return [{ x: 0.5, y: 0.5, pressure: 1, tiltX: 0, tiltY: 0, rotation: 0, time: 0 }];
}

/** Single graceful curved arc with smooth pressure swell for compact medium-width tiles. */
function shortSamplePath(): PreviewPoint[] {
  return Array.from({ length: 97 }, (_, index) => {
    const t = index / 96;
    return {
      x: 0.18 + 0.64 * t,
      y: 0.5 + Math.sin((t - 0.5) * Math.PI) * 0.14,
      pressure: Math.sin(t * Math.PI) ** 0.65,
      tiltX: (t - 0.5) * 40,
      tiltY: 22.5,
      rotation: t * 180,
      time: t * 500
    };
  });
}

function toSamples(points: readonly PreviewPoint[], configuration: PreviewConfiguration): Sample[] {
  return points.map((point) => ({
    ...point,
    x: (point.x * configuration.width) / configuration.dpr,
    y: (point.y * configuration.height) / configuration.dpr
  }));
}

/**
 * Real premultiplied document layers expose pickup, all-layer sampling, filters and history restoration. A brush that
 * erases (`previewErases`) erases from a mid-tone wash over a light checkerboard, so the erased shape shows whatever
 * the paper's color.
 */
function previewLayers(
  configuration: PreviewConfiguration,
  id: number,
  brush: ReturnType<typeof preparePreview>['brush']
) {
  // One pixel past the edge: a sample of a broken number of document pixels would show the ground through its last ones.
  const width = Math.ceil(configuration.width / configuration.dpr) + 1;
  const height = Math.ceil(configuration.height / configuration.dpr) + 1;
  const { background } = configuration;
  const prefix = `preview-${id}`;
  const layerFrom = (pixels: Uint8Array, name: string): Layer => {
    const tiles: Layer['tiles'] = new Map();
    for (let ty = 0; ty * TILE_SIZE < height; ty++) {
      for (let tx = 0; tx * TILE_SIZE < width; tx++) {
        const tile = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
        for (let y = 0; y < Math.min(TILE_SIZE, height - ty * TILE_SIZE); y++) {
          const offset = ((ty * TILE_SIZE + y) * width + tx * TILE_SIZE) * 4;
          tile.set(
            pixels.subarray(offset, offset + Math.min(TILE_SIZE, width - tx * TILE_SIZE) * 4),
            y * TILE_SIZE * 4
          );
        }
        tiles.set(`${tx},${ty}`, tile);
      }
    }
    return { id: `${prefix}-${name}`, name, opacity: 1, visible: true, blend: 'normal', tiles };
  };
  const blank = () => new Uint8Array(width * height * 4);
  const solid = blank();
  const rgb = [1, 3, 5].map((offset) => parseInt(background.slice(offset, offset + 2), 16));
  for (let i = 0; i < solid.length; i += 4) {
    solid.set([...rgb, 255], i);
  }
  const paper = layerFrom(solid, 'background');
  const tool = configuration.kind === 'abr' ? configuration.input.values.tool : abrTool(brush);
  if (previewErases(brush, tool)) {
    // A light checkerboard under a mid-tone wash: what the stroke erases shows as transparency on any paper.
    const checker = blank();
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const value = (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? 250 : 222;
        checker.set([value, value, value, 255], (y * width + x) * 4);
      }
    }
    const wash = blank();
    const tone = rgb.map((channel, index) => Math.round(channel * 0.3 + washTone[index]! * 0.7));
    for (let i = 0; i < wash.length; i += 4) {
      wash.set([...tone, 255], i);
    }
    const layer = layerFrom(tool?.eraseToHistory ? blank() : wash, 'paint');
    const historySource = { ...layer, tiles: layerFrom(wash, 'history').tiles };
    return { layers: [layerFrom(checker, 'checker'), layer], layer, historySource };
  }

  let layer: Layer;
  const layers = [paper];
  if (tool && ['MixB', 'SmTl', 'ShTl', 'BlTl'].includes(tool.type)) {
    // These tools work on the paint that is there: over nothing most of them show nothing.
    if (configuration.kind === 'abr') {
      const fixture = retouchFixture(width, height, 1);
      layers.push(layerFrom(fixture.below, 'below'));
      layer = layerFrom(fixture.layer, 'paint');
    } else {
      layer = layerFrom(barsFixture(width, height, rgb), 'paint');
    }
  } else {
    layer = { id: `${prefix}-paint`, name: 'Stroke', opacity: 1, visible: true, blend: 'normal', tiles: new Map() };
  }
  layers.push(layer);
  return { layers, layer, historySource: undefined };
}

/** The mid-tone, as RGB, that an erasing preview's paint is mostly made of; see `previewLayers`. */
const washTone = [120, 132, 146];

/**
 * Whether the previewed brush erases: Paint's eraser, a Photoshop Eraser Tool preset (`tool`), or any ABR brush in
 * the Clear mode, as the eraser's version of a brush it erases with.
 */
export function previewErases(brush: ReturnType<typeof preparePreview>['brush'], tool: { type: string } | undefined) {
  const settings = brush.engine?.settings as { blendMode?: unknown } | undefined;
  return brush.tool === 'eraser' || tool?.type === 'ErTl' || settings?.blendMode === 'Cler';
}
