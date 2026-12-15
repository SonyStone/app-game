/** Configuration sampled when the controller is created. Distances are pixels, angles are degrees. */
export type ParallaxMotionOptions = {
  /** Fraction of the remaining distance travelled per frame, from 0 to 1. Defaults to 0.1. */
  frictionX?: number;
  /** Defaults to 0.1. This is frame-based damping, not a duration. */
  frictionY?: number;
  /** Maximum displacement as a percentage of the frame width. Defaults to 10. */
  scalarX?: number;
  /** Maximum displacement as a percentage of the frame height. Defaults to 10. */
  scalarY?: number;
  /** Absolute pixel cap before layer depth, or false for no cap. */
  limitX?: number | false;
  /** Absolute pixel cap before layer depth, or false for no cap. */
  limitY?: number | false;
  /** Reverse the horizontal direction. Defaults to true. */
  invertX?: boolean;
  /** Reverse the vertical direction. Defaults to true. */
  invertY?: boolean;
  /** Swap input axes, in addition to the automatic portrait gyro mapping. */
  swapAxes?: boolean;
  /** Accept orientation samples. Defaults to true. Browser permission belongs to the caller. */
  gyroscope?: boolean;
  /** Return to centre outside the frame. Defaults to false. */
  hoverOnly?: boolean;
  /** Re-zero both axes when either angle differs from the baseline by more than this. Defaults to 30 degrees. */
  calibrationThreshold?: number;
  /** Fall back to pointer input after this many milliseconds without orientation. Defaults to 1000. */
  supportDelay?: number;
};

/**
 * One input source and damping state for every layer. Call step once per animation frame, then multiply its
 * offset by each layer's depth. This controller has no browser resources; the caller owns scheduling and visibility.
 */
export function createParallaxMotion(options: ParallaxMotionOptions = {}) {
  let pointer = { x: 0, y: 0, inside: false };
  let orientation: { beta: number; gamma: number; at: number } | undefined;
  let baseline: { beta: number; gamma: number } | undefined;
  let portrait: boolean | undefined;
  let offset = { x: 0, y: 0 };

  return {
    /** Set frame-relative input: centre is 0, edges are -1 and 1. */
    pointer(x: number, y: number, inside = true) {
      pointer = { x, y, inside };
    },
    /** Feed a valid orientation sample with a monotonic timestamp. First input establishes zero on both axes. */
    orientation(beta: number, gamma: number, at: number) {
      if (options.gyroscope === false || !Number.isFinite(beta) || !Number.isFinite(gamma)) {
        return;
      }

      if (!orientation || at - orientation.at > (options.supportDelay ?? 1000)) {
        baseline = undefined;
      }

      orientation = { beta, gamma, at };
    },
    /** Forget input and calibration, for disabling gyro, reduced motion or restarting after a pause. */
    reset() {
      pointer = { x: 0, y: 0, inside: false };
      orientation = undefined;
      baseline = undefined;
      portrait = undefined;
      offset = { x: 0, y: 0 };
      return offset;
    },
    /** Advance one friction step. Portrait orientation swaps beta/gamma and re-calibrates after rotation. */
    step(width: number, height: number, now: number) {
      let x = options.hoverOnly && !pointer.inside ? 0 : pointer.x;
      let y = options.hoverOnly && !pointer.inside ? 0 : pointer.y;

      if (orientation && now - orientation.at <= (options.supportDelay ?? 1000)) {
        const nextPortrait = height > width;
        const threshold = options.calibrationThreshold ?? 30;
        if (
          !baseline ||
          portrait !== nextPortrait ||
          Math.abs(orientation.beta - baseline.beta) > threshold ||
          Math.abs(orientation.gamma - baseline.gamma) > threshold
        ) {
          baseline = { beta: orientation.beta, gamma: orientation.gamma };
        }

        portrait = nextPortrait;
        x = (orientation.beta - baseline.beta) / 30;
        y = (orientation.gamma - baseline.gamma) / 30;
        if (portrait) {
          [x, y] = [y, x];
        }
      }

      if (options.swapAxes) {
        [x, y] = [y, x];
      }

      const targetX = limit(x * width * ((options.scalarX ?? 10) / 100), options.limitX);
      const targetY = limit(y * height * ((options.scalarY ?? 10) / 100), options.limitY);
      offset = {
        x: offset.x + (targetX * (options.invertX === false ? 1 : -1) - offset.x) * (options.frictionX ?? 0.1),
        y: offset.y + (targetY * (options.invertY === false ? 1 : -1) - offset.y) * (options.frictionY ?? 0.1)
      };
      return offset;
    }
  };
}

function limit(value: number, maximum: number | false | undefined) {
  return typeof maximum === 'number' ? Math.max(-Math.abs(maximum), Math.min(Math.abs(maximum), value)) : value;
}
