import type { JSX } from '@solidjs/web';
import { createSignal, For, Show, untrack } from 'solid-js';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { categoryIcons, CategoryPane, createCategoryChoice } from './BrushCategories';
import editorStyles from './BrushEditor.module.css';
import type { BrushView } from './brushView';
import styles from './CompactBrushSettings.module.css';

/**
 * The brush studio's categories and rows for a panel beside the drawing, narrow enough to leave the drawing in view.
 * Two looks, tried against each other:
 *
 * - `sections`: every category one under another, each folding under its name and status, several open at once;
 * - `tabs`: a column of the categories' icons beside the rows of the chosen one.
 *
 * The rows, their groups and the host's own number rows are `BrushStudio`'s. `pen` adds the pen's pressure, whose page
 * the host opens. Fills its parent and scrolls inside it.
 */
export function CompactBrushSettings(props: {
  look: 'sections' | 'tabs';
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
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set([untrack(chosen).id]));
  const Rows = (own: { category: ReturnType<typeof chosen> }): JSX.Element => (
    <CategoryPane
      plain
      class={styles.rows}
      category={own.category}
      brush={props.brush}
      hostRow={props.hostRow}
      onChange={props.onChange}
      onBack={() => {}}
    />
  );

  return (
    <div class={[editorStyles.frame, editorStyles.studio, styles.settings]} data-look={props.look}>
      <Show
        when={props.look === 'sections'}
        fallback={
          <>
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
                  <button type="button" aria-label="Pen pressure" title="Pen pressure" onClick={() => pen().onOpen()}>
                    <SketchIcon name="pressure" size={20} />
                  </button>
                )}
              </Show>
            </nav>
            <div class={styles.page}>
              <h3>{chosen().label}</h3>
              <Rows category={chosen()} />
            </div>
          </>
        }
      >
        <For each={categories()}>
          {(category) => (
            <div class={styles.section}>
              <button
                type="button"
                class={styles.heading}
                aria-expanded={open().has(category.id) ? 'true' : 'false'}
                onClick={() => {
                  const next = new Set(open());
                  if (!next.delete(category.id)) {
                    next.add(category.id);
                    props.onCategory?.(category.id);
                  }

                  setOpen(next);
                }}
              >
                <SketchIcon name={categoryIcons[category.id] ?? 'brush'} size={20} />
                <span>{category.label}</span>
                <small>{category.status(props.brush)}</small>
                <SketchIcon name={open().has(category.id) ? 'down' : 'right'} size={14} />
              </button>
              <Show when={open().has(category.id)}>
                <Rows category={category} />
              </Show>
            </div>
          )}
        </For>
        <Show when={props.pen}>
          {(pen) => (
            <button type="button" class={styles.heading} onClick={() => pen().onOpen()}>
              <SketchIcon name="pressure" size={20} />
              <span>Pen pressure</span>
              <small>{pen().status}</small>
              <SketchIcon name="right" size={14} />
            </button>
          )}
        </Show>
      </Show>
    </div>
  );
}
