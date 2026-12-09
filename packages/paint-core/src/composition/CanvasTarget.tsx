import { createEffect, onCleanup } from 'solid-js';
import type { CanvasTargetValue } from './contracts';
import { usePaintRuntime } from './PaintApplication';

/** Reactive presentation target. Changing canvas/view props queues a replacement on the same renderer.
 * Each physical canvas may belong to one target. Use id="main" to replace the primary/export target.
 * HTML canvases stay local; transfer an OffscreenCanvas to its worker once before assigning it there.
 */
export function CanvasTarget(props: Omit<CanvasTargetValue, 'canvas'> & {
  id: string;
  canvas: CanvasTargetValue['canvas'] | undefined;
}) {
  const runtime = usePaintRuntime();
  const id = props.id;
  createEffect(
    () =>
      props.canvas
        ? { canvas: props.canvas, camera: { ...props.camera }, size: { ...props.size }, dpr: props.dpr }
        : undefined,
    (target) => runtime.setTarget(id, target)
  );
  onCleanup(() => runtime.setTarget(id, undefined));
  return null;
}
