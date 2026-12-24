import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, Show, untrack } from 'solid-js';
import { SettingsSplit } from '../../shared/ui/SettingsList';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { watchTapTargets } from '../../shared/ui/watchTapTargets';
import { CategoryPane, CategorySidebar, createCategoryChoice } from './BrushCategories';
import styles from './BrushEditor.module.css';
import type { BrushView } from './brushView';

/**
 * The brush studio: the brush editor's settings over the whole screen, for building a brush, laid out as Procreate's
 * Brush Studio. In landscape, three columns: the brush's name, a stroke preview and the categories; the chosen
 * category's rows; and a drawing pad (the caller's `pad`) taking the remaining half, with Cancel and Done at its top
 * right. In portrait the pad lies across the top and the two columns share the space under it. Narrower than 700 px,
 * one part shows at a time: the categories, a category's rows, or the pad. The categories and the chosen category's
 * settings share one plate, a hairline between them (`SettingsSplit`); the chosen category lies on an accent pill that
 * slides to the next one chosen (`SettingsList`). Where the plate is too narrow for both, about 500 px, the categories
 * and a category's settings become two screens, each row opening its page and a way back above the settings.
 *
 * It shows the same categories, rows, statuses and sections as `BrushEditor`, with each number
 * row on two lines: its label and its value in a pill that can be dragged or tapped to type, then a slider across the
 * column; a host may render number rows itself instead (`hostRow`). Controlled as `BrushEditor` is: every change
 * goes through `onChange` as the brush document's next text.
 *
 * Besides the editor's theme properties (`--surface`, `--ink`, `--muted`, `--line`, `--accent`), the studio reads
 * these from its host, each falling back to the studio's own look: `--studio-ground` behind the columns;
 * `--studio-column` and `--studio-column-ink`, `--studio-column-quiet` for the category and settings columns and the
 * text on them, `--studio-gap` around and between them, `--studio-column-radius` and `--studio-divider`, the hairline
 * between them; `--studio-icon`, `--studio-icon-ink`, `--studio-hover` and `--studio-pressed` for the category rows,
 * and `--studio-selected`, `--studio-selected-ink` and `--studio-selected-quiet` for the chosen one's pill and text;
 * `--studio-plate` under the buttons over the pad and `--studio-plate-radius` for its corners (the tiles' radius and
 * the plate's 4 px padding); `--studio-tile`, `--studio-tile-ink` and `--studio-tile-radius` for its controls;
 * `--studio-menu-radius` and `--studio-menu-item-radius` for its menus and their rows;
 * `--studio-chosen`, `--studio-chosen-ink` and `--studio-chosen-ring` for the chosen category and option and a switch
 * that is on; `--studio-row-gap` between rows; and `--studio-text`, `--studio-small` and `--studio-name` for its type.
 *
 * With `onSaveAs`, "Save as new" heads the group of Cancel and Done (its label hidden where the bar is narrow). It
 * asks for the new brush's name in place of that group: a text field holding `newName`, selected so typing replaces
 * it, with Cancel and Save beside it; Enter saves, Escape stops naming and leaves the studio open. Once `onSaveAs`
 * resolves true the group comes back; false keeps the name for another try.
 *
 * Cancel and Done both leave the studio through `onDone`. Cancel first calls `onCancel`, for the host to discard every
 * change made since the studio opened, as a sheet's Cancel does, the brush's and what it changed outside it, such as
 * the pen's curve; the side panel's "Cancel changes" instead only reverts and stays open. Fills its parent, which the
 * caller places over the screen.
 *
 * With `penStatus`, a group headed "Pen" ends the sidebar with one entry, "Pressure", whose page is the host's
 * `penPane`: the pen's pressure curve belongs to the device, not to the brush, so it sits apart from the brush's
 * categories. With `startOnPen` the studio opens on that page.
 */
