import { adjustmentNames, type AdjustmentKind } from '@app-game/paint-core/adjustments';
import { For, Show } from 'solid-js';
import { AdjustmentPage, resetSettings } from './AdjustmentPage';
import type { LayersModel } from './layersModel';
import styles from './LayersStrip.module.css';

/**
 * Recolors the active layer or folder of `model`: offers the adjustments, puts the chosen one on it, clipped to it, and
 * goes on to its settings, since the new adjustment is then the active layer. On an active adjustment it opens on the
 * settings at once. One Photoshop made that Paint cannot edit offers the adjustments, too.
 */
export function AdjustPopup(props: { model: LayersModel }) {
  const active = () => props.model.activeLayer();
  const settings = () => active()?.adjustment?.settings;

  return (
    <div class={styles.adjustPopup}>
      <Show
        when={settings()}
        fallback={
          <>
            <div class={styles.subHeader}>
              <h3 class={styles.popTitle}>Adjust {active()?.name}</h3>
            </div>
            <div class={styles.lightToggleGrid} role="group" aria-label="Add adjustment">
              <For each={adjustmentKinds}>
                {(kind) => (
                  <button
                    type="button"
                    class={styles.lightToggleTile}
                    disabled={!props.model.ready() || !active()}
                    onClick={() => props.model.adjustments?.add(active()!.id, kind)}
                  >
                    {adjustmentNames[kind]}
                  </button>
                )}
              </For>
            </div>
          </>
        }
      >
        {(current) => (
          <>
            <div class={styles.subHeader}>
              <h3 class={styles.popTitle}>{adjustmentNames[current().kind]}</h3>
              <button
                type="button"
                class={styles.popBack}
                onClick={() => props.model.adjustments?.set(active()!.id, resetSettings(current()))}
              >
                Reset
              </button>
            </div>
            <AdjustmentPage
              settings={current()}
              onPreview={(next) => props.model.adjustments?.preview(active()!.id, next)}
              onCommit={(next) => props.model.adjustments?.set(active()!.id, next)}
            />
          </>
        )}
      </Show>
    </div>
  );
}

const adjustmentKinds = Object.keys(adjustmentNames) as AdjustmentKind[];
