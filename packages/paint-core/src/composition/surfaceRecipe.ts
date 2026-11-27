import type { TgpuRoot } from 'typegpu';

/** A presentation canvas and its ordered rectangles, in backing pixels. */
export type SurfaceCommand<C = OffscreenCanvas> =
  | { type: 'surface/register'; id: string; canvas: C }
  | { type: 'surface/update'; id: string; width: number; height: number; faces: SurfaceFace[] }
  | { type: 'surface/release'; id: string };

/** A face's rectangle must fit its presentation canvas. Props must be structured-cloneable. */
export type SurfaceFace = {
  recipe: string;
  props: unknown;
  /** Device pixels per CSS pixel for stroke widths and other CSS-sized details. */
  dpr: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Read-only renderer views borrowed for the current draw. Missing or evicted data returns undefined. */
export type SurfaceDocument = {
  composed: GPUTextureView | undefined;
  tile(layerId: string, key: string, mip: number): GPUTextureView | undefined;
};

/** Backing-pixel viewport and CSS scale assigned to the face for this pass. */
export type SurfaceGeometry = Pick<SurfaceFace, 'x' | 'y' | 'width' | 'height' | 'dpr'>;

type Draw = (pass: GPURenderPassEncoder, document: SurfaceDocument) => void;

/** Installed by the engine recipe. Device-scoped setup is lazy and shared across all matching faces. */
export function defineSurfaceRecipe<P>(recipe: {
  id: string;
  /** Redraw after the primary composed image changes, even when layout and props stay the same. */
  live?: boolean;
  parse: (props: unknown) => P;
  prepare: (
    root: TgpuRoot,
    format: GPUTextureFormat
  ) => (props: P, pass: GPURenderPassEncoder, document: SurfaceDocument, geometry: SurfaceGeometry) => void;
}) {
  return {
    id: recipe.id,
    live: recipe.live,
    prepare(root: TgpuRoot, format: GPUTextureFormat) {
      const draw = recipe.prepare(root, format);
      return (face: SurfaceFace): Draw => {
        const props = recipe.parse(face.props);
        return (pass, document) => draw(props, pass, document, face);
      };
    }
  };
}

/** A registered recipe with its private prop type erased for runtime lookup by id. */
export type SurfaceRecipe = ReturnType<typeof defineSurfaceRecipe>;
