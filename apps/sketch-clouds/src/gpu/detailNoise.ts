/** Edge length of the tiling detail noise volume in texels. */
const NOISE_RESOLUTION = 64;

/**
 * Builds the tiling 3D noise that carves detail into every cloud. Red is billowy cellular noise (one
 * minus Worley F1) in three octaves, high at puff centers and low in the creases between them: the
 * cauliflower of dense cloud. Green is fractal value noise, whose ragged blotches read as the wisps
 * of thin cloud. Both tile in all three axes, so clouds sample it with a repeating sampler at any scale,
 * independent of the resolution of their baked volume. Returns the texture, filled on the GPU.
 */
export function createDetailNoise(device: GPUDevice) {
  const texture = device.createTexture({
    label: 'detail noise',
    dimension: '3d',
    format: 'rgba8unorm',
    size: [NOISE_RESOLUTION, NOISE_RESOLUTION, NOISE_RESOLUTION],
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
  });
  const pipeline = device.createComputePipeline({
    label: 'detail noise',
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: noiseShader }), entryPoint: 'main' }
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(
    0,
    device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: texture.createView() }]
    })
  );
  pass.dispatchWorkgroups(NOISE_RESOLUTION / 4, NOISE_RESOLUTION / 4, NOISE_RESOLUTION / 4);
  pass.end();
  device.queue.submit([encoder.finish()]);
  return texture;
}

const noiseShader = /* wgsl */ `
@group(0) @binding(0) var noise: texture_storage_3d<rgba8unorm, write>;

const RES = ${NOISE_RESOLUTION}u;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let uvw = (vec3f(id) + 0.5) / f32(RES);
  let billows = 0.55 * billow(uvw, 4) + 0.3 * billow(uvw, 8) + 0.15 * billow(uvw, 16);
  let fractal = 0.45 * value(uvw, 4) + 0.3 * value(uvw, 8) + 0.17 * value(uvw, 16) + 0.08 * value(uvw, 32);
  let wisps = saturate((fractal - 0.5) * 2.2 + 0.5);
  textureStore(noise, id, vec4f(billows, wisps, 0.0, 1.0));
}

/** Smooth value noise on a lattice of \`cells\` per side that wraps around. */
fn value(uvw: vec3f, cells: i32) -> f32 {
  let p = uvw * f32(cells);
  let cell = vec3i(floor(p));
  let f = p - vec3f(cell);
  let w = f * f * (3.0 - 2.0 * f);
  var corners: array<f32, 8>;
  for (var i = 0; i < 8; i++) {
    let corner = cell + vec3i(i & 1, (i >> 1) & 1, i >> 2);
    corners[i] = hash3(((corner % cells) + cells) % cells + vec3i(cells * 977)).x;
  }
  let x00 = mix(corners[0], corners[1], w.x);
  let x10 = mix(corners[2], corners[3], w.x);
  let x01 = mix(corners[4], corners[5], w.x);
  let x11 = mix(corners[6], corners[7], w.x);
  return mix(mix(x00, x10, w.y), mix(x01, x11, w.y), w.z);
}

/** One minus the distance to the nearest feature point, with cells wrapping every \`cells\`. */
fn billow(uvw: vec3f, cells: i32) -> f32 {
  let p = uvw * f32(cells);
  let cell = vec3i(floor(p));
  var nearest = 9.0;
  for (var z = -1; z <= 1; z++) {
    for (var y = -1; y <= 1; y++) {
      for (var x = -1; x <= 1; x++) {
        let neighbour = cell + vec3i(x, y, z);
        let wrapped = ((neighbour % cells) + cells) % cells;
        let feature = vec3f(neighbour) + hash3(wrapped + vec3i(cells * 131));
        nearest = min(nearest, length(feature - p));
      }
    }
  }
  return 1.0 - saturate(nearest);
}

fn hash3(p: vec3i) -> vec3f {
  var n = bitcast<vec3u>(p) * vec3u(1597334673u, 3812015801u, 2798796415u);
  n = (n.x ^ n.y ^ n.z) * vec3u(1597334673u, 3812015801u, 2798796415u);
  return vec3f(n >> vec3u(8u)) / 16777216.0;
}
`;
