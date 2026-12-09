import { brushLayout, createPaintRoundPipelines, stampLayout, strokeLayout } from '@app-game/abr-paint/gpu/paintRound';
import { stampBounds } from '@app-game/abr-paint/gpu/stampBounds';
import { d, type TgpuRoot } from 'typegpu';
import { brushRgb, dabTiles, TILE_SIZE } from '../../brush';
import { openSolverPass, type BrushSolver } from '../brushSolver';
import { STAMP_CAPACITY, type StrokeScratch } from '../tileTextures';
import { transmittanceCoverage } from './transmittanceCoverage';

/** Analytic round stamps accumulate transmittance before compositing the stroke's opacity once. */
export function createRoundBrushSolver(root: TgpuRoot): BrushSolver {
  const pipelines = createPaintRoundPipelines(root);
  // TypeGPU materializes native pipelines on first use. Pay that cost during device assembly.
  root.unwrap(pipelines.stamp);
  root.unwrap(pipelines.stroke);

  const uniform = root.createBuffer(brushLayout.entries.settings.uniform).$usage('uniform');
  const group = root.createBindGroup(brushLayout, { settings: uniform });
  const slots = new WeakMap<StrokeScratch, ReturnType<typeof allocate>>();
  const data = new Float32Array(STAMP_CAPACITY * 4);
  return {
    prepare(layer, brush) {
      const rgb = brushRgb(brush.color);
      uniform.write({
        color: d.vec4f(...rgb, Number(layer.alphaLock ?? false)),
        params: d.vec4f(
          brush.hardness,
          brush.opacity,
          Number(brush.tool === 'eraser'),
          Number(brush.mixing === 'linear')
        )
      });

      return {
        tiles: dabTiles,
        bounds: stampBounds,
        ...transmittanceCoverage(root),
        draw(tile, marks) {
          const { scratch, commands, tx, ty } = tile;
          let slot = slots.get(scratch);
          if (!slot) {
            slot = allocate(scratch);
            slots.set(scratch, slot);
            scratch.resources.add(slot);
          }

          for (let offset = 0; offset < marks.length; offset += STAMP_CAPACITY) {
            if (offset) {
              commands.flush();
            }

            const count = Math.min(STAMP_CAPACITY, marks.length - offset);
            for (let i = 0; i < count; i++) {
              const mark = marks[offset + i]!;
              data[i * 4] = mark.x - tx * TILE_SIZE;
              data[i * 4 + 1] = mark.y - ty * TILE_SIZE;
              data[i * 4 + 2] = mark.radius;
              data[i * 4 + 3] = mark.flow;
            }

            root.device.queue.writeBuffer(root.unwrap(slot.stamps), 0, data, 0, count * 4);
            const pass = commands.encoder().beginRenderPass({
              colorAttachments: [{ view: scratch.transmittanceRender, loadOp: 'load', storeOp: 'store' }]
            });
            pipelines.stamp.with(pass).with(group).with(stampLayout, slot.stamps).draw(6, count);
            pass.end();
          }

          const pass = openSolverPass(tile);
          pipelines.stroke.with(pass).with(group).with(slot.strokeGroup).draw(3);
          pass.end();
        }
      };
    },
    bytes: () => d.sizeOf(brushLayout.entries.settings.uniform),
    destroy: () => uniform.destroy()
  };

  function allocate({ base, transmittance }: StrokeScratch) {
    const strokeGroup = root.createBindGroup(strokeLayout, { base, transmittance });
    const stamps = root.createBuffer(d.arrayOf(d.vec4f, STAMP_CAPACITY)).$usage('vertex');
    return { strokeGroup, stamps, bytes: () => data.byteLength, destroy: () => stamps.destroy() };
  }
}
