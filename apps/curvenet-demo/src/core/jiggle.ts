import type { Vec3 } from './vec3';

/**
 * Damped springs that pull each curvenet knot towards where the rig puts it,
 * so soft knots (belly, cheeks, tail) lag and wobble while stiff ones follow.
 * Only the knots are simulated; the Profile Mover rebuilds the dense surface
 * from them, so the mesh's own detail never wobbles apart.
 *
 * @param softness Per knot, 0 (stiff, follows at once) to 1 (wobbliest).
 */
export function createKnotSprings(softness: readonly number[]) {
  const count = softness.length;
  const position: Vec3[] = [];
  const velocity: Vec3[] = softness.map(() => [0, 0, 0]);
  const omega = softness.map((s) => 34 - 25 * s);
  const zeta = softness.map((s) => 0.9 - 0.72 * s);

  return {
    /** Current knot positions, valid after the first `step`. */
    positions: position as readonly Vec3[],

    /**
     * Advances the springs by `dt` seconds towards `targets`.
     *
     * @param amount 0 snaps every knot onto its target; 1 is full softness.
     * @returns Whether any knot is still away from its target or moving.
     */
    step(targets: readonly Vec3[], dt: number, amount: number) {
      let moving = false;

      for (let k = 0; k < count; k++) {
        const target = targets[k]!;

        if (!position[k] || amount <= 0 || softness[k]! * amount <= 0) {
          position[k] = [...target];
          velocity[k] = [0, 0, 0];
          continue;
        }

        const w = omega[k]! / Math.sqrt(amount);
        const z = 1 - (1 - zeta[k]!) * amount;
        const substeps = Math.ceil(dt / (1 / 240));
        const h = dt / substeps;
        const p = position[k]!;
        const v = velocity[k]!;

        for (let s = 0; s < substeps; s++) {
          for (let c = 0; c < 3; c++) {
            v[c]! += h * (w * w * (target[c]! - p[c]!) - 2 * z * w * v[c]!);
            p[c]! += h * v[c]!;
          }
        }

        if (Math.hypot(target[0] - p[0], target[1] - p[1], target[2] - p[2]) > 1e-4 || Math.hypot(...v) > 1e-3) {
          moving = true;
        }
      }

      return moving;
    },

    /** Adds `impulse` (a velocity change) to knot `k`, scaled by its softness. */
    poke(k: number, impulse: Vec3) {
      const v = velocity[k]!;
      const s = 0.3 + 0.7 * softness[k]!;

      for (let c = 0; c < 3; c++) {
        v[c]! += impulse[c]! * s;
      }
    }
  };
}

export type KnotSprings = ReturnType<typeof createKnotSprings>;
