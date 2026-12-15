/**
 * Shows the accumulated estimate: averages the samples, upscales the trace bilinearly to the canvas,
 * applies exposure and the AgX tone curve, and encodes sRGB with a little dither against banding.
 */
export const displayShader = /* wgsl */ `
struct Display {
  traceSize: vec2u,
  canvasSize: vec2f,
  exposure: f32,
  _pad0: f32,
  _pad1: f32,
  _pad2: f32,
}

@group(0) @binding(0) var<storage, read> accum: array<vec4f>;
@group(0) @binding(1) var<uniform> display: Display;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
  let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragmentMain(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let p = position.xy / display.canvasSize * vec2f(display.traceSize) - 0.5;
  let cell = vec2i(floor(p));
  let f = fract(p);
  let top = mix(load(cell), load(cell + vec2i(1, 0)), f.x);
  let bottom = mix(load(cell + vec2i(0, 1)), load(cell + vec2i(1, 1)), f.x);
  let linear = agxEotf(agx(mix(top, bottom, f.y) * display.exposure));
  let dither = (fract(sin(dot(position.xy, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
  return vec4f(encodeSrgb(linear) + dither, 1.0);
}

fn load(cell: vec2i) -> vec3f {
  let q = clamp(cell, vec2i(0), vec2i(display.traceSize) - 1);
  let value = accum[u32(q.y) * display.traceSize.x + u32(q.x)];
  return value.rgb / max(value.a, 1.0);
}

fn agx(color: vec3f) -> vec3f {
  let inset = mat3x3f(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104
  );
  let minEv = -12.47393;
  let maxEv = 4.026069;
  let v = (clamp(log2(max(inset * color, vec3f(1e-10))), vec3f(minEv), vec3f(maxEv)) - minEv) / (maxEv - minEv);
  let v2 = v * v;
  let v4 = v2 * v2;
  return 15.5 * v4 * v2 - 40.14 * v4 * v + 31.96 * v4 - 6.868 * v2 * v + 0.4298 * v2 + 0.1191 * v - 0.00232;
}

fn agxEotf(color: vec3f) -> vec3f {
  let outset = mat3x3f(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116
  );
  return pow(max(outset * color, vec3f(0.0)), vec3f(2.2));
}

fn encodeSrgb(color: vec3f) -> vec3f {
  let c = saturate(color);
  return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308));
}
`;
