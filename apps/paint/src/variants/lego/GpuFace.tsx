import { makeEventListener } from '@solid-primitives/event-listener';
import { makeIntersectionObserver } from '@solid-primitives/intersection-observer';
import { makeResizeObserver } from '@solid-primitives/resize-observer';
import { createContext, createEffect, createRoot, getOwner, runWithOwner, onCleanup, Show, untrack, useContext } from 'solid-js';
import {
  createFaceHost,
  type FaceLayout,
  faceRect,
  observeMainCanvas,
  observeWorkerCanvas
} from '../../features/gpu-faces';
import type { PaintSession } from '../../features/session';
import styles from './LegoStudio.module.css';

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
export function createFaceBoard(session: {
  host: Pick<PaintSession['host'], 'canvas' | 'size'> & {
    developer: Pick<PaintSession['host']['developer'], 'faceMode' | 'setFaceMode'>;
  };
  document: Pick<PaintSession['document'], 'setWorkerEnabled'> & {
    engine: Pick<PaintSession['document']['engine'], 'mode' | 'switching'>;
  };
  commands: {
    operators: Pick<PaintSession['commands']['operators'], 'dispatch'>;
  };
}) {
  const mode = session.host.developer.faceMode;
  const host = createFaceHost({
    mode,
    source: session.host.canvas,
    observeSource(canvas, receive, size) {
      return untrack(session.document.engine.mode) === 'main'
        ? observeMainCanvas(canvas, receive, size, () => untrack(() => {
          // The connection drops commands while it switches; report that so the overview asks again later. Right
          // after a switch request `switching()` may still read false until Solid flushes; such a dropped request
          // waits for the next natural present instead.
          if (session.document.engine.switching()) {
            return false;
          }

          void session.commands.operators.dispatch('camera.present', undefined, { source: 'session' });
          return true;
        }))
        : { stop: observeWorkerCanvas(canvas, receive) };
    }
  });
  // Reserve a child scope for resources mounted later by the mode effect.
  const owner = createRoot(() => getOwner());
  const faces = new Set<Anchor>();
  let schedule = () => {};

  createEffect(mode, (current) => {
    if (current === 'dom') {
      return;
    }

    return runWithOwner(owner, () => createRoot((dispose) => {
      schedule = observeFaceLayout(faces, layout);
      schedule();
      return () => {
        schedule = () => {};
        dispose();
        host.update(new Map());
      };
    }));

    function layout(visible: ReadonlyMap<Element, boolean>) {
      const dpr = window.devicePixelRatio;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const layouts = new Map<HTMLElement, FaceLayout>();
      const boards = new Map<HTMLElement, ReturnType<typeof measureBoard>>();
      for (const { anchor, recipe, data, id, revision } of faces) {
        if (!visible.get(anchor) || !anchor.checkVisibility({ visibilityProperty: true, opacityProperty: true })) {
          continue;
        }

        const bounds = anchor.getBoundingClientRect();
        // Previews outside the board follow their own stacking and clipping, even in shared-canvas mode.
        const board = current === 'gpu-overlay' ? anchor.closest<HTMLElement>(boardSelector) : null;
        const measured = board && (boards.get(board) ?? measureBoard(board));
        let area = viewport;
        let relative = bounds;
        if (board && measured) {
          const { frame } = measured;
          boards.set(board, measured);
          area = frame;
          relative = new DOMRect(bounds.left - frame.left, bounds.top - frame.top, bounds.width, bounds.height);
        }

        const rect = faceRect(relative, area, dpr, !!board);
        if (!rect || (measured && isCovered(measured.stack, anchor, bounds))) {
          continue;
        }

        const parent = board ?? anchor;
        const layout = layouts.get(parent) ?? {
          faces: [],
          signature: '',
          overlay: !!board,
          width: board ? Math.round(area.width * dpr) : rect.width,
          height: board ? Math.round(area.height * dpr) : rect.height
        };
        layout.faces.push({ recipe, props: data, ...rect });
        layout.signature += `${id},${revision},${rect.x},${rect.y},${rect.width},${rect.height}|`;
        layouts.set(parent, layout);
      }

      host.update(layouts);
    }
  });

  return {
    enabled: () => mode() !== 'dom',
    settings: session.host.developer,
    workerEnabled: () => session.document.engine.mode() === 'worker',
    switching: session.document.engine.switching,
    setWorkerEnabled: session.document.setWorkerEnabled,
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

/** Measures each plate and chrome element once, including elements that are transparent to pointer hit-testing. */
function measureBoard(board: HTMLElement) {
  const stack = new Map<Element, { order: number; zIndex: number; surfaces: DOMRect[] }>();
  for (const element of board.children) {
    if (element.matches(boardUnderlaySelector)) {
      continue;
    }

    const style = getComputedStyle(element);
    if (style.visibility !== 'hidden' && style.opacity !== '0') {
      const regions = element.matches(plateSelector) ? [...element.querySelectorAll('[data-panel-region]')] : [];
      stack.set(element, {
        order: stack.size,
        zIndex: Number(style.zIndex) || 0,
        surfaces: (regions.length ? regions : [element]).map((surface) => surface.getBoundingClientRect())
      });
    }
  }

  return { frame: board.getBoundingClientRect(), stack };
}

/**
 * An overlap with a higher plate or board chrome falls back to the DOM face and its native stacking.
 * The stack measures only direct children of `.board`. The `.selection` box already masks the selected face,
 * so nested plate chrome such as the `.corner` resize handle can use native DOM stacking.
 */
function isCovered(stack: ReturnType<typeof measureBoard>['stack'], anchor: HTMLElement, rect: DOMRect) {
  const plate = anchor.closest(plateSelector);
  const layer = plate && stack.get(plate);
  if (!layer) {
    return false;
  }

  for (const { order, zIndex, surfaces } of stack.values()) {
    const above = zIndex > layer.zIndex || (zIndex === layer.zIndex && order > layer.order);
    if (above && surfaces.some((bounds) =>
      bounds.width > 0 && bounds.height > 0 &&
      bounds.left < rect.right && bounds.right > rect.left && bounds.top < rect.bottom && bounds.bottom > rect.top
    )) {
      return true;
    }
  }

  return false;
}

const boardSelector = `.${styles.board}`;
const plateSelector = `.${styles.panel}`;
const boardUnderlaySelector = `.${styles.bare}, .${styles.plateContour}, canvas[data-gpu-faces='overlay']`;
