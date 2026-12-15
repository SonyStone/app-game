import { ViewCube, type ViewOrientation } from '@app-game/solid-view-cube';
import '@app-game/solid-view-cube/style.css';
import { createEffect, createSignal } from 'solid-js';
import { GpuView } from '../../src/gpu/GpuView';
import { createViewportRenderer } from '../../src/gpu/mesh3d/sceneRenderer';
import styles from './Demo.module.css';

/** Package-backed camera control and a lit GPU viewport sharing the complete orientation. */
export default function Demo() {
  const home: ViewOrientation = {
    direction: [1 / Math.sqrt(3), -1 / Math.sqrt(3), 1 / Math.sqrt(3)],
    up: [-1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)]
  };
  const [orientation, setOrientation] = createSignal(home);
  const [host, setHost] = createSignal<HTMLDivElement>();
  const [action, setAction] = createSignal('Saved view');
  // Annotate the package's native buttons for anatomy and story targeting, without proxy controls.
  createEffect(host, (element) => {
    const front = element?.querySelector('[aria-label="Front view"]')?.parentElement;
    for (const [label, part] of [
      ['Front view', 'face'],
      ['Top Front view', 'edge'],
      ['Top Front Right view', 'corner']
    ]) {
      front?.querySelector(`[aria-label="${label}"]`)?.setAttribute('data-part', part!);
    }
    element?.querySelector('[aria-label="Home"]')?.setAttribute('data-part', 'home');
    element?.querySelector('[aria-label="Rotate view clockwise"]')?.setAttribute('data-part', 'roll');
  });

  return (
    <div class={styles.root}>
      <div
        class={styles.scene}
        data-part="scene"
        role="img"
        aria-label="Lit objects and floor grid following the camera"
      >
        <GpuView class={styles.canvas} state={orientation} renderer={createViewportRenderer} />
      </div>
      <div ref={setHost} class={styles.cube} data-part="cube">
        <ViewCube
          size={144}
          orientation={orientation()}
          snap
          onNavigate={(request) => {
            if ('phase' in request && (request.phase === 'end' || request.phase === 'cancel')) {
              return;
            }
            setOrientation(request.orientation);
            setAction(request.source === 'preset' ? 'Preset view' : request.source.replaceAll('-', ' '));
          }}
          onHome={() => {
            setOrientation(home);
            setAction('Saved view');
          }}
        />
      </div>
      <footer class={styles.footer} data-hint>
        <span data-part="status" role="status">
          {action()}
        </span>
        <span>Click a face · Drag to orbit</span>
      </footer>
    </div>
  );
}
