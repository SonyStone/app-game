import type { commandBatch } from '@app-game/paint-gpu/commandBatch';
import { blendModes, fillShapesBlend, isBasicBlend } from '@app-game/paint-gpu/blendModes';
import { blendFragment, createDissolveNoise } from '@app-game/paint-gpu/layerBlend';
import { d, type TgpuRoot } from 'typegpu';
import { blendHow, type BlendHow } from '../blendMath';
import type { ColorTable } from '../colorTable';
import type { Point } from '../camera';
import type { Layer } from '../document';
import type { EffectCoat } from '../layerEffects';
import type { LayerMask } from '../layerMask';
import { stackItems, walkStack } from '../layerStack';
import { isFlatStack, shownMask, type CompositeGroup, type ShownLayer } from '../layerTree';
import type { DirtyRegion as Region } from './dirtyRegion';
import type { createFrameLayerDraw } from './frameLayerDraw';
import * as shader from './shaders';
import { compositionFormat, type ViewTexture, type ViewTextures } from './targetView';
import { clearAttachment } from './tileTextures';

type Frame = ReturnType<typeof commandBatch>;
type LayerSources = ReturnType<ReturnType<typeof createFrameLayerDraw>>;
type CompositionScope = ReturnType<ViewTextures['compositionPool']['open']>;

/** What the passes of one frame's stack share. */
type Composition = {
  frame: Frame;
  view: ViewTextures;
  pool: CompositionScope;
  region: Region;
  sources: LayerSources;
  /** 1 to blend in linear light, else 0. */
  linear: number;
  placement: PixelPlacement;
};

/** A composition with a settings buffer for every pass: they all run in one submission, so none may be shared. */
type Passes = Composition & { slot: () => number };

/** Where the view's backing pixels lie on the drawing: a pixel's place is `origin + x * stepX + y * stepY`. */
export type PixelPlacement = { origin: Point; stepX: Point; stepY: Point };

