import { attachNavigationPuck, createNavigationPuck, NavigationPuck } from '@app-game/navigation-puck';
import { createEventListener } from '@solid-primitives/event-listener';
import { createResizeObserver } from '@solid-primitives/resize-observer';
import { createSignal, onSettled, Show } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createDocumentRenderer } from '../../src/gpu/document/documentRenderer';
import styles from './Demo.module.css';

/** Shared navigation controls applied to a document, with client-space camera coordinates. */
export default function NavigationPuckDemo() {
  let root!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let inside = false;
  const [bounds, setBounds] = createSignal({ left: 0, top: 0, width: 240, height: 240 });
  const [camera, setCamera] = createSignal({ x: 0, y: 0, scale: 1, angle: 0 });
  const measure = () => {
    const { left, top, width, height } = root.getBoundingClientRect();
    setBounds({ left, top, width, height });
  };
  const navigation = createNavigationPuck({
    viewport: bounds,
    mode: () => '2d',
    rotation: () => camera().angle,
    size: 180,
    transform: (gesture) => {
      const box = bounds();
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      setCamera((previous) => {
        const scale = Math.max(0.2, Math.min(5, previous.scale * gesture.scale));
        const factor = scale / previous.scale;
        const x = previous.x - (gesture.from.x - cx);
        const y = previous.y - (gesture.from.y - cy);
        const cos = Math.cos(gesture.rotation);
        const sin = Math.sin(gesture.rotation);
        return {
          x: gesture.to.x - cx + factor * (cos * x - sin * y),
          y: gesture.to.y - cy + factor * (sin * x + cos * y),
          scale,
          angle: previous.angle + gesture.rotation
        };
      });
    },
    orbit: () => {}
  });
  createEventListener(
    window,
    'pointermove',
    (event) => {
      inside = root?.contains(event.target as Node) ?? false;
    },
    { capture: true }
  );
  // The story runner currently emits capture loss as MouseEvent, without a pointerId.
  // Ignore that malformed event; real PointerEvents still reach the package's cancellation handlers.
  createEventListener(
    window,
    'lostpointercapture',
    (event) => {
      if (root?.contains(event.target as Node) && !Number.isFinite(event.pointerId)) {
        event.stopImmediatePropagation();
      }
    },
    { capture: true }
  );
  onSettled(() => {
    measure();
    return attachNavigationPuck(canvas, navigation, {
      busy: () => false,
      ready: () => inside || root.contains(document.activeElement),
      surface: () => root,
      onOpen: measure
    });
  });
  createResizeObserver(
    () => root,
    () => {
      measure();
      navigation.close();
    }
  );

  return (
    <div
      ref={(element) => {
        root = element;
      }}
      class={styles.root}
    >
      <canvas
        ref={(element) => {
          canvas = element;
        }}
        class={styles.canvas}
        tabindex={0}
        data-part="surface"
        aria-label="Navigation canvas. Hold Space or press V, then drag a puck zone. Right click also opens it."
      />
      <div class={styles.scene} data-part="document">
        <GpuView
          class={styles.gpu}
          renderer={createDocumentRenderer}
          state={() => ({
            ...camera(),
            backdrop: 'paint' as const,
            rotation: camera().angle,
            centered: true,
            pages: [{ x: -90, y: -100, width: 180, height: 200 }]
          })}
        />
      </div>
      <span data-hint class={styles.hint}>
        Space: hold · V: once · pen side: pin
      </span>
      <button
        class={styles.launcher}
        aria-label="Open navigation puck"
        data-part="launcher"
        onClick={() => {
          measure();
          canvas.focus({ preventScroll: true });
          navigation.open();
        }}
      >
        ⤧
      </button>
      <div class={styles.host} style={{ '--left': `${bounds().left}px`, '--top': `${bounds().top}px` }}>
        <NavigationPuck navigation={navigation} focusTarget={() => canvas} />
      </div>
      <Show when={navigation.center()}>
        {(center) => (
          <div
            class={styles.targets}
            data-part="puck"
            style={{
              left: `${center().x - bounds().left}px`,
              top: `${center().y - bounds().top}px`,
              width: `${navigation.diameter()}px`,
              height: `${navigation.diameter()}px`
            }}
          >
            <span class={styles.panTarget} data-part="pan" />
            <span class={styles.zoomTarget} data-part="zoom" />
            <span class={styles.rotateTarget} data-part="rotate" />
          </div>
        )}
      </Show>
      <output data-hint class={styles.status} data-part="status" aria-live="off">
        {Math.round(camera().scale * 100)}% · {Math.round((camera().angle * 180) / Math.PI)}°
        <span>
          {navigation.activeAction() ??
            (navigation.pinned()
              ? 'Pinned'
              : navigation.held()
                ? 'Held'
                : navigation.center()
                  ? 'One operation'
                  : 'Right click to navigate')}
        </span>
      </output>
    </div>
  );
}
