import { adjustPixel, blendHow, compositePixel, type BlendHow } from './blendMath';
import { TILE_SIZE } from './brush';
import { adjustColor, type ColorTable } from './colorTable';
import { coverageFactors, maskCoverage, type LayerMask } from './layerMask';
import type { EffectCoat } from './layerEffects';
import { groupMode, shownMask, type CompositeGroup, type ShownLayer } from './layerTree';
import { unpackTile, type TileData } from './tilePixels';

/**
 * How the layer stack composites with folders that composite on their own (see `CompositeGroup`): one walk over the
 * shown layers, shared by the screen (`frameComposer`) and every composite made on the CPU (merges, export), so both
 * enter and leave folders and resolve clipping the same way, and the CPU compositor that follows it.
 *
 * A stack where `isFlatStack` holds needs none of this: compositors keep their flat path for it.
 */

/** A shown layer, or a folder that composites on its own with the items inside it, bottom first. */
export type StackItem =
  { type: 'layer'; layer: ShownLayer } | { type: 'group'; group: CompositeGroup; items: StackItem[] };

/**
 * The items of `layers`, as `shownLayers` returns them: layers in a folder that composites on its own are inside its
 * item, which takes the place of its first layer; other layers stay where they are. Folders without a raster layer
 * have no item.
 */
export function stackItems(layers: readonly ShownLayer[]): StackItem[] {
  const root: StackItem[] = [];
  const contents = new Map<CompositeGroup, StackItem[]>();
  const itemsOf = (group: CompositeGroup | undefined): StackItem[] => {
    if (!group) {
      return root;
    }

    let items = contents.get(group);
    if (!items) {
      items = [];
      contents.set(group, items);
      itemsOf(group.parent).push({ type: 'group', group, items });
    }

    return items;
  };
  for (const layer of layers) {
    itemsOf(layer.group).push({ type: 'layer', layer });
  }

  return root;
}

/** The clipping base a clipped layer shows through: the raster right below it, or a folder's coverage. */
export type StackClip = { type: 'layer' } | { type: 'group'; group: CompositeGroup };

/**
 * What a compositor does at each step of {@link walkStack}. Every step works on the current level, an accumulated
 * image; `enter` pushes a new one and `leave` pops it.
 */
export type StackVisitor = {
  /**
   * Composites `layer` onto the current level, its alpha multiplied by `clip`'s coverage when given. With `base`,
   * clipped layers follow and use the layer's own pixels as their clipping base. An adjustment recolors the current
   * level instead, and is never a base. Returns whether it drew anything: a layer with nothing in the area composited
   * is a hidden clipping base.
   */
  layer(layer: ShownLayer, clip: StackClip | undefined, base: boolean): Promise<boolean> | boolean;
  /**
   * Pushes a level for `group`: transparent for `isolated` and `coverage`, a copy of the current level for `fade`.
   * Ends any clipping base the current level kept, except for a group that is itself `clipped`.
   */
  enter(group: CompositeGroup, mode: StackLevel, clipped: boolean): Promise<void> | void;
  /**
   * Pops `group`'s level. When `drew`, an `isolated` level is composited onto the level below with the folder's blend
   * mode and opacity, and a `fade` level replaces it, interpolated from it by the folder's opacity; a `coverage` level
   * is not composited. With `keep`, clipped siblings follow: the popped level's alpha is their clipping base. With
   * `clip`, the group shows only within that coverage. A group with effects composites with them even when its
   * layers drew nothing here, since a shadow reaches beyond its layer.
   */
  leave(
    group: CompositeGroup,
    mode: StackLevel,
    drew: boolean,
    keep: boolean,
    clip: StackClip | undefined
  ): Promise<void> | void;
};

/** Why a level is pushed; see {@link StackVisitor}. */
export type StackLevel = 'isolated' | 'fade' | 'coverage';

/**
 * Walks `items` bottom to top, calling `visitor` as the stack composites. Hidden layers and layers at zero opacity are
 * skipped, and so are folders that do not show or whose opacity is 0. A clipped layer's base is the sibling right
 * below it, a layer or a folder (`ShownLayer.clipGroup`); clipped layers whose base is hidden, at zero opacity or drew
 * nothing are skipped. A Pass Through folder at full strength that is a clipping base composites its layers in place,
 * then once more on a level of their own for its coverage; a fading one does the same after its fade. Returns whether
 * anything was drawn.
 */
