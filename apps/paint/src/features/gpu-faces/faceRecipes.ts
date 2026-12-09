import { common, d, std, tgpu, type TgpuBindGroup } from 'typegpu';
import { defineFaceRecipe } from './defineFaceRecipe';

/** A shaded strip of the selected swatch. Blend constants carry the per-face color without a buffer. */
const swatch = defineFaceRecipe({
  id: 'studio.swatch',
  parse(input) {
    const rgb = typeof input === 'string' && /^#[0-9a-f]{6}$/i.test(input) ? parseInt(input.slice(1), 16) : 0;
    return { r: (rgb >> 16) / 255, g: ((rgb >> 8) & 255) / 255, b: (rgb & 255) / 255, a: 1 };
  },
  prepare(root, format) {
    const pipeline = root.createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment: swatchFragment,
      targets: { format, blend: { color: { srcFactor: 'constant', dstFactor: 'zero' }, alpha: {} } }
    });
    return (color, pass) => {
      pass.setBlendConstant(color);
      pipeline.with(pass).draw(3);
    };
  }
});

const swatchFragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
  'use gpu';
  return d.vec4f(d.vec3f(0.25 + uv.x * 0.75), 1);
});

const imageLayout = tgpu.bindGroupLayout({ image: { texture: d.texture2d() }, sampler: { sampler: 'filtering' } });
const overviewFragment = tgpu.fragmentFn({ in: { uv: d.vec2f }, out: d.vec4f })(({ uv }) => {
  'use gpu';
  const color = std.textureSample(imageLayout.$.image, imageLayout.$.sampler, uv);
  return d.vec4f(std.add(color.rgb, std.mul(d.vec3f(0.98, 0.974, 0.957), 1 - color.a)), 1);
});

/** Samples the displayed primary canvas, including in-progress brush marks. */
const overview = defineFaceRecipe({
  id: 'studio.overview',
  live: true,
  parse: () => undefined,
  prepare(root, format) {
    const pipeline = root.createRenderPipeline({
      vertex: common.fullScreenTriangle,
      fragment: overviewFragment,
      targets: { format }
    });
    const sampler = root.createSampler({ minFilter: 'linear', magFilter: 'linear' });
    const bindings = new WeakMap<GPUTextureView, TgpuBindGroup>();
    return (_, pass, image) => {
      if (!image) {
        return;
      }

      let group = bindings.get(image);
      if (!group) {
        group = root.createBindGroup(imageLayout, { image, sampler });
        bindings.set(image, group);
      }

      pipeline.with(pass).with(group).draw(3);
    };
  }
});

/** Face recipes installed by the Studio UI. */
export const faceRecipes = [swatch, overview];