/** Composites layer, mask and folder textures inside the damaged viewport region. */
export function createFrameLayerStack(root: TgpuRoot, stats: { folderLevels: number; scratchTextures: number }) {
  const pipelines = {
    composite: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.compositeFragment,
      targets: { format: compositionFormat }
    }),
    clear: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.clearFragment,
      targets: { format: compositionFormat }
    }),
    fade: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.fadeFragment,
      targets: { format: compositionFormat }
    }),
    maskedComposite: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.maskedCompositeFragment,
      targets: { format: compositionFormat }
    }),
    maskedFade: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.maskedFadeFragment,
      targets: { format: compositionFormat }
    }),
    /** A masked clipping base into the 8-bit `clip` texture. */
    maskApply8: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.maskApplyFragment,
      targets: { format: 'rgba8unorm' }
    }),
    /** A masked folder's coverage into a composition texture. */
    maskApply16: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: shader.maskApplyFragment,
      targets: { format: compositionFormat }
    })
  };
  let extended: ReturnType<typeof createExtendedBlend> | undefined;
  /** The mode and strength of `layer`, and its colors when it is an adjustment. */
  const howOf = (layer: Layer) => ({ ...blendHow(layer), adjustment: layer.adjustment });

  return {
    destroy: () => extended?.destroy(),

    /** Initializes the first stack texture. Later passes read it only inside the damage clip. */
    clear(frame: Frame, image: ViewTexture, region: Region, full: boolean) {
      if (full) {
        clearAttachment(frame.encoder(), image.render);
      } else {
        const pass = frame.encoder().beginRenderPass({
          colorAttachments: [{ view: image.render, loadOp: 'load', storeOp: 'store' }]
        });
        pass.setScissorRect(region.x, region.y, region.width, region.height);
        pipelines.clear.with(pass).draw(3);
        pass.end();
      }
    },

    /**
     * Composites `layers` onto `image` and returns the texture holding the result in the damage region. With `memory`,
     * its image takes the place of the lowest `from` layers, and that of the lowest `keep` layers goes into it.
     */
    async compose(
      composition: Composition,
      image: ViewTexture,
      layers: readonly ShownLayer[],
      memory?: { from: number; keep: number | undefined }
    ) {
      extended?.keepTables(layers);
      const { frame, view, pool, region, sources } = composition;
      let next = 0;
      const passes: Passes = { ...composition, slot: () => next++ };
      const part = (image: ViewTexture, part: readonly ShownLayer[]) =>
        isFlatStack(part) ? composeFlat(passes, image, part) : composeFolders(passes, image, part);

      if (memory?.from) {
        layers.slice(0, memory.from).forEach(sources.touch);
        copyRegion(frame, view.below(), image, region);
      }

      if (memory?.keep) {
        image = await part(image, layers.slice(memory.from, memory.keep));
        copyRegion(frame, image, view.below(), region);
      }

      const result = await part(image, layers.slice(memory?.keep ?? memory?.from ?? 0));
      stats.scratchTextures = Math.max(0, pool.peak() - 2);
      return result;
    },

    copyRegion
  };

  /**
   * Binds the pass that blends `source` onto `base` as `how` says, with the frame's `slot`-th settings: `composite` for
   * the first four modes, whose Fill is one more opacity, `blendFragment` for the others. `mask` is a mask already
   * drawn. `how.flat` paints that color instead of `source`, and `how.solid` takes `source` as opaque.
   */
  function bindBlend(
    view: ViewTextures,
    slot: number,
    textures: { base: ViewTexture; source: ViewTexture; clip: ViewTexture; mask?: ViewTexture },
    how: BlendHow & { adjustment?: ColorTable; flat?: EffectCoat['effect']['color']; solid?: boolean },
    { clipped, within, inverted }: { clipped: boolean; within?: boolean; inverted: boolean },
    linear: number,
    { origin, stepX, stepY }: PixelPlacement
  ) {
    const mode = blendModes.indexOf(how.mode);
    const flags = (clipped ? 1 : 0) + (inverted ? 2 : 0);
    const { base, source, clip, mask } = textures;
    const { adjustment } = how;
    if (!isBasicBlend(mode) || adjustment || within || how.flat || how.solid) {
      const { pipeline, noise, table } = (extended ??= createExtendedBlend(root));
      const alphaFills = how.alphaFills && fillShapesBlend(how.mode);
      const bound = view.bindBlend(slot, { base, source, clip, mask: mask ?? clip, table: table(adjustment) }, noise);
      bound.settings.write({
        opacity: how.opacity,
        mode,
        flags:
          flags +
          (mask ? 4 : 0) +
          (alphaFills ? 8 : 0) +
          (adjustment ? 16 : 0) +
          (adjustment?.cube ? 32 : 0) +
          (within ? 64 : 0) +
          (how.flat ? 128 : 0) +
          (how.solid ? 256 : 0),
        linear,
        origin: d.vec2f(origin.x, origin.y),
        stepX: d.vec2f(stepX.x, stepX.y),
        stepY: d.vec2f(stepY.x, stepY.y),
        fill: how.fill,
        color: how.flat ? d.vec3f(how.flat[0] / 255, how.flat[1] / 255, how.flat[2] / 255) : d.vec3f()
      });
      return pipeline.with(bound.binding);
    }

    const settings = d.vec4f(how.opacity * how.fill, mode, flags, linear);
    if (mask) {
      const bound = view.bindMasked(slot, 'composite', { base, source, clip, mask });
      bound.settings.write(settings);
      return pipelines.maskedComposite.with(bound.binding);
    }

    // Each composited layer owns a settings slot, so every composite pass can share the frame encoder.
    const bound = view.bindComposite(slot, base, source, clip);
    bound.settings.write(settings);
    return pipelines.composite.with(bound.binding);
  }

  /**
   * Composites a flat stack (`isFlatStack`): each layer is drawn into `view.layer`, then blended over the result in
   * two pooled textures. Returns the texture holding the result.
   */
  async function composeFlat(
    { frame, view, pool, region, sources, linear, placement, slot }: Passes,
    read: ViewTexture,
    layers: readonly ShownLayer[]
  ): Promise<ViewTexture> {
    const { drawLayer, drawMask } = sources;
    /**
     * The clipping base for clipped layers that follow: none before the first unclipped layer, hidden when the
     * base is not drawn, so its clipped layers are not either, and ready once its pixels are in `view.clip`.
     */
    let clipBase: 'none' | 'hidden' | 'ready' = 'none';
    for (const [index, layer] of layers.entries()) {
      // A clipped layer without a base below it is drawn as an ordinary layer.
      const clipped = !!layer.clipping && clipBase !== 'none';
      if (clipped && clipBase === 'hidden') {
        continue;
      }

      if (!layer.visible || layer.opacity <= 0) {
        if (!clipped) {
          clipBase = 'hidden';
        }

        continue;
      }

      if (!layer.adjustment && !(await drawLayer(layer))) {
        if (!clipped) {
          clipBase = 'hidden';
        }

        continue;
      }

      const mask = shownMask(layer);
      const maskTexture = mask && (await drawMask(mask));
      if (!clipped) {
        clipBase = layer.adjustment ? 'hidden' : 'ready';
        if (layers[index + 1]?.clipping && !layer.adjustment) {
          // Layers clipped to a masked base see its masked shape.
          if (mask) {
            applyMask(frame, view, slot(), view.entries.layer, maskTexture!, view.entries.clip, mask, region);
          } else {
            copyRegion(frame, view.entries.layer, view.entries.clip, region);
          }
        }
      }

      const write = pool.take();
      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [{ view: write.render, loadOp: 'clear', storeOp: 'store' }]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      bindBlend(
        view,
        slot(),
        { base: read, source: view.entries.layer, clip: view.entries.clip, mask: maskTexture },
        howOf(layer),
        { clipped, inverted: !!mask?.inverted },
        linear,
        placement
      )
        .with(pass)
        .draw(3);
      pass.end();
      pool.release(read);
      read = write;
    }

    return read;
  }

  /**
   * Writes `source` scaled by the coverage of `mask`, drawn into `maskTexture`, into `target` in `region`, with the
   * frame's `slot`-th settings: the masked shape of a clipping base, or of a folder's coverage.
   */
  function applyMask(
    frame: Frame,
    view: ViewTextures,
    slot: number,
    source: ViewTexture,
    maskTexture: ViewTexture,
    target: ViewTexture,
    mask: LayerMask,
    region: Region
  ) {
    const bound = view.bindMasked(slot, 'apply', { source, mask: maskTexture });
    bound.settings.write(d.vec4f(0, 0, mask.inverted ? 1 : 0, 0));
    const pass = frame.encoder().beginRenderPass({
      colorAttachments: [{ view: target.render, loadOp: 'load', storeOp: 'store' }]
    });
    pass.setScissorRect(region.x, region.y, region.width, region.height);
    (target === view.entries.clip ? pipelines.maskApply8 : pipelines.maskApply16)
      .with(pass)
      .with(bound.binding)
      .draw(3);
    pass.end();
  }

  /**
   * Composites a stack with folders that composite on their own, following `walkStack` as the CPU compositor
   * (`composeStack`) does. Each level holds its current texture and may keep a folder's coverage for clipped layers.
   * A blend borrows a destination from the graph's pool and returns its old base after encoding the read.
   */
  async function composeFolders(
    { frame, view, pool, region, sources, linear, placement, slot }: Passes,
    image: ViewTexture,
    layers: readonly ShownLayer[]
  ): Promise<ViewTexture> {
    const { drawLayer, drawMask } = sources;
    /** Each level's result so far, and the folder coverage it keeps for clipped layers right above that folder. */
    const levels: { image: ViewTexture; kept?: ViewTexture }[] = [{ image }];
    /** Draws `pipeline`'s pass into a new texture. */
    const drawn = (pipeline: ReturnType<typeof bindBlend>) => {
      const target = pool.take();
      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [{ view: target.render, loadOp: 'clear', storeOp: 'store' }]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      pipeline.with(pass).draw(3);
      pass.end();
      return target;
    };
    /** Draws `bind`'s pass, which reads the top level's result, into a new texture that becomes the result. */
    const replaceTop = (bind: (base: ViewTexture) => ReturnType<typeof bindBlend>) => {
      const level = levels.at(-1)!;
      const target = drawn(bind(level.image));
      pool.release(level.image);
      level.image = target;
    };
    /**
     * Composites `source` onto the top level's result as `how` says, clipped by `clip` when given and scaled by a mask
     * drawn into `mask`. `within` is the shape rule of a clipping base that blends with its clipped layers.
     */
    const blendOnto = (
      source: ViewTexture,
      how: Parameters<typeof bindBlend>[3],
      clip?: ViewTexture,
      mask?: ViewTexture,
      inverted = false,
      within = false
    ) =>
      replaceTop((base) =>
        bindBlend(
          view,
          slot(),
          { base, source, clip: clip ?? view.entries.clip, mask },
          how,
          { clipped: !!clip, within, inverted },
          linear,
          placement
        )
      );
    /** Fades the top level's result towards `source` by `opacity`, times a mask drawn into `mask` when given. */
    const fadeOnto = (source: ViewTexture, opacity: number, mask: ViewTexture | undefined, inverted: boolean) =>
      replaceTop((base) => {
        const bound = mask
          ? view.bindMasked(slot(), 'fade', { base, source, mask })
          : view.bindComposite(slot(), base, source, view.entries.clip, true);
        bound.settings.write(d.vec4f(opacity, 0, inverted ? 1 : 0, linear));
        return (mask ? pipelines.maskedFade : pipelines.fade).with(bound.binding);
      });
    /** `image` scaled by `mask`, drawn into `masked`, in a texture of its own; `image` is released. */
    const maskedCopy = (image: ViewTexture, masked: ViewTexture, mask: LayerMask) => {
      const target = pool.take();
      applyMask(frame, view, slot(), image, masked, target, mask, region);
      pool.release(image);
      return target;
    };
    /** Interpolates `from` towards `to` by `amount` times the alpha of `shape` or the coverage drawn into `mask`. */
    const mixed = (
      from: ViewTexture,
      to: ViewTexture,
      amount: number,
      { shape, mask }: { shape?: ViewTexture; mask?: ViewTexture } = {}
    ) => {
      const factor = shape ?? mask;
      const bound = factor
        ? view.bindMasked(slot(), 'fade', { base: from, source: to, mask: factor })
        : view.bindComposite(slot(), from, to, view.entries.clip, true);
      bound.settings.write(d.vec4f(amount, shape ? 1 : 0, 0, linear));
      return drawn((factor ? pipelines.maskedFade : pipelines.fade).with(bound.binding));
    };
    /**
     * Composites `content`, what `group` composites to on its own, onto the top level's result with the effects of
     * `coats`, in the steps of `styledPixels` of `layerStack`.
     */
    const styleOnto = async (
      content: ViewTexture,
      group: CompositeGroup,
      coats: readonly EffectCoat[],
      clip: ViewTexture | undefined,
      within: boolean
    ) => {
      const level = levels.at(-1)!;
      const base = level.image;
      const blended = (image: ViewTexture, how: Parameters<typeof bindBlend>[3], mask?: ViewTexture) =>
        drawn(
          bindBlend(
            view,
            slot(),
            { base: image, source: content, clip: (within && clip) || view.entries.clip, mask },
            how,
            { clipped: within, within, inverted: false },
            linear,
            placement
          )
        );
      /** `image` with `coat` painted onto it, in its place; `under` is what the coats that replace blend with. */
      const paint = async (image: ViewTexture, under: ViewTexture, { effect, replaces, coverage }: EffectCoat) => {
        const mask = await drawMask(coverage);
        const how = { mode: effect.blend, opacity: 1, fill: effect.opacity, alphaFills: true, flat: effect.color };
        let result: ViewTexture;
        if (replaces) {
          const stroke = blended(under, how);
          result = mixed(image, stroke, 1, { mask });
          pool.release(stroke);
        } else {
          result = blended(image, how, mask);
        }

        release(image);
        return result;
      };
      /** Gives back a texture made here; the level still needs `base`. */
      const release = (image: ViewTexture) => {
        if (image !== base) {
          pool.release(image);
        }
      };
      let under = base;
      let outside = base;
      for (const coat of coats) {
        if (coat.stage === 'outside') {
          outside = await paint(outside, base, coat);
          under = coat.showsThrough ? await paint(under, base, coat) : under;
        }
      }

      const { mode, fill } = blendHow(group);
      let inside = blended(under, { mode, fill, opacity: 1, solid: true });
      for (const coat of coats) {
        if (coat.stage === 'inside') {
          inside = await paint(inside, under, coat);
        }
      }

      let result = mixed(outside, inside, 1, { shape: content });
      for (const image of [outside, inside, under]) {
        release(image);
      }

      for (const coat of coats) {
        if (coat.stage === 'top') {
          result = await paint(result, base, coat);
        }
      }

      level.image = mixed(base, result, group.opacity, { shape: within ? undefined : clip });
      pool.release(result);
      pool.release(base);
    };
    const dropKept = (level: (typeof levels)[number]) => {
      if (level.kept) {
        pool.release(level.kept);
        level.kept = undefined;
      }
    };

    await walkStack(stackItems(layers), {
      async layer(layer, clip, base) {
        const level = levels.at(-1)!;
        if (!clip) {
          dropKept(level);
        }

        if (!layer.adjustment && !(await drawLayer(layer))) {
          return false;
        }

        const mask = shownMask(layer);
        const masked = mask && (await drawMask(mask));
        if (!clip && base) {
          // Layers clipped to a masked base see its masked shape.
          if (mask) {
            applyMask(frame, view, slot(), view.entries.layer, masked!, view.entries.clip, mask, region);
          } else {
            copyRegion(frame, view.entries.layer, view.entries.clip, region);
          }
        }

        const clipTexture = clip && (clip.type === 'group' ? level.kept! : view.entries.clip);
        blendOnto(view.entries.layer, howOf(layer), clipTexture, masked, mask?.inverted, !!clip && !!layer.group?.clipRun);
        return true;
      },
      enter(_group, mode, clipped) {
        const level = levels.at(-1)!;
        if (!clipped) {
          dropKept(level);
        }

        const image = pool.take();
        if (mode === 'fade') {
          copyRegion(frame, level.image, image, region);
        } else {
          const pass = frame.encoder().beginRenderPass({
            colorAttachments: [{ view: image.render, loadOp: 'load', storeOp: 'store' }]
          });
          pass.setScissorRect(region.x, region.y, region.width, region.height);
          pipelines.clear.with(pass).draw(3);
          pass.end();
        }

        levels.push({ image });
        stats.folderLevels = Math.max(stats.folderLevels, levels.length - 1);
      },
      async leave(group, mode, drew, keep, clip) {
        const { image } = levels.pop()!;
        const mask = group.mask;
        // The folder's mask scales its composite, or how far its fade goes, and its coverage for clipped layers.
        const masked = mask && (drew || keep) ? await drawMask(mask) : undefined;
        const clipTexture = clip && (clip.type === 'group' ? levels.at(-1)!.kept! : view.entries.clip);
        const within = !!clip && !!group.parent?.clipRun;
        if (group.coats && mode === 'isolated') {
          const content = masked ? maskedCopy(image, masked, mask!) : image;
          await styleOnto(content, group, group.coats, clipTexture, within);
          if (keep) {
            levels.at(-1)!.kept = content;
          } else {
            pool.release(content);
          }

          return;
        }

        if (drew && mode === 'isolated') {
          blendOnto(image, blendHow(group), clipTexture, masked, mask?.inverted, within);
        } else if (drew && mode === 'fade') {
          fadeOnto(image, group.opacity, masked, !!mask?.inverted);
        }

        const level = levels.at(-1)!;
        if (keep) {
          level.kept = masked ? maskedCopy(image, masked, mask!) : image;
        } else {
          pool.release(image);
        }
      }
    });
    dropKept(levels[0]!);
    return levels[0]!.image;
  }

  /** Copies `region` of `from` into `to`, two textures of the same format and size. */
  function copyRegion(frame: Frame, from: ViewTexture, to: ViewTexture, region: Region) {
    frame
      .encoder()
      .copyTextureToTexture(
        { texture: root.unwrap(from.texture), origin: [region.x, region.y] },
        { texture: root.unwrap(to.texture), origin: [region.x, region.y] },
        [region.width, region.height]
      );
  }
}

