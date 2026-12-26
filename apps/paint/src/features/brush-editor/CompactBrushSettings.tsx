import { For, Show } from 'solid-js';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { categoryIcons, CategoryPane, createCategoryChoice } from './BrushCategories';
import editorStyles from './BrushEditor.module.css';
import type { BrushView } from './brushView';
import styles from './CompactBrushSettings.module.css';

/**
 * The brush studio's categories and rows for a panel beside the drawing, narrow enough to leave the drawing in view.
 * A column of the categories' icons stands beside the rows of the chosen one.
 *
 * The rows, their groups and the host's own number rows are `BrushStudio`'s. `pen` adds the pen's pressure, whose page
 * the host opens. Fills its parent and scrolls inside it.
 */
export function CompactBrushSettings(props: {
  brush: BrushView;
  onChange: (text: string) => void;
  hostRow?: Parameters<typeof CategoryPane>[0]['hostRow'];
  /** The category open at first; the first by default. */
  startCategory?: string;
  /** Called with each category the user opens. */
  onCategory?: (id: string) => void;
  pen?: { status: string; onOpen: () => void };
}) {
  const { categories, chosen, choose } = createCategoryChoice(props);

  return (
    <div class={[editorStyles.frame, editorStyles.studio, styles.settings]}>
      <nav class={styles.tabs} aria-label="Brush setting categories">
        <For each={categories()}>
          {(category) => (
            <button
              type="button"
              aria-label={category.label}
              aria-current={chosen() === category ? 'true' : undefined}
              title={category.label}
              data-off={category.status(props.brush) === 'Off' ? '' : undefined}
              onClick={() => {
                choose(category);
                props.onCategory?.(category.id);
              }}
            >
              <SketchIcon name={categoryIcons[category.id] ?? 'brush'} size={20} />
            </button>
          )}
        </For>
        <Show when={props.pen}>
          {(pen) => (
            <button
              type="button"
              aria-label="Pen pressure"
              title={`Pen pressure: ${pen().status}`}
              onClick={() => pen().onOpen()}
            >
              <SketchIcon name="pressure" size={20} />
            </button>
          )}
        </Show>
      </nav>
      <div class={styles.page}>
        <h3>{chosen().label}</h3>
        <CategoryPane
          plain
          class={styles.rows}
          category={chosen()}
          brush={props.brush}
          hostRow={props.hostRow}
          onChange={props.onChange}
          onBack={() => {}}
        />
      </div>
    </div>
  );
}