export async function walkStack(items: readonly StackItem[], visitor: StackVisitor): Promise<boolean> {
  /** The base of the clipped layers that come next; see `clipped` below for a stack without folders. */
  let base: 'none' | 'hidden' | StackClip = 'none';
  let drew = false;
  for (const [index, item] of items.entries()) {
    const next = items[index + 1];
    const clipsNext = !!next && !!(next.type === 'layer' ? next.layer : next.group).clipping;
    const { clipping, clipGroup } = item.type === 'layer' ? item.layer : item.group;
    // As on a flat stack, a clipped layer with nothing below shows as an ordinary layer and is a base itself.
    const clipped = !!clipGroup || (!!clipping && base !== 'none');
    let clip: StackClip | undefined;
    if (clipped) {
      if (base === 'none' || base === 'hidden') {
        continue;
      }

      // A layer clipped to a folder that composited nothing here, such as an empty one, has a hidden base.
      if (clipGroup && (base.type !== 'group' || base.group !== clipGroup)) {
        continue;
      }

      clip = base;
    }

    if (item.type === 'layer') {
      const { layer } = item;
      if (!layer.visible || layer.opacity <= 0) {
        if (!clipped) {
          base = 'hidden';
        }

        continue;
      }

      const did = await visitor.layer(layer, clip, !clipped && clipsNext && !layer.adjustment);
      drew ||= did && !layer.adjustment;
      if (!clipped) {
        base = did && !layer.adjustment ? { type: 'layer' } : 'hidden';
      }

      continue;
    }

    const { group } = item;
    if (!group.visible || group.opacity <= 0) {
      if (!clipped) {
        base = 'hidden';
      }

      continue;
    }

    const mode = groupMode(group);
    let did: boolean;
    if (mode === 'pass-through') {
      did = await walkStack(item.items, visitor);
    } else {
      await visitor.enter(group, mode, clipped);
      did = await walkStack(item.items, visitor);
      await visitor.leave(group, mode, did, !clipped && mode === 'isolated' && clipsNext && did, clip);
    }

    drew ||= did || !!group.coats?.length;
    if (clipped) {
      continue;
    }

    if (mode !== 'isolated' && clipsNext && did) {
      await visitor.enter(group, 'coverage', false);
      await walkStack(item.items, visitor);
      await visitor.leave(group, 'coverage', true, true, undefined);
    }

    base = did ? { type: 'group', group } : 'hidden';
  }

  return drew;
}

/**
 * Composites `layers`, as `shownLayers` returns them, over `pixels` pixels on the CPU, following {@link walkStack}
 * with the composite shader's math (`compositeFragment`): returns premultiplied encoded-sRGB RGBA, 0–1, kept in 32-bit
 * floats throughout, as the screen keeps its levels in 16-bit floats until output. `read` gives a layer's own
 * premultiplied RGBA8 pixels in the area, or nothing where it has none; `linear` is the document's `linearBlending`.
 * `backdrop`, when given, is what the stack composites onto (transparent otherwise) and is not changed.
 *
 * Masks apply as the screen applies them (see `LayerMask`): `readMask` gives a mask's stored coverage in the area, one
 * byte per pixel. An enabled mask scales its layer's pixels before clipping and opacity, so the layers clipped to it
 * see the masked shape; a folder's scales its composite, or for a fading folder the fade, and its coverage as a
 * clipping base. Throws for a masked layer without `readMask`; {@link tileSources} reads both for one tile.
 *
 * `trace`, when given, observes every composited step as a {@link StackEvent}; it receives copies and never changes the
 * result. With `options.gpuStorage`, intermediates are stored as the screen stores them, see {@link ComposeOptions}.
 */
