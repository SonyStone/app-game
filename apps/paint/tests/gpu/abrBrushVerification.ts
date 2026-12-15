import { brushToFormValues } from '@app-game/abr-brush/form';
import { createBrushResources, type BrushResource } from '@app-game/abr-paint/resources';
import { percent, pixels } from '@app-game/abr-parser';
import { defaultBrush, type Sample } from '@app-game/paint-core/brush';
import { abrBrush } from '@app-game/paint-core/composition/abrBrushEngine';
import { createResourceSession } from '@app-game/paint-core/testing/composition/resourceSession';
import { createDocument } from '@app-game/paint-core/document';
import { createPaintRenderer } from '@app-game/paint-core/gpu/renderer';
import { createPaintRendererForVerification } from '@app-game/paint-core/testing/gpu/rendererVerification';
import { createRawProcessor } from '@app-game/paint-core/strokeProcessors';
import { unpackTile } from '@app-game/paint-core/tilePixels';
import { verifyAbrEraser } from './abrEraserVerification';
import { verifyAbrFilter } from './abrFilterVerification';
import { verifyAbrMixer } from './abrMixerVerification';
import { verifyAbrPencil } from './abrPencilVerification';
import { verifyAbrSmudge } from './abrSmudgeVerification';
import { verifyCanvasPickup } from './canvasPickupVerification';
import { verifySamplingScratch } from './samplingScratchVerification';

