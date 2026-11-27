import type { TgpuRoot } from 'typegpu';
import type { SurfaceCommand, SurfaceDocument, SurfaceFace, SurfaceRecipe } from '../composition/surfaceRecipe';

type Canvas = OffscreenCanvas | HTMLCanvasElement;

/** Owns presentation contexts for this renderer generation. All dirty canvases share one submission. */
export function createSurfaces(
  root: TgpuRoot,
  recipes: readonly SurfaceRecipe[],
  format: GPUTextureFormat,
  report: (error: unknown) => void
) {
  const prepared = new Map<string, ReturnType<SurfaceRecipe['prepare']>>();
  const targets = new Map<
    string,
    {
      canvas: Canvas;
      context: GPUCanvasContext;
      dirty: boolean;
      faces: { rect: SurfaceFace; live: boolean; draw: ReturnType<ReturnType<SurfaceRecipe['prepare']>> }[];
    }
  >();

  function update(command: SurfaceCommand<Canvas>) {
    const previous = targets.get(command.id);
    if (command.type !== 'surface/update') {
      previous?.context.unconfigure();
      targets.delete(command.id);
      if (command.type === 'surface/register') {
        const context = command.canvas.getContext('webgpu');
        if (context) {
          context.configure({ device: root.device, format, alphaMode: 'premultiplied' });
          targets.set(command.id, { canvas: command.canvas, context, dirty: false, faces: [] });
        }
      }
      return;
    }

    if (!previous) {
      return;
    }

    const { canvas } = previous;
    if (
      ![command.width, command.height].every(
        (side) => Number.isSafeInteger(side) && side > 0 && side <= root.device.limits.maxTextureDimension2D
      )
    ) {
      // Discard the last presentation so the DOM look shows until the target fits again.
      canvas.width = 1;
      canvas.height = 1;
      previous.faces = [];
      previous.dirty = true;
      return;
    }
    if (canvas.width !== command.width) {
      canvas.width = command.width;
    }
    if (canvas.height !== command.height) {
      canvas.height = command.height;
    }

    previous.dirty = true;
    previous.faces = command.faces.flatMap((rect) => {
      const recipe = recipes.find((candidate) => candidate.id === rect.recipe);
      if (
        !recipe ||
        ![rect.width, rect.height, rect.x, rect.y].every(Number.isSafeInteger) ||
        rect.width < 1 ||
        rect.height < 1 ||
        rect.x < 0 ||
        rect.y < 0 ||
        rect.x + rect.width > canvas.width ||
        rect.y + rect.height > canvas.height
      ) {
        return [];
      }

      try {
        let bind = prepared.get(recipe.id);
        if (!bind) {
          bind = recipe.prepare(root, format);
          prepared.set(recipe.id, bind);
        }
        return [{ rect, live: !!recipe.live, draw: bind(rect.props) }];
      } catch (error) {
        report(error);
        return [];
      }
    });
  }

  return {
    update,
    draw(document: SurfaceDocument, documentChanged: boolean) {
      let encoder: GPUCommandEncoder | undefined;
      for (const target of targets.values()) {
        if (!target.dirty && !(documentChanged && target.faces.some((face) => face.live))) {
          continue;
        }

        encoder ??= root.device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
          colorAttachments: [
            {
              view: target.context.getCurrentTexture().createView(),
              loadOp: 'clear',
              clearValue: [0, 0, 0, 0],
              storeOp: 'store'
            }
          ]
        });
        const surviving = target.faces.filter(({ rect, draw }) => {
          try {
            pass.setViewport(rect.x, rect.y, rect.width, rect.height, 0, 1);
            pass.setScissorRect(rect.x, rect.y, rect.width, rect.height);
            draw(pass, document);
            return true;
          } catch (error) {
            report(error);
            return false;
          }
        });
        target.faces = surviving;
        pass.end();
        target.dirty = false;
      }
      if (encoder) {
        root.device.queue.submit([encoder.finish()]);
      }
    },
    destroy() {
      for (const target of targets.values()) {
        target.context.unconfigure();
      }
      targets.clear();
    }
  };
}
