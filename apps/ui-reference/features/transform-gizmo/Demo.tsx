import { makeEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { For, createMemo, createSignal, onCleanup } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import type { DemoProps } from '../../src/library';
import {
  axisQuaternion,
  createAxisDrag,
  createAxisScale,
  createPlaneDrag,
  createRingDrag,
  createTrackballDrag,
  createUniformScale,
  createViewRingDrag,
  multiplyQuaternion,
  type Point,
  type Quaternion,
  type Vec3
} from './createGizmoDrag';
import styles from './Demo.module.css';
import { add, createGizmoCamera, dot, scale, subtract } from './gizmoCamera';
import { gizmoGeometry, type GizmoMode, type GizmoShape, type GizmoVariant } from './gizmoGeometry';
import { createGizmoRenderer } from './gizmoRenderer';

/** A TypeGPU viewport with program-specific manipulators and shared, camera-frozen pointer constraints. */
export default function Demo(props: DemoProps) {
  const [position, setPosition] = createSignal<Vec3>([0, 0, 0]);
  const [orientation, setOrientation] = createSignal<Quaternion>([0, 0, 0, 1]);
  const [size3d, setSize3d] = createSignal<Vec3>([1, 1, 1]);
  const [mode, setMode] = createSignal<GizmoMode>('move');
  const [active, setActive] = createSignal('');
  const [hover, setHover] = createSignal('');
  const [viewport, setViewport] = createSignal<HTMLDivElement>();
  const size = createElementSize(viewport);
  const variant = () => (props.variant || 'grease-pencil') as GizmoVariant;
  const camera = () => createGizmoCamera(size.width || 300, size.height || 300, variant() === '3ds-max' ? 45 : -58);
  const shapes = createMemo(() =>
    gizmoGeometry(camera(), position(), mode(), variant(), active() || hover(), orientation())
  );
  let drag:
    | { id: number; element: Element; position: Vec3; orientation: Quaternion; scale: Vec3; update: (p: Point) => void }
    | undefined;
  const local = (event: PointerEvent): Point => {
    const box = viewport()!.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  };
  function start(event: PointerEvent, shape: GizmoShape) {
    if (drag || event.button !== 0 || shape.part === 'scale-cage') {
      return;
    }

    event.preventDefault();
    const frozen = camera(),
      origin = position(),
      q = orientation(),
      initialScale = size3d(),
      pointer = local(event),
      center = frozen.project(origin);
    const axis = shape.axis;
    let update: (p: Point) => void;
    if (mode() === 'rotate') {
      if (shape.part === 'trackball') {
        const rotate = createTrackballDrag(center, 70.2, pointer, frozen.right, frozen.up, scale(frozen.forward, -1));
        update = (p) => setOrientation(multiplyQuaternion(rotate(p), q));
      } else if (shape.part === 'view-ring') {
        const rotate = createViewRingDrag(center, pointer);
        update = (p) => setOrientation(multiplyQuaternion(axisQuaternion(frozen.forward, rotate(p)), q));
      } else {
        const [a, b] = shape.basis!;
        const radial = subtract(
          (() => {
            const ray = frozen.rayAt(pointer);
            const t = dot(subtract(origin, ray.origin), axis!) / dot(ray.direction, axis!);
            return add(ray.origin, scale(ray.direction, t));
          })(),
          origin
        );
        const rotate = createRingDrag({
          origin,
          a,
          b,
          radius: 70.2 * frozen.unitsAt(origin),
          pointer,
          ringAngle: Number.isFinite(radial[0]) ? Math.atan2(dot(radial, b), dot(radial, a)) : shape.angle!,
          rayAt: frozen.rayAt,
          project: frozen.project
        });
        update = (p) => setOrientation(multiplyQuaternion(axisQuaternion(axis!, rotate(p)), q));
      }
    } else if (mode() === 'scale') {
      const tip = axis ? frozen.project(add(origin, axis)) : center;
      const resize = axis
        ? createAxisScale(center, { x: tip.x - center.x, y: tip.y - center.y }, pointer)
        : createUniformScale(pointer);
      if (!resize) {
        return;
      }

      const dimension = variant() === 'maya' ? [0, 2, 1]['xyz'.indexOf(shape.part[0]!)] : 'xyz'.indexOf(shape.part[0]!);
      update = (p) => {
        const ratio = resize(p);
        setSize3d(initialScale.map((s, i) => s * (!axis || i === dimension ? ratio : 1)) as unknown as Vec3);
      };
    } else if (axis) {
      const tip = frozen.project(add(origin, axis));
      const move = createAxisDrag(origin, axis, { x: tip.x - center.x, y: tip.y - center.y }, pointer);
      if (!move) {
        return;
      }

      update = (p) => setPosition(move(p));
    } else {
      const move = createPlaneDrag(origin, shape.plane!, pointer, frozen.rayAt);
      if (!move) {
        return;
      }

      update = (p) => {
        const next = move(p);
        if (next) {
          setPosition(next);
        }
      };
    }
    const element = event.currentTarget as Element;
    drag = { id: event.pointerId, element, position: origin, orientation: q, scale: initialScale, update };
    setActive(shape.part);
    if (event.isTrusted) {
      element.setPointerCapture(event.pointerId);
    }
  }
  function release() {
    const current = drag;
    drag = undefined;
    if (current?.element.hasPointerCapture(current.id)) {
      current.element.releasePointerCapture(current.id);
    }
  }
  function finish(cancel = false) {
    if (cancel && drag) {
      setPosition(drag.position);
      setOrientation(drag.orientation);
      setSize3d(drag.scale);
    }
    release();
    setActive('');
  }
  function switchMode(next: GizmoMode) {
    finish(true);
    setMode(next);
    setHover('');
  }
  function key(event: KeyboardEvent, shape?: GizmoShape) {
    const tool = ({ w: 'move', e: 'rotate', r: 'scale' } as const)[event.key.toLowerCase() as 'w' | 'e' | 'r'];
    if (tool) {
      event.preventDefault();
      switchMode(tool);
      return;
    }
    if (event.key === 'Escape') {
      finish(true);
      return;
    }
    if (!shape || drag || !event.key.startsWith('Arrow')) {
      return;
    }
    event.preventDefault();
    const amount = (event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -1 : 1) * (event.shiftKey ? 0.3 : 0.1);
    if (mode() === 'rotate') {
      setOrientation((q) => multiplyQuaternion(axisQuaternion(shape.axis || camera().up, amount), q));
    } else if (mode() === 'scale') {
      setSize3d(
        (s) =>
          s.map((v, i) =>
            Math.max(
              0.05,
              v +
                (!shape.axis ||
                i === (variant() === 'maya' ? [0, 2, 1]['xyz'.indexOf(shape.part[0]!)] : 'xyz'.indexOf(shape.part[0]!))
                  ? amount
                  : 0)
            )
          ) as unknown as Vec3
      );
    } else {
      setPosition((p) => add(p, scale(shape.axis || camera().right, amount)));
    }
  }
  makeEventListener(window, 'pointermove', (e) => {
    if (drag?.id === e.pointerId) {
      drag.update(local(e));
    }
  });
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    makeEventListener(window, name, (e) => {
      if (drag?.id === e.pointerId) {
        finish(name !== 'pointerup');
      }
    });
  }
  makeEventListener(window, 'blur', () => finish(true));
  onCleanup(release);
  return (
    <div class={styles.root} onKeyDown={(e) => key(e)}>
      <div ref={setViewport} class={styles.viewport} data-part="viewport">
        <GpuView
          class={styles.canvas}
          state={() => ({
            position: position(),
            orientation: orientation(),
            scale: size3d(),
            mode: mode(),
            variant: variant(),
            active: active() || hover()
          })}
          renderer={createGizmoRenderer}
        />
        <svg class={styles.hits} aria-label="3D transform handles">
          <circle
            data-part="box"
            class={styles.passive}
            cx={camera().project(position()).x}
            cy={camera().project(position()).y}
            r="24"
          />
          <For each={shapes().map((shape) => shape.part)}>
            {(part) => {
              const shape = () => shapes().find((shape) => shape.part === part)!;
              return (
                <g onPointerEnter={() => setHover(part)} onPointerLeave={() => setHover('')}>
                  {part === 'trackball' && (
                    <circle
                      class={styles.fill}
                      cx={shape().grip.x}
                      cy={shape().grip.y}
                      r="65"
                      onPointerDown={(e) => start(e, shape())}
                    />
                  )}
                  <path
                    class={styles.stroke}
                    d={shape()
                      .lines.map((points) => points.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' '))
                      .join(' ')}
                    onPointerDown={(e) => start(e, shape())}
                  />
                  {part.endsWith('plane') && (
                    <polygon
                      class={styles.fill}
                      points={(shape().hitPolygon || shape().lines[0] || []).map((p) => `${p.x},${p.y}`).join(' ')}
                      onPointerDown={(e) => start(e, shape())}
                    />
                  )}
                  <circle
                    class={styles.passive}
                    data-part={`${part}-end`}
                    cx={camera().project(position()).x + (shape().grip.x - camera().project(position()).x) * 1.3}
                    cy={camera().project(position()).y + (shape().grip.y - camera().project(position()).y) * 1.3}
                    r="1"
                  />
                  <circle
                    data-part={part}
                    class={styles.fill}
                    cx={shape().grip.x}
                    cy={shape().grip.y}
                    r={part === 'trackball' ? 12 : 7}
                    tabindex="0"
                    role="button"
                    aria-label={part.replaceAll('-', ' ')}
                    onFocus={() => setHover(part)}
                    onBlur={() => setHover('')}
                    onPointerDown={(e) => start(e, shape())}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      key(e, shape());
                    }}
                  />
                </g>
              );
            }}
          </For>
        </svg>
        <div class={styles.tools} role="toolbar" aria-label="Transform mode">
          <For each={['move', 'rotate', 'scale'] as const}>
            {(tool) => (
              <button
                data-part={{ move: 'mode-move', rotate: 'mode-rotate', scale: 'mode-scale' }[tool]}
                aria-label={tool}
                title={`${tool} (${{ move: 'W', rotate: 'E', scale: 'R' }[tool]})`}
                aria-pressed={mode() === tool ? 'true' : 'false'}
                onClick={() => switchMode(tool)}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  {tool === 'move' ? (
                    <path d="M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4" />
                  ) : tool === 'rotate' ? (
                    <path d="M20 10a8 8 0 1 0-1 8M20 3v7h-7" />
                  ) : (
                    <path d="M4 20 20 4M12 4h8v8M4 13v7h7" />
                  )}
                </svg>
              </button>
            )}
          </For>
        </div>
        <button
          data-hint
          data-part="reset"
          class={styles.reset}
          onClick={() => {
            finish();
            setPosition([0, 0, 0]);
            setOrientation([0, 0, 0, 1]);
            setSize3d([1, 1, 1]);
            setMode('move');
          }}
        >
          Reset
        </button>
      </div>
      <output data-hint data-part="readout">
        {position()
          .map((v) => v.toFixed(2))
          .join(' · ')}{' '}
        /{' '}
        {size3d()
          .map((v) => v.toFixed(2))
          .join(' × ')}
      </output>
      <small data-hint>W move · E rotate · R scale · Tab + arrows · Esc cancels</small>
    </div>
  );
}