/** Runs against the real GPU in an isolated document. Eviction must preserve every ABR accumulator. */
export async function verifyAbrBrush(
  report: (message: string) => void,
  paintbrushMaskOnly = false,
  onlyAccumulation = paintbrushMaskOnly,
  tipKind: 'computedBrush' | 'sampledBrush' = 'computedBrush',
  secondaryTipKind: 'sampledBrush' | 'computedBrush' = 'sampledBrush',
  size = 80,
  options: { dualBrush?: boolean; progress?: boolean; zoom?: number; lod?: number; adaptiveQuality?: boolean } = {}
) {
  const points: Sample[] = Array.from({ length: 45 }, (_, i) => ({
    // Progress batches also cross zero to exercise full-plan origins in negative tiles.
    x: (options.progress ? -60 : 60) + (i < 23 ? i : 45 - i) * 28,
    y: (options.progress ? 0 : 200) + Math.sin(i / 4) * 20,
    pressure: 0.3 + (0.7 * (i % 7)) / 6,
    time: i * 12,
    tiltX: i,
    tiltY: 10,
    rotation: i * 2
  }));
  const values = brushToFormValues({
    id: 'gpu',
    name: 'GPU regression',
    preset: {
      kind: 'brush',
      sourceId: 'fixture',
      ...{},
      tip: { kind: 'sampled', diameter: pixels(80), spacing: percent(15) }
    },
    resources: [],
    source: { format: 'abr-codec/v1' as const, bytes: new Uint8Array() }
  });
  values.tipKind = tipKind;
  values.useShapeDynamics = true;
  values.shapeDynamics.angleJitter = 30;
  values.useColorDynamics = !paintbrushMaskOnly;
  values.colorDynamics.applyPerTip = true;
  values.colorDynamics.hueJitter = 30;
  values.useTransfer = true;
  values.transfer.opacityControl = 2;
  values.useTexture = true;
  values.texture.eachTip = true;
  values.texture.depth = 50;
  values.texture.mode = 'Mltp';
  values.useDualBrush = options.dualBrush ?? true;
  values.dualBrush.diameter = 48;
  values.dualBrush.tipId = secondaryTipKind === 'sampledBrush' ? 'dual' : '';
  if (secondaryTipKind === 'computedBrush') Object.assign(values.dualBrush, { hardness: 40, angle: 31, roundness: 35 });
  values.dualBrush.mode = 'Mltp';
  const textures: BrushResource[] = ['tip', 'pattern', 'dual'].map((id, n) => ({
    id,
    width: 8,
    height: 8,
    format: 'r8unorm',
    pixels: Uint8Array.from({ length: 64 }, (_, i) => (n === 1 ? (i % 2 ? 255 : 150) : 255))
  }));
  const run = async (capacity: number, batch: number, withPreview: boolean, batchSampledMasks = true) => {
    const document = createDocument();
    const resources = createBrushResources();
    textures.forEach((resource) => resources.put(resource));
    const errors: string[] = [];
    const renderer = await createPaintRendererForVerification(new OffscreenCanvas(800, 400), (error) => errors.push(error), {
      cacheTiles: capacity,
      batchSampledMasks,
      onPaintProgress: options.progress ? async () => {} : undefined
    });
    try {
      const brush = {
        ...defaultBrush(),
        color: '#b73a34',
        flow: 0.6,
        opacity: 0.7,
        size,
        mixing: 'classic' as const
      };
      let endpoint = points[0]!;
      const stroke = createResourceSession(resources, (resources) =>
        abrBrush.engine({
          brush,
          adaptiveQuality: options.adaptiveQuality,
          lod: options.lod,
          view: { zoom: options.zoom ?? 1, angle: 0, mirrored: false },
          layer: document.active,
          resources,
          renderer,
          processor: {
            ...createRawProcessor(),
            preview: () => [{ ...endpoint, x: endpoint.x + 14, y: endpoint.y + 10 }]
          },
          settings: { seed: 12345, tipId: 'tip', patternId: 'pattern', dualId: 'dual', values }
        })
      );
      for (let i = 0; i < points.length; i += batch) {
        endpoint = points[Math.min(points.length - 1, i + batch - 1)]!;
        await stroke.add(points.slice(i, i + batch));
        if (withPreview) {
          stroke.preview(true);
          await renderer.render(
            document.layers,
            { x: 400, y: 200, zoom: options.zoom ?? 1, angle: 0, mirrored: false },
            { width: 800, height: 400 },
            1
          );
          stroke.preview(false);
        }
      }
      const changes = await stroke.finish();
      await renderer.submitted();
      if (errors.length) throw new Error(errors.join('\n'));
      return new Map(changes.filter((change) => change.after).map((change) => [change.key, unpackTile(change.after!)]));
    } finally {
      renderer.destroy();
    }
  };
  for (const mode of ['Mltp', 'hardMix']) {
    values.dualBrush.mode = mode;
    const reference = await run(64, 1, false, false),
      evicted = await run(1, 1, true),
      batched = await run(64, 9, false);
    if (!reference.size) throw new Error('ABR stroke produced no tiles.');
    if (evicted.size !== batched.size || reference.size !== batched.size) {
      throw new Error(
        `ABR ${secondaryTipKind} ${mode} tile count mismatch: ref=${reference.size} evicted=${evicted.size} batched=${batched.size}.`
      );
    }

    // Eviction, preview presentation, and input batching must be byte-for-byte identical.
    let colored = 0;
    let maxRefDiff = 0;
    let worstInfo = '';
    let refAbsSum = 0;
    let refSignedSum = 0;
    let outlierBytes = 0;
    let paintedBytes = 0;
    const outlierThreshold = mode === 'hardMix' ? 8 : 4;
    for (const [key, pixels] of batched) {
      const evictedPixels = evicted.get(key);
      if (!evictedPixels || evictedPixels.length !== pixels.length || pixels.some((value, i) => value !== evictedPixels[i])) {
        const i = pixels.findIndex((value, i) => value !== evictedPixels?.[i]);
        throw new Error(
          `ABR ${secondaryTipKind} ${mode} tile ${key} changed with eviction/preview; byte ${i}: ${pixels[i]} -> ${evictedPixels?.[i]}.`
        );
      }

      // The single-pass compute path uses a deterministic spatial dither keyed by document pixel and stamp index
      // plus f32 polygon edge evaluation, while the unbatched reference advances a sequential dither cursor on CPU
      // f64 row plans. Independent dither phases stay unbiased (MAE < 0.4/255, bias < 0.05/255), with rare single
      // edge pixels differing where f32/f64 cross an exact integer boundary.
      const refPixels = reference.get(key);
      if (!refPixels || refPixels.length !== pixels.length) {
        throw new Error(`ABR ${secondaryTipKind} ${mode} missing reference tile ${key}.`);
      }

      for (let i = 0; i < pixels.length; i++) {
        const signed = pixels[i]! - refPixels[i]!;
        const diff = Math.abs(signed);
        if (diff > maxRefDiff) {
          maxRefDiff = diff;
          const p = i >> 2;
          worstInfo = `tile=${key} (${p & 255},${p >> 8}) ch=${i & 3} ref=${refPixels[i]} batched=${pixels[i]}`;
        }

        if (pixels[i]! > 0 || refPixels[i]! > 0) {
          refAbsSum += diff;
          refSignedSum += signed;
          paintedBytes++;
          if (diff > outlierThreshold) {
            outlierBytes++;
          }
        }
      }

      colored += pixels.filter((value, i) => i % 4 === 3 && value > 0).length;
    }

    const mae = paintedBytes ? refAbsSum / paintedBytes : 0;
    const bias = paintedBytes ? Math.abs(refSignedSum / paintedBytes) : 0;
    const outlierRate = paintedBytes ? outlierBytes / paintedBytes : 0;
    if (maxRefDiff > 16 || mae > 0.4 || bias > 0.05 || outlierRate > 0.001) {
      throw new Error(
        `ABR ${secondaryTipKind} ${mode} diverged from unbatched reference: maxDiff=${maxRefDiff}/255 mae=${mae.toFixed(3)} bias=${bias.toFixed(3)} outliers=${outlierBytes}/${paintedBytes} [${worstInfo}].`
      );
    }

    if (colored < 100) throw new Error('ABR primary/dual/texture combination did not leave visible ink.');
    report(
      `ABR GPU ${mode}: ${batched.size} tiles, ${colored} painted pixels; eviction and batching are byte-identical (vs ref maxDiff=${maxRefDiff}, mae=${mae.toFixed(3)}, bias=${bias.toFixed(3)}).`
    );
  }
  if (onlyAccumulation) return;
  await verifyPressureFade(report);
  await verifyAbrEraser(report);
  await verifyCanvasPickup(report);
  await verifyAbrSmudge(report);
  await verifySamplingScratch(report);
  await verifyAbrMixer(report);
  await verifyAbrFilter(report);
  await verifyAbrPencil(report);
}