export async function composeStack(
  layers: readonly ShownLayer[],
  pixels: number,
  read: (layer: ShownLayer) => Promise<Uint8Array | undefined> | Uint8Array | undefined,
  linear: boolean,
  backdrop?: Float32Array,
  readMask?: (mask: LayerMask) => Promise<Uint8Array> | Uint8Array,
  trace?: (event: StackEvent) => void,
  options: ComposeOptions = {}
): Promise<Float32Array> {
  const { gpuStorage, origin = { x: 0, y: 0 }, width = TILE_SIZE } = options;
  const stored = gpuStorage ? (image: Float32Array) => roundedToHalf(image, gpuStorage.halfRounding) : (image: Float32Array) => image;
  const storedBase = gpuStorage ? roundedTo8Bit : (image: Float32Array) => image;
  const emit = trace && ((event: StackEvent) => trace(snapshot(event)));
  const levels: { image: Float32Array; kept?: Float32Array; rasterBase?: Float32Array }[] = [
    { image: backdrop ? backdrop.slice() : new Float32Array(pixels * 4) }
  ];
  /** The effective coverage of `mask` in the area, 0–1 per pixel. */
  const factors = async (mask: LayerMask) => {
    if (!readMask) {
      throw new Error('Read the masks of a masked stack to composite it.');
    }

    const coverage = await readMask(mask);
    // The screen reads an inverted mask's coverage as opaque minus stored, in 32-bit floats.
    return gpuStorage && mask.inverted
      ? Float32Array.from(coverage, (value) => Math.fround(1 - Math.fround(value / 255)))
      : coverageFactors(coverage, mask.inverted);
  };
  /** Depth of the clipping-coverage passes of folders, which re-walk layers without compositing them for display. */
  let coverageDepth = 0;
  await walkStack(stackItems(layers), {
    async layer(layer, clip, base) {
      const level = levels.at(-1)!;
      if (!clip) {
        level.kept = undefined;
        level.rasterBase = undefined;
      }

      const { adjustment, alphaFills } = layer;
      const own = adjustment ? undefined : await read(layer);
      if (!own && !adjustment) {
        return false;
      }

      const mask = shownMask(layer);
      const k = mask && (await factors(mask));
      const coverage = clip ? (clip.type === 'layer' ? level.rasterBase : level.kept) : undefined;
      const within = !!clip && !!layer.group?.clipRun;
      const options = { how: { ...blendHow(layer), adjustment }, clip: coverage, within, linear, origin, width };
      if (!own) {
        level.image = stored(compositePixels(level.image, undefined, { ...options, factors: k }));
        if (emit && !coverageDepth) {
          emit({ type: 'layer', layer, effective: new Float32Array(pixels * 4), image: level.image });
        }

        return true;
      }

      const unmasked = normalized(own);
      const source = k ? scaledPixels(unmasked, k) : unmasked;
      if (!clip && base) {
        // The screen keeps a clipping base in an 8-bit texture, which rounds a masked base's scaled pixels.
        level.rasterBase = storedBase(source);
      }

      level.image = stored(
        compositePixels(level.image, alphaFills ? unmasked : source, { ...options, factors: alphaFills && k })
      );
      if (emit && !coverageDepth) {
        emit({ type: 'layer', layer, effective: contribution(source, coverage, layer.opacity * (layer.fill ?? 1)), image: level.image });
      }

      return true;
    },
    enter(group, mode, clipped) {
      const level = levels.at(-1)!;
      if (!clipped) {
        level.kept = undefined;
        level.rasterBase = undefined;
      }

      levels.push({ image: mode === 'fade' ? level.image.slice() : new Float32Array(pixels * 4) });
      if (mode === 'coverage') {
        coverageDepth++;
      } else if (emit && !coverageDepth) {
        emit({ type: 'enter', group, mode, image: levels.at(-1)!.image });
      }
    },
    async leave(group, mode, drew, keep, clip) {
      const popped = levels.pop()!.image;
      const level = levels.at(-1)!;
      if (mode === 'coverage') {
        coverageDepth--;
      }

      const k = group.mask && (await factors(group.mask));
      // A fade's mask scales how far it goes; any other level's mask scales the folder's own composite.
      const image = k && mode !== 'fade' ? scaledPixels(popped, k) : popped;
      const coverage = clip ? (clip.type === 'layer' ? level.rasterBase : level.kept) : undefined;
      const options = { clip: coverage, within: !!clip && !!group.parent?.clipRun, linear, origin, width };
      const { coats } = group;
      if (coats && mode === 'isolated') {
        const factorsOf = new Map<EffectCoat, Float32Array>();
        for (const coat of coats) {
          factorsOf.set(coat, await factors(coat.coverage));
        }

        level.image = styledPixels(level.image, image, group, factorsOf, stored, options);
      } else if (drew && mode === 'isolated') {
        level.image = stored(compositePixels(level.image, image, { how: blendHow(group), ...options }));
      } else if (drew && mode === 'fade') {
        level.image = stored(fadePixels(level.image, image, group.opacity, linear, k));
      }

      // The screen scales a folder's mask in the composite pass; only its coverage for clipped layers is stored, which
      // rounds a copy so that the composite above keeps the unrounded image.
      level.kept = !keep ? undefined : gpuStorage && image !== popped ? stored(image.slice()) : image;
      if (emit && mode !== 'coverage' && !coverageDepth) {
        // A folder that drew nothing adds nothing, though a fading one's level still holds the backdrop it copied.
        const effective = !drew
          ? new Float32Array(image.length)
          : coats
            ? image
          : mode === 'isolated'
            ? contribution(image, undefined, group.opacity * (group.fill ?? 1))
            : image;
        emit({ type: 'group', group, mode, drew, effective, image: level.image });
      }
    }
  });
  return levels[0]!.image;
}

