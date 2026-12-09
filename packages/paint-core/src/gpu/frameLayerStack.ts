import type { commandBatch } from '@app-game/abr-paint/gpu/commandBatch';
import { d, type TgpuRoot } from 'typegpu';
import type { BlendMode, Layer } from '../document';
import type { LayerMask } from '../layerMask';
import { blendModes } from '../layerMerge';
import { stackItems, walkStack } from '../layerStack';
import { isFlatStack, shownMask, type ShownLayer } from '../layerTree';
import type { DirtyRegion as Region } from './dirtyRegion';
import * as shader from './shaders';
import { compositionFormat, type ViewTexture, type ViewTextures } from './targetView';
import { clearAttachment } from './tileTextures';

type Frame = ReturnType<typeof commandBatch>;
type DrawLayer = (layer: Layer) => Promise<boolean>;
type DrawMask = (mask: LayerMask) => Promise<ViewTexture>;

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

  return {
    /** Initializes the first stack texture. Later passes read it only inside the damage clip. */
    clear(frame: Frame, view: ViewTextures, region: Region, full: boolean) {
      if (full) {
        clearAttachment(frame.encoder(), view.aRender);
      } else {
        const pass = frame.encoder().beginRenderPass({
          colorAttachments: [{ view: view.aRender, loadOp: 'load', storeOp: 'store' }]
        });
        pass.setScissorRect(region.x, region.y, region.width, region.height);
        pipelines.clear.with(pass).draw(3);
        pass.end();
      }
    },

    /** Returns the texture holding the blended stack in the damage region. */
    compose(
      frame: Frame,
      view: ViewTextures,
      layers: readonly ShownLayer[],
      region: Region,
      drawLayer: DrawLayer,
      drawMask: DrawMask,
      linear: number
    ) {
      return isFlatStack(layers)
        ? composeFlat(frame, view, layers, region, drawLayer, drawMask, linear)
        : composeFolders(frame, view, layers, region, drawLayer, drawMask, linear);
    },

    copyRegion
  };

  /**
   * Composites a flat stack (`isFlatStack`): each layer is drawn into `view.layer`, then blended over the result in
   * `a`/`b`. Returns the texture holding the result.
   */
  async function composeFlat(
    frame: Frame,
    view: ViewTextures,
    layers: readonly ShownLayer[],
    region: Region,
    drawLayer: DrawLayer,
    drawMask: DrawMask,
    linear: number
  ): Promise<ViewTexture> {
    let read = view.a,
      write = view.b;
    let slot = 0;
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

      if (!(await drawLayer(layer))) {
        if (!clipped) {
          clipBase = 'hidden';
        }

        continue;
      }

      const mask = shownMask(layer);
      const maskTexture = mask && (await drawMask(mask));
      if (!clipped) {
        clipBase = 'ready';
        if (layers[index + 1]?.clipping) {
          // Layers clipped to a masked base see its masked shape.
          if (mask) {
            applyMask(frame, view, slot++, view.entries.layer, maskTexture!, view.entries.clip, mask, region);
          } else {
            copyRegion(frame, view.entries.layer, view.entries.clip, region);
          }
        }
      }

      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [{ view: write === view.a ? view.aRender : view.bRender, loadOp: 'clear', storeOp: 'store' }]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      if (mask) {
        const bound = view.bindMasked(slot++, 'composite', {
          base: read === view.a ? view.entries.a : view.entries.b,
          source: view.entries.layer,
          clip: view.entries.clip,
          mask: maskTexture!
        });
        bound.settings.write(
          d.vec4f(layer.opacity, blendModes.indexOf(layer.blend), (clipped ? 1 : 0) + (mask.inverted ? 2 : 0), linear)
        );
        pipelines.maskedComposite.with(pass).with(bound.binding).draw(3);
      } else {
        // Each composited layer owns a settings slot, so every composite pass can share the frame encoder.
        const composite = view.composite(slot++);
        composite.settings.write(d.vec4f(layer.opacity, blendModes.indexOf(layer.blend), clipped ? 1 : 0, linear));
        pipelines.composite
          .with(pass)
          .with(read === view.a ? composite.fromA : composite.fromB)
          .draw(3);
      }

      pass.end();
      [read, write] = [write, read];
    }

    return read === view.a ? view.entries.a : view.entries.b;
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
   * (`composeStack`) does. Every level is a composition texture of its own: `a` starts the root, cleared in the
   * region; a folder's level comes from the free textures, `b` first, then `view.scratch`. A composite writes into a
   * free texture and frees the one it read, so each live level holds one texture and the frame needs one more
   * than its deepest nesting, plus one for a folder whose coverage clipped layers use. Returns the result's texture.
   */
  async function composeFolders(
    frame: Frame,
    view: ViewTextures,
    layers: readonly ShownLayer[],
    region: Region,
    drawLayer: DrawLayer,
    drawMask: DrawMask,
    linear: number
  ): Promise<ViewTexture> {
    const free: ViewTexture[] = [view.entries.b];
    let scratch = 0;
    let slot = 0;
    const take = () => free.pop() ?? view.scratch(scratch++);
    const release = (texture: ViewTexture | undefined) => {
      if (texture) {
        free.push(texture);
      }
    };
    /** Each level's result so far, and the folder coverage it keeps for clipped layers right above that folder. */
    const levels: { image: ViewTexture; kept?: ViewTexture }[] = [{ image: view.entries.a }];
    /**
     * Writes the `fade`, or the composite, of `source` onto the top level's result, with `settings`; `clip` is the
     * clipping base a composite reads. With `masked`, a mask drawn into that texture scales the source, or the fade.
     */
    const blendOnto = (
      source: ViewTexture,
      clip: ViewTexture,
      settings: d.v4f,
      fade: boolean,
      masked?: ViewTexture
    ) => {
      const level = levels.at(-1)!;
      const target = take();
      const bound = masked
        ? view.bindMasked(slot++, fade ? 'fade' : 'composite', { base: level.image, source, clip, mask: masked })
        : view.bindComposite(slot++, level.image, source, clip, fade);
      bound.settings.write(settings);
      const pass = frame.encoder().beginRenderPass({
        colorAttachments: [{ view: target.render, loadOp: 'clear', storeOp: 'store' }]
      });
      pass.setScissorRect(region.x, region.y, region.width, region.height);
      const pipeline = masked
        ? fade
          ? pipelines.maskedFade
          : pipelines.maskedComposite
        : fade
          ? pipelines.fade
          : pipelines.composite;
      pipeline.with(pass).with(bound.binding).draw(3);
      pass.end();
      release(level.image);
      level.image = target;
    };
    /** `image` scaled by `mask`, drawn into `masked`, in a texture of its own; `image` is released. */
    const maskedCopy = (image: ViewTexture, masked: ViewTexture, mask: LayerMask) => {
      const target = take();
      applyMask(frame, view, slot++, image, masked, target, mask, region);
      release(image);
      return target;
    };
    const dropKept = (level: (typeof levels)[number]) => {
      release(level.kept);
      level.kept = undefined;
    };

    await walkStack(stackItems(layers), {
      async layer(layer, clip, base) {
        const level = levels.at(-1)!;
        if (!clip) {
          dropKept(level);
        }

        if (!(await drawLayer(layer))) {
          return false;
        }

        const mask = shownMask(layer);
        const masked = mask && (await drawMask(mask));
        if (!clip && base) {
          // Layers clipped to a masked base see its masked shape.
          if (mask) {
            applyMask(frame, view, slot++, view.entries.layer, masked!, view.entries.clip, mask, region);
          } else {
            copyRegion(frame, view.entries.layer, view.entries.clip, region);
          }
        }

        const clipTexture = clip?.type === 'group' ? level.kept! : view.entries.clip;
        const flags = (clip ? 1 : 0) + (mask?.inverted ? 2 : 0);
        blendOnto(
          view.entries.layer,
          clipTexture,
          d.vec4f(layer.opacity, blendModes.indexOf(layer.blend), flags, linear),
          false,
          masked
        );
        return true;
      },
      enter(_group, mode) {
        const level = levels.at(-1)!;
        dropKept(level);
        const image = take();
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
      async leave(group, mode, drew, keep) {
        const { image } = levels.pop()!;
        const mask = group.mask;
        // The folder's mask scales its composite, or how far its fade goes, and its coverage for clipped layers.
        const masked = mask && (drew || keep) ? await drawMask(mask) : undefined;
        const inverted = mask?.inverted ? 1 : 0;
        if (drew && mode === 'isolated') {
          const blend = blendModes.indexOf(group.blend as BlendMode);
          blendOnto(image, view.entries.clip, d.vec4f(group.opacity, blend, inverted * 2, linear), false, masked);
        } else if (drew && mode === 'fade') {
          blendOnto(image, view.entries.clip, d.vec4f(group.opacity, 0, inverted, linear), true, masked);
        }

        const level = levels.at(-1)!;
        if (keep) {
          level.kept = masked ? maskedCopy(image, masked, mask!) : image;
        } else {
          release(image);
        }
      }
    });
    stats.scratchTextures = Math.max(stats.scratchTextures, scratch);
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