/**
 * Pressure-controlled opacity under Dual Hard Mix, as Photoshop composes it: the primary mask accumulates up to each
 * dab's pressure opacity, then Hard Mix (4p + 3s - 765) with a solid secondary multiplies it by four without a
 * re-cap. The stroke stays saturated until pressure drops below about a quarter, then fades; tool opacity still caps
 * it. Photoshop evidence: photoshop-analysis `rust-reference/src/dual.rs` and its byte-exact Dual Hard Mix captures.
 */
async function verifyPressureFade(report: (message: string) => void) {
  const values = brushToFormValues({
    id: 'fade',
    name: 'Pressure fade',
    preset: {
      kind: 'brush',
      sourceId: 'fixture',
      ...{},
      tip: { kind: 'computed', diameter: pixels(16), spacing: percent(10) }
    },
    resources: [],
    source: { format: 'abr-codec/v1' as const, bytes: new Uint8Array() }
  });
  values.useTransfer = true;
  values.transfer.opacityControl = 2;
  values.useDualBrush = true;
  values.dualBrush.mode = 'hardMix';
  values.dualBrush.diameter = 16;
  values.dualBrush.spacing = 10;
  const resource: BrushResource = {
    id: 'solid',
    width: 8,
    height: 8,
    format: 'r8unorm',
    pixels: new Uint8Array(64).fill(255)
  };
  // A gray sampled tip catches the real Charcoal failure: a white test tip cannot
  // distinguish raw tablet opacity from opacity multiplied by the tip's coverage.
  const grayTip: BrushResource = { ...resource, id: 'gray', pixels: new Uint8Array(64).fill(64) };
  const resources = createBrushResources();
  resources.put(resource);
  resources.put(grayTip);
  const errors: string[] = [];
  const renderer = await createPaintRenderer(new OffscreenCanvas(256, 256), (error) => errors.push(error));
  try {
    for (const tip of [resource, grayTip])
      for (const opacity of [1, 0.25]) {
        renderer.reset();
        const document = createDocument();
        const brush = { ...defaultBrush(), size: 16, flow: 1, opacity, color: '#000000', mixing: 'classic' as const };
        const stroke = createResourceSession(resources, (resources) =>
          abrBrush.engine({
            brush,
            layer: document.active,
            resources,
            renderer,
            processor: createRawProcessor(),
            settings: { seed: 1, tipId: tip.id, dualId: resource.id, values }
          })
        );
        await stroke.add(
          Array.from({ length: 101 }, (_, i) => ({
            x: 28 + i * 2,
            y: 128,
            time: i * 8,
            pressure: 1 - i / 100
          }))
        );
        const changes = await stroke.finish();
        await renderer.submitted();
        const tile = changes.find((change) => change.key === '0,0')?.after;
        if (!tile) throw new Error('Pressure fade produced no tile.');
        const pixels = unpackTile(tile);
        const alphaAt = (x: number) => pixels[(128 * 256 + x) * 4 + 3]!;
        const head = alphaAt(48),
          middle = alphaAt(128),
          tail = alphaAt(218);
        if (head < opacity * 255 * 0.85)
          throw new Error(`Hard Mix incorrectly capped ${tip.id} tip density at ${head} for tool opacity ${opacity}.`);
        if (middle < opacity * 255 * 0.85 || tail > middle * 0.5)
          throw new Error(`Dual Hard Mix lost Photoshop's saturated pressure fade at opacity ${opacity}: ${head}, ${middle}, ${tail}`);
        if (pixels.some((value, i) => i % 4 === 3 && value > Math.ceil(opacity * 255)))
          throw new Error(`Dual Hard Mix exceeded tool opacity ${opacity}.`);
        report(`ABR Hard Mix ${tip.id} tip opacity ${opacity}: head/middle/tail alpha ${head}/${middle}/${tail}.`);
      }
    if (errors.length) throw new Error(errors.join('\n'));
  } finally {
    renderer.destroy();
  }
}
