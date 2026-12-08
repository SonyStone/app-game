import { Show } from 'solid-js';
import { LayersStripPart, layersStripTheme } from '@app-game/paint/lego/layers-strip';
import { createMockLayers, prototypeLayersModel } from './mockLayers';
import styles from './LayersPrototype.module.css';

/** Interactive PSD-style layer strip with a simulated canvas overlay for the selected mask. */
export function LayersPrototype() {
  const layers = createMockLayers();
  const model = prototypeLayersModel(layers);

  return (
    <div class={`${layersStripTheme} ${styles.stage}`}>
      <div class={styles.panel}>
        <LayersStripPart model={model} wide interactive />
      </div>
      <Show when={layers.target() === 'mask' && layers.maskOverlay()}>
        <div class={styles.rubylithOverlay} data-rubylith-overlay="" aria-hidden="true" />
      </Show>
    </div>
  );
}