export function BrushStudio(props: {
  brush: BrushView;
  /** The name of the edited brush, shown as the studio's title; "Brush studio" without it. */
  name?: string;
  onChange: (text: string) => void;
  /** The host's rows for number settings; see `CategoryPane`. */
  hostRow?: Parameters<typeof CategoryPane>[0]['hostRow'];
  /** A line of the host's under each category's title, such as how to use its rows; see `CategoryPane`. */
  paneHint?: JSX.Element;
  /** Leaves the studio: called by Done, and by Cancel once it has called `onCancel`. */
  onDone: () => void;
  /** Called by Cancel before `onDone`, for the host to restore the brush and what it changed outside it. */
  onCancel?: () => void;
  /**
   * Saves the edited brush as a new brush named by the user, the name trimmed and not empty, and resolves whether it
   * was saved; "Save as new" shows only with it.
   */
  onSaveAs?: (name: string) => Promise<boolean>;
  /** The name the naming field offers, as "Soft round 2" for "Soft round"; read when naming starts. */
  newName?: string;
  /** The pen pressure entry's status in the sidebar, such as "Off"; the Pen group shows only with it. */
  penStatus?: string;
  /** The pen pressure page, made by the host: its curve and the ways to measure or reset it. */
  penPane?: JSX.Element;
  /** Whether the studio opens on the pen's page rather than the first category; read once, when mounted. */
  startOnPen?: boolean;
  /** The id of the category the studio opens on, such as the one last used; the first by default. */
  startCategory?: string;
  /** Called with the id of each category the user opens. */
  onCategory?: (id: string) => void;
  /** The stroke preview under the title, made by the caller, which owns the painting it needs. */
  preview?: JSX.Element;
  /** The area to draw on with the edited brush, such as a `DrawingPad`; it fills the pad's part of the studio. */
  pad?: JSX.Element;
}) {
  const { categories, chosen, choose } = createCategoryChoice(props);
  /** Whether the pen's page is shown rather than the chosen category's. */
  const [penShown, setPenShown] = createSignal(untrack(() => !!props.startOnPen));
  const penTitleId = createUniqueId();
  /**
   * Which part is shown where one shows at a time: the category list or the chosen category's rows where the plate is
   * narrow, and also the pad below 700 px.
   */
  const [view, setView] = createSignal<'list' | 'detail' | 'pad'>(untrack(penShown) ? 'detail' : 'list');
  /** Whether the header asks for the new brush's name; see `onSaveAs`. */
  const [naming, setNaming] = createSignal(false);
  const [root, setRoot] = createSignal<HTMLElement>();
  createEffect(root, (element) => (element ? watchTapTargets(element) : undefined));

  return (
    <section ref={setRoot} class={styles.studioRoot} aria-label="Brush studio">
      <div class={[styles.frame, styles.studio]} data-view={view()}>
        <SettingsSplit
          class={styles.studioSheet}
          view={view() === 'detail' ? 'detail' : 'list'}
          list={
            <div class={styles.studioSide}>
              <div class={styles.studioHead}>
                <h1 class={styles.studioName}>{props.name ?? 'Brush studio'}</h1>
                <div class={styles.studioPreview}>{props.preview}</div>
              </div>
              <CategorySidebar
                class={styles.studioList}
                categories={categories()}
                chosen={chosen()}
                brush={props.brush}
                onChoose={(category) => {
                  choose(category);
                  props.onCategory?.(category.id);
                  setPenShown(false);
                  setView('detail');
                }}
                extra={
                  props.penStatus === undefined
                    ? undefined
                    : {
                        items: [
                          { id: penEntry, label: 'Pressure', icon: 'pressure', trailing: props.penStatus, group: 'pen' }
                        ],
                        groups: [{ id: 'pen', label: 'Pen' }],
                        selected: penShown() ? penEntry : undefined,
                        onSelect: () => {
                          setPenShown(true);
                          setView('detail');
                        }
                      }
                }
              />
            </div>
          }
        >
          <Show
            when={penShown() && props.penStatus !== undefined}
            fallback={
              <CategoryPane
                category={chosen()}
                hostRow={props.hostRow}
                hint={props.paneHint}
                brush={props.brush}
                onChange={props.onChange}
                onBack={() => setView('list')}
              />
            }
          >
            <section class={[styles.pane, styles.penPane]} aria-labelledby={penTitleId} data-pen-pane>
              <button type="button" class={styles.back} onClick={() => setView('list')}>
                <SketchIcon name="left" size={18} />
                All categories
              </button>
              <h2 id={penTitleId} class={styles.title}>
                Pen pressure
              </h2>
              {props.penPane}
            </section>
          </Show>
        </SettingsSplit>
        <div class={styles.studioPad} role="region" aria-label="Drawing pad">
          {props.pad}
        </div>
        <div class={styles.studioActions}>
          <Show
            when={naming() && props.onSaveAs}
            fallback={
              <>
                <button
                  type="button"
                  class={styles.studioPadToggle}
                  aria-pressed={view() === 'pad' ? 'true' : 'false'}
                  onClick={() => setView(view() === 'pad' ? 'list' : 'pad')}
                >
                  <SketchIcon name="pencil" size={18} />
                  Pad
                </button>
                <Show when={props.onSaveAs}>
                  <button
                    type="button"
                    class={styles.saveAs}
                    aria-label="Save as new brush"
                    onClick={() => setNaming(true)}
                  >
                    <SketchIcon name="copy" size={18} />
                    <span class={styles.saveAsLabel}>Save as new</span>
                  </button>
                </Show>
                <button
                  type="button"
                  onClick={() => {
                    props.onCancel?.();
                    props.onDone();
                  }}
                >
                  Cancel
                </button>
                <button type="button" class={styles.done} onClick={() => props.onDone()}>
                  Done
                </button>
              </>
            }
          >
            {(save) => (
              <NewBrushName
                name={untrack(() => props.newName) ?? ''}
                onSave={async (name) => {
                  if (await save()(name)) {
                    setNaming(false);
                  }
                }}
                onCancel={() => setNaming(false)}
              />
            )}
          </Show>
        </div>
      </div>
    </section>
  );
}

