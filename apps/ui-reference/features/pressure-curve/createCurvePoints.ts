import { createSignal } from 'solid-js';
import {
  identityPressureCurve,
  maxPressurePoints,
  normalizePressureCurve,
  pointGap,
  pressureMapping,
  type PressureCurve,
  type PressurePoint
} from '../../../../packages/paint-core/src/pressureCurve';

/** Editable pressure points. Commands preserve increasing input and nondecreasing output; endpoints cannot be removed. */
export function createCurvePoints(initial: PressureCurve = identityPressureCurve) {
  let current = normalizePressureCurve(initial);
  let mapping = pressureMapping(current);
  const [curve, setCurve] = createSignal(current);
  const change = (points: readonly PressurePoint[]) => {
    current = normalizePressureCurve({ points });
    mapping = pressureMapping(current);
    setCurve(current);
  };

  return {
    curve,
    /** Evaluate the latest curve, including a command issued in the same event. */
    map: (raw: number) => {
      curve();
      return mapping(raw);
    },
    /** Restore the starting curve. */
    reset: () => change(initial.points),
    /** Add on the curve when there is room; returns the inserted index, or undefined. */
    insert(raw: number) {
      const all = current.points;
      const after = all.findIndex((point) => point.x > raw);
      if (
        !Number.isFinite(raw) ||
        all.length >= maxPressurePoints ||
        after <= 0 ||
        raw - all[after - 1]!.x < pointGap ||
        all[after]!.x - raw < pointGap
      ) {
        return undefined;
      }

      const point = { x: round(raw), y: round(mapping(raw)) };
      change([...all.slice(0, after), point, ...all.slice(after)]);
      return after;
    },
    /** Move either endpoint or an inner point, constrained by neighbours and the unit square. */
    move(index: number, to: PressurePoint) {
      const all = current.points;
      if (!all[index] || !Number.isFinite(to.x) || !Number.isFinite(to.y)) {
        return;
      }

      const before = all[index - 1];
      const after = all[index + 1];
      const point = {
        x: round(Math.max(before ? before.x + pointGap : 0, Math.min(after ? after.x - pointGap : 1, to.x))),
        y: round(Math.max(before?.y ?? 0, Math.min(after?.y ?? 1, to.y)))
      };
      change(all.map((existing, each) => (each === index ? point : existing)));
    },
    /** Remove an inner point. Endpoints and invalid indices are ignored. */
    remove(index: number) {
      if (index > 0 && index < current.points.length - 1) {
        change(current.points.filter((_, each) => each !== index));
      }
    }
  };
}

function round(value: number) {
  return Math.round(value * 1000) / 1000;
}
