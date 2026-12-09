import { makeEventListener } from '@solid-primitives/event-listener';
import { makeIntersectionObserver } from '@solid-primitives/intersection-observer';
import { makeResizeObserver } from '@solid-primitives/resize-observer';
import { createContext, createEffect, createRoot, onCleanup, Show, useContext } from 'solid-js';
import { createFaceHost, type FaceLayout } from '../../features/gpu-faces/createFaceHost';
import { faceRect } from '../../features/gpu-faces/faceRect';
import type { PaintSession } from '../../features/session';

/** Registers decorative faces with the surrounding LEGO board. */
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
  const face: Anchor = { anchor, recipe: '', data: undefined, revision: 0, id: crypto.randomUUID() };
  onCleanup(board.attach(face));
  createEffect(
    () => ({ recipe: props.recipe, data: props.data, inset: props.inset }),
    ({ recipe, data, inset }) => {
      anchor.dataset.gpuFace = recipe;
      anchor.style.inset = inset ?? '0';
      face.recipe = recipe;
      face.data = data;
      face.revision++;
      board.invalidate();
    }
  );
  return anchor;
}

type Anchor = { id: string; revision: number; anchor: HTMLElement; recipe: string; data: unknown };

/** Coalesces layout changes into one measure per frame and supplies the resulting rectangles to the face host. */
export function createFaceBoard(session: Pick<PaintSession, 'canvas' | 'setWorkerEnabled'> & {
  developer: Pick<PaintSession['developer'], 'faceMode' | 'setFaceMode'>;
  engine: Pick<PaintSession['engine'], 'mode' | 'switching'>;
}) {
  const mode = session.developer.faceMode;
  const host = createFaceHost({ mode, source: session.canvas });
  const faces = new Set<Anchor>();
  let schedule = () => {};

  createEffect(mode, (current) => {
    if (current === 'dom') {
      return;
    }

    const overlay = current === 'gpu-overlay';
    return createRoot((dispose) => {
      schedule = observeFaceLayout(faces, layout);
      schedule();
      return () => {
        schedule = () => {};
        dispose();
        host.update(new Map(), overlay);
      };
    });

    function layout(visible: ReadonlyMap<Element, boolean>) {
      const dpr = window.devicePixelRatio;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const width = Math.round(viewport.width * dpr);
      const height = Math.round(viewport.height * dpr);
      const layouts = new Map<HTMLElement, FaceLayout>();
      for (const { anchor, recipe, data, id, revision } of faces) {
        if (!visible.get(anchor) || !anchor.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
          continue;
        }

        const bounds = anchor.getBoundingClientRect();
        const rect = faceRect(bounds, viewport, dpr, overlay);
        if (!rect || (overlay && !uncovered(anchor, bounds))) {
          continue;
        }

        const parent = overlay ? (document.fullscreenElement ?? document.body) : anchor;
        if (!(parent instanceof HTMLElement)) {
          continue;
        }

        const layout = layouts.get(parent) ?? {
          faces: [],
          signature: '',
          width: overlay ? width : rect.width,
          height: overlay ? height : rect.height
        };
        layout.faces.push({ recipe, props: data, ...rect });
        layout.signature += `${id},${revision},${rect.x},${rect.y},${rect.width},${rect.height}|`;
        layouts.set(parent, layout);
      }

      host.update(layouts, overlay);
    }
  });

  return {
    enabled: () => mode() !== 'dom',
    settings: session.developer,
    workerEnabled: () => session.engine.mode() === 'worker',
    switching: session.engine.switching,
    setWorkerEnabled: session.setWorkerEnabled,
    /** Schedules a geometry and occlusion check after the current DOM updates. */
    invalidate: () => schedule(),
    /** Registers an anchor until its owning face unmounts. */
    attach(face: Anchor) {
      faces.add(face);
      schedule();
      return () => {
        faces.delete(face);
        schedule();
      };
    }
  };
}

function observeFaceLayout(faces: ReadonlySet<Anchor>, layout: (visible: ReadonlyMap<Element, boolean>) => void) {
  const visible = new Map<Element, boolean>();
  let frame: number | undefined;
  let stopped = false;
  const resize = makeResizeObserver(invalidate);
  const intersection = makeIntersectionObserver([], (entries) => {
    for (const entry of entries) {
      if (visible.has(entry.target)) {
        visible.set(entry.target, entry.isIntersecting);
      }
    }

    invalidate();
  });
  for (const event of ['scroll', 'resize', 'transitionend']) {
    makeEventListener(window, event, invalidate, { capture: true, passive: true });
  }

  makeEventListener(document, 'fullscreenchange', invalidate);

  // The DPR query must be replaced each time it fires, including changes between monitors at the same CSS size.
  const controller = new AbortController();
  observeDpr();

  onCleanup(() => {
    stopped = true;
    if (frame !== undefined) {
      cancelAnimationFrame(frame);
    }

    controller.abort();
  });
  return invalidate;

  function invalidate() {
    if (frame === undefined && !stopped) {
      frame = requestAnimationFrame(measure);
    }
  }

  function measure() {
    frame = undefined;
    const anchors = new Set<Element>();
    for (const { anchor } of faces) {
      anchors.add(anchor);
      if (!visible.has(anchor)) {
        visible.set(anchor, false);
        resize.observe(anchor);
        intersection.add(anchor);
      }
    }

    for (const anchor of visible.keys()) {
      if (!anchors.has(anchor)) {
        resize.unobserve(anchor);
        intersection.remove(anchor);
        visible.delete(anchor);
      }
    }

    layout(visible);
  }

  function observeDpr() {
    const resolution = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
    resolution.addEventListener('change', () => {
      observeDpr();
      invalidate();
    }, { once: true, signal: controller.signal });
  }
}

/** Hide the overlay face if another plate or menu covers a sampled point. The DOM face remains underneath. */
function uncovered(anchor: HTMLElement, rect: DOMRect) {
  return hitPoints.every(([x, y]) =>
    anchor.parentElement?.contains(document.elementFromPoint(rect.left + rect.width * x, rect.top + rect.height * y))
  );
}

const hitPoints = [[0.5, 0.5], [0.05, 0.05], [0.95, 0.05], [0.05, 0.95], [0.95, 0.95]] as const;
