import { createContext, createEffect, onCleanup, Show, useContext } from 'solid-js';
import type { SurfaceFace } from '@app-game/paint-core/composition/surfaceRecipe';
import type { PaintSession } from '../../features/session';
import type { FaceMode } from '../../features/developer/createDeveloperSettings';

/** Board-owned registration keeps layout reads and overlay updates together. */
export const FaceBoardContext = createContext<ReturnType<typeof createFaceBoard> | null>(null);

/** Decorative, pointer-transparent presentation over the surrounding DOM face. */
export function GpuFace(props: { recipe: string; data?: unknown; inset?: string }) {
  const board = useContext(FaceBoardContext);
  if (!board) {
    return null;
  }

  return (
    <Show when={board.enabled()}>
      <MountedFace board={board} recipe={props.recipe} data={props.data} inset={props.inset} />
    </Show>
  );
}

function MountedFace(props: {
  board: ReturnType<typeof createFaceBoard>;
  recipe: string;
  data: unknown;
  inset?: string;
}) {
  const board = props.board;
  const anchor = document.createElement('span');
  anchor.setAttribute('aria-hidden', 'true');
  anchor.style.cssText = 'position:absolute;inset:0;pointer-events:none;overflow:hidden';
  if (props.inset) {
    anchor.style.inset = props.inset;
  }
  const face: Anchor = { anchor, recipe: props.recipe, data: undefined, revision: 0, id: crypto.randomUUID() };
  const detach = board.attach(face);
  onCleanup(detach);
  createEffect(
    () => props.data,
    (value) => {
      face.data = value;
      face.revision++;
      board.invalidate();
    }
  );
  return anchor;
}

type Anchor = { id: string; revision: number; anchor: HTMLElement; recipe: string; data: unknown };
type Target = { id: string; canvas: HTMLCanvasElement; previous?: string };

