import type { HalfRounding } from '../layerStack';

/**
 * Measures how `device` rounds a 32-bit float written to an `rgba16float` render target, the format of the composition
 * levels: WebGPU lets the implementation round to the nearest 16-bit float or towards zero. Draws one pixel whose red
 * is 0.75 steps above 1 (taken from a uniform, so the compiler cannot fold the conversion): nearest rounding gives one
 * step, truncation none. Falls back to `nearest-even` for any other answer. Rejects when the readback does not map
 * within `timeoutMs`, so a wedged device cannot hold a caller's own deadline.
 */
export async function detectHalfRounding(device: GPUDevice, timeoutMs = 2_000): Promise<HalfRounding> {
  const texture = device.createTexture({
    size: [1, 1],
    format: 'rgba16float',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
  });
  const uniform = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const readback = device.createBuffer({ size: 256, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  try {
    const module = device.createShaderModule({ code: shader });
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vertex' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: 'rgba16float' }] }
    });
    device.queue.writeBuffer(uniform, 0, new Float32Array([1 + 0.75 * 2 ** -10, 0, 0, 1]));
    const bindings = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniform } }]
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }]
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindings);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: 256 }, [1, 1]);
    device.queue.submit([encoder.finish()]);
    await withinTime(readback.mapAsync(GPUMapMode.READ), timeoutMs);
    const red = new Uint16Array(readback.getMappedRange(0, 8))[0];
    readback.unmap();
    return red === ONE ? 'toward-zero' : 'nearest-even';
  } finally {
    texture.destroy();
    uniform.destroy();
    readback.destroy();
  }
}

/** The bits of the 16-bit float 1. */
const ONE = 0x3c00;

const shader = /* wgsl */ `
@group(0) @binding(0) var<uniform> color: vec4f;

@vertex
fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  var corners = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(corners[index], 0, 1);
}

@fragment
fn fragment() -> @location(0) vec4f {
  return color;
}
`;

/** Settles like `work`, or rejects once `timeoutMs` passes first. */
async function withinTime<Value>(work: Promise<Value>, timeoutMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`The GPU rounding measurement took over ${timeoutMs} ms.`)), timeoutMs);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}