/**
 * How a GPU rounds a 32-bit float it writes to an `rgba16float` texture. WebGPU leaves the choice to the
 * implementation: some round to the nearest 16-bit float (ties to even), others, Apple's among them, towards zero.
 * `detectHalfRounding` of `gpu/halfRounding` measures a device.
 */
export type HalfRounding = 'nearest-even' | 'toward-zero';

/** How {@link composeStack} stores what it computes. */
export type ComposeOptions = {
  /**
   * Stores intermediates as the screen does, so the result equals the composed image apart from the rounding of the
   * GPU's own float math: every level in 16-bit floats (`rgba16float`, rounded as `halfRounding` says, nearest even by
   * default), a masked clipping base in 8 bits (`rgba8unorm`) and an inverted mask's coverage as the shader subtracts
   * it. By default everything stays in 32-bit floats, the more exact composite that merges and exports use.
   */
  gpuStorage?: { halfRounding?: HalfRounding };
  /** The document pixel of the area's first pixel, which places Dissolve's grain; the origin by default. */
  origin?: { x: number; y: number };
  /** Pixels in a row of the area; a tile's by default. */
  width?: number;
};

/**
 * A step of {@link composeStack}, for debugging: `layer`, a layer composited onto its level, with `effective`, its
 * premultiplied pixels after mask, clipping coverage and opacity, before blending; `enter`, a folder level pushed, with
 * its initial `image`; `group`, a folder level popped, with `effective`, what the folder composites onto its parent
 * level (a fade's own level, before the fade). `image` is always the premultiplied 0–1 level the step leaves behind.
 * Covers only what composites for display, not a folder's clipping-coverage pass.
 */
export type StackEvent =
  | { type: 'layer'; layer: ShownLayer; effective: Float32Array; image: Float32Array }
  | { type: 'enter'; group: CompositeGroup; mode: 'isolated' | 'fade'; image: Float32Array }
  | { type: 'group'; group: CompositeGroup; mode: 'isolated' | 'fade'; drew: boolean; effective: Float32Array; image: Float32Array };

/** A copy of `event`, so a trace callback can neither see later steps in its images nor change the composite. */
function snapshot(event: StackEvent): StackEvent {
  return 'effective' in event
    ? { ...event, effective: event.effective.slice(), image: event.image.slice() }
    : { ...event, image: event.image.slice() };
}

/**
 * Readers of one tile for {@link composeStack}: `read` for a layer's unpacked pixels at tile `key`, `readMask` for a
 * mask's stored coverage there. `load` gives a tile version's bytes, from storage when it is there.
 */
export function tileSources(key: string, load: (data: TileData) => Promise<Uint8Array> | Uint8Array) {
  return {
    read: async (layer: ShownLayer) => {
      const data = layer.tiles.get(key);
      return data && unpackTile(await load(data));
    },
    readMask: async (mask: LayerMask) => {
      const data = mask.tiles.get(key);
      return maskCoverage(data && (await load(data)), mask.outside);
    }
  };
}