/** Collects geometry after layout changes and discards every presentation element at an engine boundary. */
export function createFaceBoard(session: PaintSession) {
  const faces = new Set<Anchor>();
  let invalidate = () => {};
  createEffect(
    () => ({
      mode: session.developer.faceMode(),
      ready: session.engine.canEdit(),
      generation: session.engine.session()
    }),
    ({ mode, ready }) => {
      if (ready && mode !== 'dom') {
        const board = mount(mode);
        invalidate = board.schedule;
        board.schedule();
        return () => {
          invalidate = () => {};
          board.destroy();
        };
      }
    }
  );

  return {
    enabled: () => session.developer.faceMode() !== 'dom' && session.engine.canEdit(),
    settings: session.developer,
    workerEnabled: () => session.engine.mode() === 'worker',
    switching: session.engine.switching,
    setWorkerEnabled: session.setWorkerEnabled,
    invalidate: () => invalidate(),
    attach(face: Anchor) {
      faces.add(face);
      invalidate();
      return () => {
        faces.delete(face);
        invalidate();
      };
    }
  };

  function mount(mode: Exclude<FaceMode, 'dom'>) {
    const targets = new Map<HTMLElement, Target>();
    const observed = new Map<Element, boolean>();
    const intersection = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (observed.has(entry.target)) {
          observed.set(entry.target, entry.isIntersecting);
        }
      }
      schedule();
    });
    let frame = 0;
    const resize = new ResizeObserver(schedule);
    const mutation = new MutationObserver(schedule);
    mutation.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'open']
    });
    const controller = new AbortController();
    for (const type of ['scroll', 'resize', 'transitionend']) {
      window.addEventListener(type, schedule, { capture: true, passive: true, signal: controller.signal });
    }
    function observeDpr() {
      const resolution = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
      resolution.addEventListener(
        'change',
        () => {
          observeDpr();
          schedule();
        },
        { once: true, signal: controller.signal }
      );
    }
    observeDpr();

    function schedule() {
      if (!frame) {
        frame = requestAnimationFrame(layout);
      }
    }

    function layout() {
      frame = 0;
      const overlay = mode === 'gpu-overlay';
      const dpr = window.devicePixelRatio;
      const width = Math.round(innerWidth * dpr);
      const height = Math.round(innerHeight * dpr);
      const layouts = new Map<HTMLElement, { faces: SurfaceFace[]; signature: string }>();
      const anchors = new Set<Element>();
      for (const { anchor, recipe, data, id, revision } of faces) {
        anchors.add(anchor);
        if (!observed.has(anchor)) {
          observed.set(anchor, false);
          intersection.observe(anchor);
          resize.observe(anchor);
        }
        if (!observed.get(anchor) || !anchor.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
          continue;
        }
        const rect = anchor.getBoundingClientRect();
        const x = Math.round(rect.left * dpr);
        const y = Math.round(rect.top * dpr);
        const w = Math.round(rect.right * dpr) - x;
        const h = Math.round(rect.bottom * dpr) - y;
        if (
          w < 1 ||
          h < 1 ||
          rect.right <= 0 ||
          rect.bottom <= 0 ||
          rect.left >= innerWidth ||
          rect.top >= innerHeight
        ) {
          continue;
        }
        if (overlay && (x < 0 || y < 0 || x + w > width || y + h > height || !uncovered(anchor, rect))) {
          continue;
        }
        const host = overlay ? ((document.fullscreenElement as HTMLElement | null) ?? document.body) : anchor;
        const layout = layouts.get(host) ?? { faces: [], signature: '' };
        layout.faces.push({ recipe, dpr, props: data, x: overlay ? x : 0, y: overlay ? y : 0, width: w, height: h });
        layout.signature += [id, revision, dpr, overlay ? x : 0, overlay ? y : 0, w, h].join(',');
        layouts.set(host, layout);
      }

      for (const anchor of observed.keys()) {
        if (!anchors.has(anchor)) {
          intersection.unobserve(anchor);
          resize.unobserve(anchor);
          observed.delete(anchor);
        }
      }
      for (const [host, target] of targets) {
        if (!layouts.has(host)) {
          release(target);
          targets.delete(host);
        }
      }
      for (const [host, { faces, signature }] of layouts) {
        let target = targets.get(host);
        if (!target) {
          const canvas = document.createElement('canvas');
          canvas.setAttribute('aria-hidden', 'true');
          canvas.style.cssText = overlay
            ? 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:2147483646'
            : 'display:block;width:100%;height:100%;pointer-events:none';
          host.append(canvas);
          target = { id: crypto.randomUUID(), canvas };
          targets.set(host, target);
          session.engine.send({ type: 'surface/register', id: target.id, canvas });
        }
        const state = { width: overlay ? width : faces[0]!.width, height: overlay ? height : faces[0]!.height, faces };
        const next = [state.width, state.height, signature].join('|');
        if (next !== target.previous) {
          target.previous = next;
          session.engine.send({ type: 'surface/update', id: target.id, ...state });
        }
      }
    }

    function release(target: Target) {
      session.engine.send({ type: 'surface/release', id: target.id });
      target.canvas.remove();
    }

    return {
      schedule,
      destroy() {
        cancelAnimationFrame(frame);
        controller.abort();
        mutation.disconnect();
        resize.disconnect();
        intersection.disconnect();
        for (const target of targets.values()) {
          release(target);
        }
      }
    };
  }
}

/** Hide the overlay face if another plate or menu covers a sampled point. The DOM face remains underneath. */
function uncovered(anchor: HTMLElement, rect: DOMRect) {
  return [
    [0.5, 0.5],
    [0.05, 0.05],
    [0.95, 0.05],
    [0.05, 0.95],
    [0.95, 0.95]
  ].every(([x, y]) =>
    anchor.parentElement?.contains(document.elementFromPoint(rect.left + rect.width * x!, rect.top + rect.height * y!))
  );
}
