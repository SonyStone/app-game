import type { TgpuRoot } from 'typegpu';

/** A face rectangle in backing pixels and the recipe inputs it presents. */
export type Face = {
  recipe: string;
  props: unknown;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Defines a face whose pipelines are shared on one UI device. Live faces sample the displayed canvas. */
export function defineFaceRecipe<Props>(recipe: {
  id: string;
  live?: boolean;
  parse: (input: unknown) => Props;
  prepare: (
    root: TgpuRoot,
    format: GPUTextureFormat
  ) => (props: Props, pass: GPURenderPassEncoder, image: GPUTextureView | undefined) => void;
}) {
  return {
    id: recipe.id,
    live: recipe.live,
    prepare(root: TgpuRoot, format: GPUTextureFormat) {
      const draw = recipe.prepare(root, format);
      return (face: Face) => {
        const props = recipe.parse(face.props);
        return (pass: GPURenderPassEncoder, image: GPUTextureView | undefined) => draw(props, pass, image);
      };
    }
  };
}

/** A registered recipe with its private input type erased for lookup by ID. */
export type FaceRecipe = ReturnType<typeof defineFaceRecipe>;