/** Premultiplied `source` scaled by the alpha of `clip`, when given, and by `opacity`: what a layer adds before blending. */
function contribution(source: Float32Array, clip: Float32Array | undefined, opacity: number): Float32Array {
  const out = new Float32Array(source.length);
  for (let index = 0; index < source.length; index += 4) {
    const k = (clip ? clip[index + 3]! : 1) * opacity;
    for (let channel = 0; channel < 4; channel++) {
      out[index + channel] = source[index + channel]! * k;
    }
  }

  return out;
}

/** Premultiplied `image` with every pixel scaled by `factors`, one 0–1 value per pixel; returns a new one. */
export function scaledPixels(image: Float32Array, factors: Float32Array): Float32Array {
  const out = new Float32Array(image.length);
  for (let index = 0; index < factors.length; index++) {
    const k = factors[index]!;
    for (let channel = 0; channel < 4; channel++) {
      out[index * 4 + channel] = image[index * 4 + channel]! * k;
    }
  }

  return out;
}

/** RGBA8 pixels as 0–1 floats. */
export function normalized(pixels: Uint8Array): Float32Array {
  const out = new Float32Array(pixels.length);
  for (let index = 0; index < pixels.length; index++) {
    out[index] = pixels[index]! / 255;
  }

  return out;
}

/** Premultiplied 0–1 floats clamped and rounded to RGBA8, as the screen's 8-bit resolve stores them. */
export function quantized(image: Float32Array): Uint8Array {
  const out = new Uint8Array(image.length);
  for (let index = 0; index < image.length; index++) {
    out[index] = Math.round(Math.min(1, Math.max(0, image[index]!)) * 255);
  }

  return out;
}

/**
 * `image` with every channel rounded to a 16-bit float, as the screen stores a composition level in `rgba16float`;
 * changes and returns `image`, which the caller must own.
 */
export function roundedToHalf(image: Float32Array, rounding: HalfRounding = 'nearest-even'): Float32Array {
  for (let index = 0; index < image.length; index++) {
    image[index] = halfRound(image[index]!, rounding);
  }

  return image;
}

/** A copy of the premultiplied 0–1 `image` rounded to 8 bits per channel, as `rgba8unorm` stores it; `image` is unchanged. */
function roundedTo8Bit(image: Float32Array): Float32Array {
  const out = new Float32Array(image.length);
  for (let index = 0; index < image.length; index++) {
    out[index] = Math.round(Math.min(1, Math.max(0, image[index]!)) * 255) / 255;
  }

  return out;
}

/**
 * `value` as a 16-bit float, returned as a number: the nearest one with ties to even, or with `toward-zero` the nearest
 * towards zero; infinite beyond the 16-bit range for the nearest.
 */
export function halfRound(value: number, rounding: HalfRounding = 'nearest-even'): number {
  if (!Number.isFinite(value) || value === 0) {
    return value;
  }

  const magnitude = Math.abs(value);
  // Normal 16-bit floats from 2^-14 keep ten fraction bits; below that, the spacing stays 2^-24.
  let exponent = Math.floor(Math.log2(magnitude));
  // `Math.log2` rounds a value just below a power of two up to the power, which would pick the spacing of the next binade.
  if (exponent > -14 && 2 ** exponent > magnitude) {
    exponent--;
  }

  exponent = Math.max(exponent, -14);
  const spacing = 2 ** (exponent - 10);
  const steps = magnitude / spacing;
  const below = Math.floor(steps);
  if (rounding === 'toward-zero') {
    return Math.sign(value) * Math.min(below * spacing, HALF_MAX);
  }

  const rest = steps - below;
  const rounded = (rest < 0.5 || (rest === 0.5 && below % 2 === 0) ? below : below + 1) * spacing;
  return Math.sign(value) * (rounded > HALF_MAX ? Infinity : rounded);
}

/** The largest finite 16-bit float. */
const HALF_MAX = 65504;