/**
 * The pass of adjustments and of the modes past the first four, compiled when a drawing first uses one, with the
 * textures of the adjustments' tables.
 */
function createExtendedBlend(root: TgpuRoot) {
  /** One texture per table, which a layer keeps while it stays an adjustment; `undefined` names an unused one. */
  const tables = new Map<ColorTable | undefined, ReturnType<typeof tableTexture>>();
  const noise = createDissolveNoise(root);
  return {
    pipeline: root.createRenderPipeline({
      vertex: shader.fullscreenVertex,
      fragment: blendFragment,
      targets: { format: compositionFormat }
    }),
    noise,

    /** The texture of `adjustment`'s table, or any texture without one. */
    table(adjustment: ColorTable | undefined) {
      let entry = tables.get(adjustment);
      if (!entry) {
        entry = tableTexture(root, adjustment);
        tables.set(adjustment, entry);
      }

      return entry;
    },

    /** Destroys the textures of tables none of `layers` has; call before a frame uses any. */
    keepTables(layers: readonly Layer[]) {
      const used = new Set<ColorTable | undefined>(layers.map((layer) => layer.adjustment));
      for (const [table, { texture }] of tables) {
        if (table && !used.has(table)) {
          texture.destroy();
          tables.delete(table);
        }
      }
    },

    destroy() {
      noise.destroy();
      for (const { texture } of tables.values()) {
        texture.destroy();
      }
    }
  };
}

/** Lays out a table as `blendLayout.table` reads it: the cube's slices side by side over a row with the 256 grays. */
function tableTexture(root: TgpuRoot, table: ColorTable | undefined) {
  const side = table?.cube?.side ?? 0;
  const size: [number, number] = [Math.max(256, side * side), side + 1];
  const texture = root.createTexture({ size, format: 'rgba8unorm' }).$usage('sampled');
  const pixels = new Uint8Array(size[0] * size[1] * 4);
  if (table?.cube) {
    const { colors } = table.cube;
    for (let blue = 0; blue < side; blue++) {
      for (let green = 0; green < side; green++) {
        const from = (blue * side + green) * side * 4;
        pixels.set(colors.subarray(from, from + side * 4), (green * size[0] + blue * side) * 4);
      }
    }
  }

  if (table) {
    pixels.set(table.ramp, side * size[0] * 4);
  }

  root.device.queue.writeTexture({ texture: root.unwrap(texture) }, pixels, { bytesPerRow: size[0] * 4 }, size);
  return { texture, id: nextTable++ };
}

let nextTable = 0;
