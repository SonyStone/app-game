import type { GpuContext } from '@app-game/solid-gpu/gpu/context';
import { onCleanup } from 'solid-js';
import tgpu, { d, std } from 'typegpu';
import type { GpuViewport } from '../GpuView';

/** A document-to-viewport transform in CSS pixels, clockwise radians and uniform scale. */
export type DocumentTransform = { x: number; y: number; scale: number; rotation: number };
/** Paper rectangles in document units; shared by artwork and thumbnail composition. */
export type DocumentPage = { x: number; y: number; width: number; height: number };
/** One frame. Centered transforms measure translation from the viewport center. */
export type DocumentFrame = DocumentTransform & {
  pages: readonly DocumentPage[];
  centered?: boolean;
  /** Uses the source document renderer's slate backdrop, or Paint's warm white. Defaults to document. */
  backdrop?: 'document' | 'paint' | 'navigator';
};

/** Projects document points exactly as the GPU does, for DOM hit targets and overview markers. */
export function projectDocument(point: { x: number; y: number }, transform: DocumentTransform) {
  const c = Math.cos(transform.rotation) * transform.scale;
  const s = Math.sin(transform.rotation) * transform.scale;
  return { x: transform.x + c * point.x - s * point.y, y: transform.y + s * point.x + c * point.y };
}

/**
 * Draws opaque paper, picture artwork and text-line blocks through one affine camera, following the document
 * renderer's white pages and the PSD navigator's resident-content overview. Uses the shared device and draws only
 * on view changes. Buffers and the size-dependent 4× MSAA attachment belong to the mounting view.
 */
export function createDocumentRenderer(gpu: GpuContext) {
  const { root, device, context, format } = gpu;
  const camera = root.createUniform(d.struct({ rowX: d.vec4f, rowY: d.vec4f }));
  const vertices = root.createReadonly(d.arrayOf(d.struct({ point: d.vec4f, color: d.vec4f }), 4096));
  const vertex = tgpu.vertexFn({
    in: { index: d.builtin.vertexIndex },
    out: { position: d.builtin.position, color: d.vec4f }
  })((input) => {
    'use gpu';
    const item = vertices.$[input.index]!;
    return {
      position: d.vec4f(std.dot(camera.$.rowX, item.point), std.dot(camera.$.rowY, item.point), 0, 1),
      color: item.color
    };
  });
  const fragment = tgpu.fragmentFn({ in: { color: d.vec4f }, out: d.vec4f })((input) => {
    'use gpu';
    return input.color;
  });
  const pipeline = root.createRenderPipeline({ vertex, fragment, targets: { format }, multisample: { count: 4 } });
  let target: GPUTexture | undefined;
  let targetWidth = 0;
  let targetHeight = 0;
  onCleanup(() => {
    target?.destroy();
    vertices.buffer.destroy();
    camera.buffer.destroy();
  });

  return (frame: DocumentFrame, view: GpuViewport) => {
    const width = Math.round(view.width * view.pixelRatio);
    const height = Math.round(view.height * view.pixelRatio);
    if (!target || width !== targetWidth || height !== targetHeight) {
      target?.destroy();
      target = device.createTexture({
        size: [width, height],
        sampleCount: 4,
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT
      });
      targetWidth = width;
      targetHeight = height;
    }

    const origin = projectDocument({ x: 0, y: 0 }, frame);
    const c = Math.cos(frame.rotation) * frame.scale;
    const s = Math.sin(frame.rotation) * frame.scale;
    camera.write({
      rowX: d.vec4f(
        (2 * c) / view.width,
        (-2 * s) / view.width,
        0,
        (2 * origin.x) / view.width + (frame.centered ? 0 : -1)
      ),
      rowY: d.vec4f(
        (-2 * s) / view.height,
        (-2 * c) / view.height,
        0,
        (-2 * origin.y) / view.height + (frame.centered ? 0 : 1)
      )
    });
    const data = documentArtwork(frame.pages);
    device.queue.writeBuffer(root.unwrap(vertices.buffer), 0, data);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: target.createView(),
          resolveTarget: context.getCurrentTexture().createView(),
          clearValue:
            frame.backdrop === 'paint'
              ? [250 / 255, 248 / 255, 244 / 255, 1]
              : frame.backdrop === 'navigator'
                ? [0.08, 0.1, 0.12, 1]
                : [160 / 255, 169 / 255, 175 / 255, 1],
          loadOp: 'clear',
          storeOp: 'discard'
        }
      ]
    });
    pipeline.with(pass).draw(data.length / 8);
    pass.end();
    device.queue.submit([encoder.finish()]);
  };
}

/** Builds the same small editorial page for every camera, with a sky, sun, mountain silhouettes and body lines. */
function documentArtwork(pages: readonly DocumentPage[]) {
  const data: number[] = [];
  const triangle = (points: readonly (readonly [number, number])[], color: readonly number[]) => {
    for (const [x, y] of points) {
      data.push(x, y, 0, 1, ...color, 1);
    }
  };
  const rect = (x: number, y: number, w: number, h: number, color: readonly number[]) => {
    triangle(
      [
        [x, y],
        [x + w, y],
        [x + w, y + h]
      ],
      color
    );
    triangle(
      [
        [x, y],
        [x + w, y + h],
        [x, y + h]
      ],
      color
    );
  };
  for (const page of pages) {
    const { x, y, width: w, height: h } = page;
    rect(x + 3, y + 5, w, h, [0.09, 0.1, 0.12]);
    rect(x, y, w, h, [1, 1, 1]);
    const px = x + w * 0.09;
    const py = y + h * 0.09;
    const pw = w * 0.82;
    const ph = h * 0.47;
    rect(px, py, pw, ph, [0.49, 0.72, 0.78]);
    const sx = px + pw * 0.73;
    const sy = py + ph * 0.26;
    const radius = Math.min(pw, ph) * 0.12;
    for (let i = 0; i < 32; i++) {
      const a = (i * Math.PI) / 16;
      const b = ((i + 1) * Math.PI) / 16;
      triangle(
        [
          [sx, sy],
          [sx + radius * Math.cos(a), sy + radius * Math.sin(a)],
          [sx + radius * Math.cos(b), sy + radius * Math.sin(b)]
        ],
        [1, 0.82, 0.4]
      );
    }
    triangle(
      [
        [px, py + ph],
        [px + pw * 0.4, py + ph * 0.25],
        [px + pw, py + ph]
      ],
      [0.23, 0.42, 0.43]
    );
    triangle(
      [
        [px, py + ph],
        [px + pw * 0.72, py + ph * 0.5],
        [px + pw, py + ph]
      ],
      [0.13, 0.3, 0.32]
    );
    rect(px, y + h * 0.63, pw * 0.7, h * 0.025, [0.19, 0.23, 0.25]);
    for (let line = 0; line < 6; line++) {
      rect(px, y + h * (0.71 + line * 0.032), pw * (line === 5 ? 0.55 : 1), h * 0.009, [0.45, 0.48, 0.49]);
    }
  }
  return new Float32Array(data);
}