/**
 * `source` composited onto `base` as `how` says, its alpha first multiplied by the alpha of `clip` and by `factors`,
 * one 0–1 value per pixel, where given, as `compositeFragment` does it: with `linear`, both are decoded from sRGB
 * before blending and the result is encoded again. With `within`, the alpha of `clip` is instead the shape that `base`
 * fills and `source` stays inside: the two are composited as if the shape were opaque and take its alpha after. An
 * adjustment in `how` recolors `base` and takes no `source`. All
 * images are premultiplied 0–1 RGBA of the same size, `width` pixels wide with the first pixel at document pixel
 * `origin`; returns a new one.
 */
export function compositePixels(
  base: Float32Array,
  source: Float32Array | undefined,
  options: {
    how: BlendHow & { adjustment?: ColorTable };
    linear: boolean;
    clip?: Float32Array;
    within?: boolean;
    factors?: Float32Array;
    origin?: { x: number; y: number };
    width?: number;
  }
): Float32Array {
  const { how, linear, clip, within, factors, origin = { x: 0, y: 0 }, width = TILE_SIZE } = options;
  const { adjustment } = how;
  const straight: [number, number, number] = [0, 0, 0];
  const out = new Float32Array(base.length);
  const b = [0, 0, 0, 0],
    s = [0, 0, 0, 0];
  for (let index = 0; index < base.length; index += 4) {
    const at = index / 4;
    const shape = clip ? clip[index + 3]! : 1;
    if (within && shape <= 0) {
      out.set(base.subarray(index, index + 4), index);
      continue;
    }

    const k = (within ? 1 : shape) * (factors ? factors[at]! : 1);
    /** What `base` is scaled by to have the shape opaque; rounding must not take it past that. */
    const lift = within ? 1 / Math.max(shape, base[index + 3]!) : 1;
    for (let channel = 0; channel < 4; channel++) {
      b[channel] = base[index + channel]! * lift;
      s[channel] = source ? source[index + channel]! : 0;
    }

    if (adjustment) {
      if (b[3]! > 0) {
        const alpha = b[3]!;
        adjustColor(adjustment, [b[0]! / alpha, b[1]! / alpha, b[2]! / alpha], straight);
        s.splice(0, 4, ...straight, 1);
      }

      if (linear) {
        decode(b);
        decode(s);
      }

      adjustPixel(b, [s[0]!, s[1]!, s[2]!], how, k);
      if (linear) {
        encode(b);
      }

      out.set(b.map((value) => value / lift), index);
      continue;
    }

    if (linear) {
      decode(b);
      decode(s);
    }

    compositePixel(b, s, how, origin.x + (at % width), origin.y + Math.floor(at / width), k);
    if (linear) {
      encode(b);
    }

    out.set(lift === 1 ? b : b.map((value) => value / lift), index);
  }

  return out;
}

/**
 * `from` interpolated towards `to` by `amount` in premultiplied working space, linear light with `linear`, as
 * `mixPremultiplied` does it: a fading Pass Through folder's result over the backdrop it entered with. `factors`, one
 * 0–1 value per pixel such as a folder mask's coverage, scale `amount` pixel by pixel.
 */
export function fadePixels(
  from: Float32Array,
  to: Float32Array,
  amount: number,
  linear: boolean,
  factors?: Float32Array
): Float32Array {
  const out = new Float32Array(from.length);
  const a = [0, 0, 0, 0],
    b = [0, 0, 0, 0];
  for (let index = 0; index < from.length; index += 4) {
    const t = factors ? amount * factors[index / 4]! : amount;
    if (t <= 0 || t >= 1) {
      // As `mixPremultiplied`, which returns either end unchanged.
      out.set((t <= 0 ? from : to).subarray(index, index + 4), index);
      continue;
    }

    for (let channel = 0; channel < 4; channel++) {
      a[channel] = from[index + channel]!;
      b[channel] = to[index + channel]!;
    }

    if (linear) {
      decode(a);
      decode(b);
    }

    for (let channel = 0; channel < 4; channel++) {
      a[channel] = a[channel]! + (b[channel]! - a[channel]!) * t;
    }

    if (linear) {
      encode(a);
    }

    out.set(a, index);
  }

  return out;
}

