import type { Part } from '../board';
import type { LegoCorners } from '../options';
import { currentKind, partDefinition } from '../parts';
import { penPressureKind } from '../parts/pressureCurve';

/**
 * Multiplier applied to every corner radius when `corner-shape: squircle` is active, matching `LegoStudio.module.css`
 * (`(1 - 1/sqrt(2)) / (1 - 0.5^(1/4))`).
 */
export const squircleCornerScale = 1.84;

/**
 * Whether `part` renders as a Procreate-style translucent canvas cutout when resting on a live board panel.
 *
 * Sliders, knobs, scrubbable number faces, and Zoom/Rotation readouts open a frosted window to the live canvas; color
 * pickers, color-channel gradient sliders/knobs, the pen pressure curve, and discrete button/layer tiles stay opaque so
 * canvas colors never distort color picking or discrete chrome.
 */
export function isCutoutPart(part: Pick<Part, 'kind'>, look: string | undefined): boolean {
  const kind = currentKind(part.kind);
  if (kind === 'action:zoom' || kind === 'action:rotation') {
    return true;
  }

  const definition = partDefinition(kind);
  if (!definition || definition.family !== 'value' || kind === penPressureKind) {
    return false;
  }

  if (definition.group === 'color-channels' && look !== 'number') {
    return false;
  }

  return true;
}

/** Whether the current runtime draws `corner-shape: squircle` natively for the requested `corners` choice. */
export function usesSquircleCorners(corners: LegoCorners): boolean {
  return (
    corners === 'squircle' &&
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('corner-shape', 'squircle')
  );
}

/**
 * Precomputed `(sin(t)^0.5, cos(t)^0.5)` points along one `superellipse(2)` quadrant (`|u|^4 + |v|^4 = 1`), clustered
 * toward both tangent endpoints via `sin^2` spacing for sub-0.01 px fidelity against native `corner-shape: squircle`.
 */
export const squircleSteps: readonly (readonly [number, number])[] = Array.from({ length: 20 }, (_, index) => {
  const ratio = (index + 1) / 20;
  const s = Math.sin((ratio * Math.PI) / 2) ** 2;
  const angle = (s * Math.PI) / 2;
  return [Math.sin(angle) ** 0.5, Math.cos(angle) ** 0.5] as const;
});
