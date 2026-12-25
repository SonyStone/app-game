import type { BrushTipImage } from '@app-game/abr-brush/library';
import type { PreviewResourceSource } from '@app-game/abr-brush/resources';
import type { PreviewInput, PreviewPoint } from '@app-game/abr-brush/stroke';
import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Brush } from '../brush';
import type { PressureCurve } from '../pressureCurve';

/** Sample gesture rendered for a brush thumbnail: full S-curve (`stroke`), compact single arc (`short`), or one centered imprint (`dab`). */
export type PreviewVariant = 'stroke' | 'short' | 'dab';

/** A tiny document. ABR form snapshots and decoded Paint presets use the same engine registry. */
export type PreviewConfiguration = {
  /** Output width in backing pixels. */
  width: number;
  /** Output height in backing pixels. */
  height: number;
  /** Backing pixels per CSS/document pixel. Engine geometry stays in document pixels. */
  dpr: number;
  background: string;
  /** Higher priorities run first. Interactive contact suspends thumbnail work. */
  priority?: number;
  /**
   * Keep the completed sample image, never intermediate gesture frames: `true` on the device, `'session'` only until the
   * page closes, for a sample whose color or settings are passing, as one in the current paint color.
   */
  thumbnail?: boolean | 'session';
  /** Sample path and size framing for non-interactive previews; defaults to `'stroke'`. */
  variant?: PreviewVariant;
  /**
   * The pen's pressure curve, which maps the pressures of the sample path (`sample` jobs) as a calibrated pen's
   * strokes on the drawing are mapped; omitted, the path's pressures are used as they are.
   */
  pressureCurve?: PressureCurve;
} & (
  | { kind: 'abr'; input: PreviewInput; tip?: BrushTipImage; resources?: PreviewResourceSource }
  | { kind: 'brush'; brush: Partial<Brush>; resources?: readonly BrushResource[] }
);

/** Ordered input packets carry only newly received normalized samples; settings travel at contact. */
export type PreviewJob = {
  id: number;
  target: number;
  revision: number;
  action: 'sample' | 'begin' | 'add' | 'finish' | 'cancel';
  configuration?: PreviewConfiguration;
  points: PreviewPoint[];
  elapsedMs?: number;
  end?: boolean;
};

/** Each transferred bitmap has exactly one UI owner. */
export type PreviewReply =
  | { type: 'image'; id: number; bitmap: ImageBitmap; reason?: string; renderMs: number; idle?: boolean }
  | { type: 'done'; id: number }
  | { type: 'error'; id: number; message: string; lost?: boolean };

/** Resource-bearing settings refer to immutable byte arrays by ID. Keep only the last settings' arrays. */
export type PreviewPacket = PreviewJob & { settings?: string; uploads?: [number, Uint8Array][] };
