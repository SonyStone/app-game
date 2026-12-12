import type { GpuError } from '@app-game/solid-gpu/errors';
import type { BrushSolverFactory } from './brushSolver';
import type { PaintBounds } from './paintBounds';
import type { OverviewStorage } from '../virtualPages';
import type { TileData } from '../tilePixels';
import { openPaintRenderer } from './rendererAssembly';

/** Creates one WebGPU device/cache owner with a default canvas. Additional targets share its raster resources.
 * Committed CPU tiles remain valid after cache eviction or device loss. Render/paint/detach calls must be serialized.
 * Construction failures reject with an Error whose `cause` is a typed GpuError; every allocation made before the
 * failure is released, including a self-created device.
 * `onLost` reports the first terminal device failure: `lost` for device loss, `validation` for uncaptured validation
 * errors and `device` for other uncaptured errors. It is not called after destroy().
 */
export async function createPaintRenderer(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  onLost: (message: string, error: GpuError) => void,
  options: PaintRendererOptions = {}
) {
  return openPaintRenderer(canvas, onLost, options, {});
}

/** Renderer configuration for applications. */
export type PaintRendererOptions = {
  device?: GPUDevice;
  /** Additional or replacement device-local solvers. Stroke-only background factories are awaited at first contact. */
  brushSolvers?: Readonly<Record<string, BrushSolverFactory>>;
  /** Fixed write extent, including live previews and retouch tools. Omit for infinite drawing. */
  bounds?: PaintBounds;
  /** Hard pixel-tile limit for constrained devices and eviction verification. */
  cacheTiles?: number;
  /** Persists derived overview pages between sessions. */
  overviewStorage?: OverviewStorage;
  /** Resolves stored tile references; required when layers contain references. */
  readTile?: (pixels: TileData) => Promise<Uint8Array>;
  /** Streams committed pixels through a sparse virtual texture instead of drawing every visible tile. */
  virtualTexture?: boolean;
  /** Allows an opted-in primary canvas to copy its final WebGPU frame for debug pixel reads. */
  debugBridge?: boolean;
  /** Called when streamed pages become resident and a redraw would refine the view. */
  onRefine?: () => void;
  /** Called in the submit task after a target presents, while its canvas texture can still be sampled. Must not throw. */
  onPresent?: (canvas: OffscreenCanvas | HTMLCanvasElement) => void;
  /** Arms the submit callback for a target. When omitted, every presentation notifies `onPresent`. */
  shouldNotifyPresent?: (canvas: OffscreenCanvas | HTMLCanvasElement) => boolean;
  /** Awaited after a complete batch is submitted. Work defaults to one. Coarse masks count stamps,
   * large full-resolution tips count up to 16 per batch, and wide smudge pickups scale with diameter up to 1.75.
   * May render/present progress. Must not paint, finish, cancel, reset or replace this renderer.
   */
  onPaintProgress?: (work?: number) => Promise<void>;
  /** Reports background failures (page streaming, eviction readback) that do not reject a call. */
  onError?: (error: unknown) => void;
};