/**
 * `content`, what a layer or folder with effects composites to on its own, composited onto `base` with the effects of
 * `group.coats`, whose coverage `factorsOf` gives, as Photoshop does. What is under the layer gets the coats around
 * its shape; what is within it, the content blended as `group` says and then the coats over it; the shape's alpha
 * tells one from the other. The coats on top follow, and `group.opacity` fades the whole. `clip` and `within` are those
 * of {@link compositePixels}, and `stored` rounds every step as the screen stores it.
 */
function styledPixels(
  base: Float32Array,
  content: Float32Array,
  group: CompositeGroup,
  factorsOf: ReadonlyMap<EffectCoat, Float32Array>,
  stored: (image: Float32Array) => Float32Array,
  options: Omit<Parameters<typeof compositePixels>[2], 'how'>
): Float32Array {
  const { linear, clip, within } = options;
  // Within a clipping base every step blends in its shape; elsewhere the finished image fades by the coverage.
  const area = within ? options : { ...options, clip: undefined };
  const alphaOf = (image: Float32Array) => image.filter((_, index) => index % 4 === 3);
  /** `image` with `coat` painted onto it; `under` is what the coats that replace blend with. */
  const painted = (image: Float32Array, under: Float32Array, coat: EffectCoat) => {
    const { effect, replaces } = coat;
    const factors = factorsOf.get(coat)!;
    const how: BlendHow = { mode: effect.blend, opacity: 1, fill: effect.opacity, alphaFills: true };
    const color = flatPixels(effect.color, replaces ? undefined : factors, image.length);
    if (!replaces) {
      return stored(compositePixels(image, color, { ...area, how }));
    }

    return stored(fadePixels(image, stored(compositePixels(under, color, { ...area, how })), 1, linear, factors));
  };
  let outside = base;
  let under = base;
  for (const coat of factorsOf.keys()) {
    if (coat.stage === 'outside') {
      outside = painted(outside, base, coat);
      under = coat.showsThrough ? painted(under, base, coat) : under;
    }
  }

  const { mode, fill } = blendHow(group);
  let inside = stored(compositePixels(under, solidPixels(content), { ...area, how: { mode, fill, opacity: 1 } }));
  for (const coat of factorsOf.keys()) {
    if (coat.stage === 'inside') {
      inside = painted(inside, under, coat);
    }
  }

  let result = stored(fadePixels(outside, inside, 1, linear, alphaOf(content)));
  for (const coat of factorsOf.keys()) {
    if (coat.stage === 'top') {
      result = painted(result, base, coat);
    }
  }

  return stored(fadePixels(base, result, group.opacity, linear, clip && !within ? alphaOf(clip) : undefined));
}

/** An image of `length` values in one straight sRGB `color`, 0–255, at the alpha of `factors`, or opaque. */
function flatPixels(color: readonly [number, number, number], factors: Float32Array | undefined, length: number) {
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 4) {
    const alpha = factors ? factors[index / 4]! : 1;
    out.set([(color[0] / 255) * alpha, (color[1] / 255) * alpha, (color[2] / 255) * alpha, alpha], index);
  }

  return out;
}

/** Premultiplied `image` with every pixel that has any alpha made opaque. */
function solidPixels(image: Float32Array): Float32Array {
  const out = new Float32Array(image.length);
  for (let index = 0; index < image.length; index += 4) {
    const alpha = image[index + 3]!;
    if (alpha > 0) {
      out.set([image[index]! / alpha, image[index + 1]! / alpha, image[index + 2]! / alpha, 1], index);
    }
  }

  return out;
}

/** `decodePremultiplied` of `@app-game/paint-gpu/colorMixing`, in place: premultiplied sRGB to linear light. */
function decode(pixel: number[]) {
  transfer(pixel, (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
}

/** `encodePremultiplied` of `@app-game/paint-gpu/colorMixing`, in place: premultiplied linear light to sRGB. */
function encode(pixel: number[]) {
  transfer(pixel, (value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055));
}

function transfer(pixel: number[], curve: (value: number) => number) {
  const alpha = pixel[3]!;
  if (alpha <= 0) {
    pixel.fill(0);
    return;
  }

  for (let channel = 0; channel < 3; channel++) {
    pixel[channel] = curve(Math.min(1, Math.max(0, pixel[channel]! / alpha))) * alpha;
  }
}
