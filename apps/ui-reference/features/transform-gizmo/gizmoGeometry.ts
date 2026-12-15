import { rotateVector, type Point, type Quaternion, type Vec3 } from './createGizmoDrag';
import { add, cross, dot, normalize, scale, subtract, type createGizmoCamera } from './gizmoCamera';

/** Transform tools share the same part names across program variants. */
export type GizmoMode = 'move' | 'rotate' | 'scale';
/** Programs represented by the reference. Grease Pencil is the default preview. */
export type GizmoVariant = 'grease-pencil' | '3ds-max' | 'maya' | 'blender';
/** RGBA in the source renderer's color space. */
export type Color = readonly [number, number, number, number];
/** Projected GPU geometry and its matching pointer target; grip locates a story's pointer on a narrow handle. */
export type GizmoShape = {
  part: string;
  lines: Point[][];
  fills: Point[][];
  color: Color;
  width: number;
  lineColors?: Color[];
  grip: Point;
  axis?: Vec3;
  plane?: Vec3;
  hitPolygon?: Point[];
  basis?: readonly [Vec3, Vec3];
  angle?: number;
};
/** World axes, Z up, as in the source viewport. */
export const axes = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1]
] as const;

/** Build pixel-width geometry once for both rendering and picking. Units are evaluated at the pivot, independent of object scale. */
export function gizmoGeometry(
  camera: ReturnType<typeof createGizmoCamera>,
  origin: Vec3,
  mode: GizmoMode,
  variant: GizmoVariant,
  active: string,
  orientation: Quaternion = [0, 0, 0, 1]
): GizmoShape[] {
  const displayAxes: readonly Vec3[] = variant === 'maya' ? [axes[0], axes[2], [0, -1, 0]] : axes;
  const unit = camera.unitsAt(origin);
  const center = camera.project(origin);
  const point = (v: Vec3) => camera.project(add(origin, scale(v, unit)));
  const result: GizmoShape[] = [];
  const colors: Color[] =
    variant === 'blender'
      ? [
          [0.84, 0.2, 0.26, 1],
          [0.42, 0.67, 0.18, 1],
          [0.22, 0.44, 0.84, 1]
        ]
      : [
          [0.92, 0.18, 0.16, 0.92],
          [0.12, 0.58, 0.24, 0.92],
          [0.16, 0.34, 0.95, 0.92]
        ];
  const neutral: Color =
    variant === 'maya' ? [0.45, 0.8, 1, 1] : variant === 'blender' ? [0.95, 0.95, 0.95, 1] : [0.55, 0.55, 0.55, 1];
  function shape(
    part: string,
    color: Color,
    lines: Point[][],
    fills: Point[][],
    grip: Point,
    extra: Partial<GizmoShape> = {}
  ) {
    const selected =
      part === active ||
      (variant === '3ds-max' &&
        active.endsWith('plane') &&
        part.endsWith('axis') &&
        active.slice(0, 2).includes(part[0]!));
    const tint: Color = !selected
      ? color
      : variant === 'grease-pencil' || variant === 'blender'
        ? [
            Math.min(1, color[0] * 1.18 + 0.08),
            Math.min(1, color[1] * 1.18 + 0.08),
            Math.min(1, color[2] * 1.18 + 0.08),
            1
          ]
        : [1, 0.9, 0, 1];
    result.push({
      part,
      color: tint,
      lines,
      fills,
      grip,
      width: selected ? 2 : mode === 'rotate' ? 1 : 1.25,
      ...extra
    });
  }
  const circle = (radius: number) =>
    Array.from({ length: 97 }, (_, i) => ({
      x: center.x + radius * Math.cos((i * Math.PI) / 48),
      y: center.y + radius * Math.sin((i * Math.PI) / 48)
    }));
  const square = (c: Point, size: number) => [
    { x: c.x - size, y: c.y - size },
    { x: c.x + size, y: c.y - size },
    { x: c.x + size, y: c.y + size },
    { x: c.x - size, y: c.y + size },
    { x: c.x - size, y: c.y - size }
  ];
  if (mode === 'rotate') {
    shape(
      'trackball',
      neutral,
      variant === '3ds-max' || active === 'trackball' ? [circle(70.2)] : [],
      active === 'trackball' ? [circle(70.2)] : [],
      center
    );
    displayAxes.forEach((axis, i) => {
      const a = displayAxes[(i + 1) % 3]!,
        b = displayAxes[(i + 2) % 3]!;
      const view = subtract(camera.eye, origin);
      const start = Math.atan2(dot(view, b), dot(view, a)) - Math.PI / 2;
      const points = Array.from({ length: 49 }, (_, j) =>
        point(
          add(
            scale(a, 70.2 * Math.cos(start + (j * Math.PI) / 48)),
            scale(b, 70.2 * Math.sin(start + (j * Math.PI) / 48))
          )
        )
      );
      shape(ringParts[i]!, colors[i]!, [points], [], points[24]!, {
        axis,
        basis: [a, b],
        angle: start + Math.PI / 2
      });
    });
    shape(
      'view-ring',
      neutral,
      [circle(90)],
      [],
      { x: center.x, y: center.y - 90 },
      { axis: scale(camera.forward, -1) }
    );
    return result;
  }
  if (mode === 'move') {
    [
      [0, 1, 2],
      [0, 2, 1],
      [1, 2, 0]
    ].forEach(([i, j, k]) => {
      const a = displayAxes[i!]!,
        b = displayAxes[j!]!;
      const corners = [
        [26, 26],
        [44, 26],
        [44, 44],
        [26, 44],
        [26, 26]
      ].map(([u, v]) => point(add(scale(a, u!), scale(b, v!))));
      const part = planeParts[k!]!;
      shape(
        part,
        variant === '3ds-max' && active === part ? [1, 0.9, 0, 1] : colors[k!]!,
        variant === '3ds-max'
          ? [
              [corners[1]!, corners[2]!],
              [corners[2]!, corners[3]!]
            ]
          : [corners],
        variant === '3ds-max' ? [] : [corners],
        point(add(scale(a, 35), scale(b, 35))),
        {
          plane: displayAxes[k!],
          hitPolygon: corners,
          ...(variant === '3ds-max'
            ? {
                lineColors:
                  active === part ? [[1, 0.9, 0, 1] as Color, [1, 0.9, 0, 1] as Color] : [colors[j!]!, colors[i!]!]
              }
            : {})
        }
      );
    });
  }
  displayAxes.forEach((worldAxis, i) => {
    const axis = mode === 'scale' ? rotateVector(orientation, worldAxis) : worldAxis;
    const tip = point(scale(axis, 90));
    const base = point(scale(axis, 76));
    const part = (mode === 'move' ? axisParts : scaleParts)[i]!;
    const fills: Point[][] = [];
    const lines: Point[][] = [[point(scale(axis, 20)), mode === 'move' ? base : tip]];
    if (mode === 'move') {
      const u = normalize(cross(axis, Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])),
        v = cross(axis, u);
      for (let j = 0; j < 12; j++) {
        const rim = (t: number) =>
          point(add(scale(axis, 76), add(scale(u, 4.5 * Math.cos(t)), scale(v, 4.5 * Math.sin(t)))));
        fills.push([tip, rim((j * Math.PI) / 6), rim(((j + 1) * Math.PI) / 6)]);
      }
    } else if (variant !== '3ds-max') {
      const h = variant === 'maya' ? 4 : 3.5;
      const vertices = [
        [-h, -h, -h],
        [h, -h, -h],
        [h, h, -h],
        [-h, h, -h],
        [-h, -h, h],
        [h, -h, h],
        [h, h, h],
        [-h, h, h]
      ].map(([x, y, z]) => point(add(scale(axis, 90), [x!, y!, z!])));
      for (const face of [
        [0, 1, 2, 3],
        [4, 5, 6, 7],
        [0, 1, 5, 4],
        [1, 2, 6, 5],
        [2, 3, 7, 6],
        [3, 0, 4, 7]
      ]) {
        fills.push(face.map((n) => vertices[n]!));
      }
    }
    shape(part, colors[i]!, lines, fills, mode === 'move' ? point(scale(axis, 83)) : tip, {
      axis,
      ...(variant === 'maya' && mode === 'scale' ? { lineColors: [[0.4, 0.4, 0.4, 1] as Color] } : {})
    });
  });
  if (mode === 'scale' && variant === '3ds-max') {
    const triangle = displayAxes.map((a) => point(scale(a, 70)));
    triangle.push(triangle[0]!);
    shape('scale-cage', [1, 0.9, 0, 1], [triangle], [], center);
    const inner = displayAxes.map((a) => point(scale(a, 32)));
    inner.push(inner[0]!);
    shape('uniform-scale', [1, 0.9, 0, 1], [inner], [inner], center);
  } else {
    const color: Color = variant === 'maya' ? [1, 0.9, 0, 1] : neutral;
    const part = mode === 'scale' ? 'uniform-scale' : 'screen-plane';
    const outline = variant === 'blender' ? circle(7) : square(center, 5);
    shape(part, color, [outline], mode === 'scale' ? [outline] : [], center, { plane: camera.forward });
  }
  return result;
}

/** Explicit semantic names also serve the library's static part validation. */
const axisParts = ['x-axis', 'y-axis', 'z-axis'] as const;
const ringParts = ['x-ring', 'y-ring', 'z-ring'] as const;
const scaleParts = ['x-scale', 'y-scale', 'z-scale'] as const;
const planeParts = ['yz-plane', 'xz-plane', 'xy-plane'] as const;