/** The sidebar entry of the pen's page, apart from the brush's categories. */
const penEntry = 'pen-pressure';

/**
 * The new brush's name, asked in place of the header's buttons: a text field starting with `name`, focused with its
 * text selected, then Cancel and Save as icon buttons. Enter saves and Escape cancels; the studio's dialog keeps an
 * Escape pressed in a field. Save is off while the name is blank and while `onSave` runs, when the field is read-only.
 */
function NewBrushName(props: { name: string; onSave: (name: string) => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = createSignal(untrack(() => props.name));
  const [saving, setSaving] = createSignal(false);
  const [field, setField] = createSignal<HTMLInputElement>();
  createEffect(field, (element) => {
    if (element) {
      element.focus({ preventScroll: true });
      element.select();
    }
  });
  const blank = () => value().trim() === '';

  return (
    <div class={styles.naming} role="group" aria-label="New brush">
      <input
        ref={setField}
        class={styles.namingField}
        type="text"
        aria-label="New brush name"
        value={value()}
        readonly={saving()}
        maxlength={80}
        autocomplete="off"
        spellcheck={false}
        enterkeyhint="done"
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            void save();
          } else if (event.key === 'Escape') {
            props.onCancel();
          }
        }}
      />
      <button type="button" class={styles.namingCancel} aria-label="Cancel new brush" onClick={() => props.onCancel()}>
        <SketchIcon name="close" size={18} />
      </button>
      <button
        type="button"
        class={styles.done}
        aria-label="Save new brush"
        disabled={blank() || saving()}
        onClick={() => void save()}
      >
        <SketchIcon name="check" size={18} />
      </button>
    </div>
  );

  async function save() {
    if (blank() || saving()) {
      return;
    }

    setSaving(true);
    try {
      await props.onSave(value().trim());
    } finally {
      setSaving(false);
    }
  }
}
