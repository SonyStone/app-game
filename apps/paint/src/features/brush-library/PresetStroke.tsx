import type { BrushResource } from '@app-game/abr-paint/resources';
import type { PreviewVariant } from '@app-game/paint-core/preview/protocol';
import type { Result } from 'neverthrow';
import type { BrushPreset } from './brushPresets';
import { StrokePreview } from './StrokePreview';

/** Library adapter for the shared Paint preview, including every resource referenced by an imported preset. */
export function PresetStroke(props: {
  preset: BrushPreset;
  resources: (preset: BrushPreset) => Promise<Result<BrushResource[], unknown>>;
  color: string;
  height: number;
  /** Sample gesture framing for compact vs wide tiles; defaults to `'stroke'`. */
  variant?: PreviewVariant;
  /** Sample background; omitted to keep the shared preview default. */
  background?: string;
  /** Samples in `color` even when the preset saves its own color. */
  overrideColor?: boolean;
  /** `color` is the paint color of the moment; see `StrokePreview`. */
  passing?: boolean;
}) {
  return (
    <StrokePreview
      settings={props.preset.settings}
      variant={props.variant}
      color={props.color}
      background={props.background}
      colorOverride={props.overrideColor ? props.color : undefined}
      height={props.height}
      passing={props.passing}
      resources={async () => {
        const result = await props.resources(props.preset);
        if (result.isErr()) {
          throw result.error;
        }
        return result.value;
      }}
    />
  );
}
