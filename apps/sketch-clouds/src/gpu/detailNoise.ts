/** Edge length of the tiling detail noise volume in texels. */
const NOISE_RESOLUTION = 64;

/**
 * Builds the tiling 3D noise that carves cauliflower detail into every cloud: billowy cellular
 * noise (one minus Worley F1) in three octaves, high at puff centers and low in the creases between
 * them. It tiles in all three axes, so clouds sample it with a repeating sampler at any scale,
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
  let value = 0.55 * billow(uvw, 4) + 0.3 * billow(uvw, 8) + 0.15 * billow(uvw, 16);
  textureStore(noise, id, vec4f(value, 0.0, 0.0, 1.0));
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
