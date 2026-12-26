import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, createUniqueId, For, Show, untrack } from 'solid-js';
import { SettingsList, type SettingsListItem } from '../../shared/ui/SettingsList';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import styles from './BrushEditor.module.css';
import type { BrushView } from './brushView';
import { brushCategories, type BrushCategory, type BrushSetting, type NumberSetting } from './schema';
import { inlineChoiceLimit, SettingRow } from './SettingRow';
import { StrokeCorrectionDemo } from './StrokeCorrectionDemo';

/**
 * The categories a brush editor offers for `props.brush` and the one it shows: the registry's categories
 * (`brushCategories`) that apply to the brush, and the chosen one, or the first while the brush has no chosen one, as
 * after another brush replaced it. `startCategory` is the one chosen at first. Shared by the side panel (`BrushEditor`) and the full-screen `BrushStudio`.
 */
export function createCategoryChoice(props: { brush: BrushView; startCategory?: string }) {
  const categories = createMemo(() => brushCategories.filter((category) => category.applies(props.brush)));
  const [chosenId, setChosenId] = createSignal(untrack(() => props.startCategory) ?? brushCategories[0]!.id);
  const chosen = createMemo(() => categories().find((category) => category.id === chosenId()) ?? categories()[0]!);

  return {
    categories,
    chosen,
    choose: (category: BrushCategory) => setChosenId(category.id)
  };
}

/**
 * The column of categories, under the headings of their groups: a button per category with its icon, name and status
 * line. `onChoose` receives the pressed category; the chosen one is marked as current.
 */
export function CategoryList(props: {
  categories: readonly BrushCategory[];
  chosen: BrushCategory;
  brush: BrushView;
  onChoose: (category: BrushCategory) => void;
  /** Added to the column's own class, for a presentation's layout. */
  class?: string;
}) {
  return (
    <nav class={[styles.nav, props.class]} aria-label="Brush setting categories">
      <For each={groups}>
        {(group) => (
          <Show when={props.categories.some((category) => category.group === group.id)}>
            <h3 class={styles.group}>{group.label}</h3>
            <For each={props.categories.filter((category) => category.group === group.id)}>
              {(category) => (
                <CategoryButton
                  category={category}
                  brush={props.brush}
                  chosen={props.chosen === category}
                  onChoose={() => props.onChoose(category)}
                />
              )}
            </For>
          </Show>
        )}
      </For>
    </nav>
  );
}

/**
 * The categories as a Settings-style sidebar (`SettingsList`), as the brush studio shows them: one line per category
 * with its icon, name and status, under the headings of their groups. `onChoose` receives the pressed category.
 * `extra` adds items after the categories, under groups of their own, for pages that are not the brush's, such as
 * the pen's; while one of them is `selected`, no category is marked.
 */
export function CategorySidebar(props: {
  categories: readonly BrushCategory[];
  chosen: BrushCategory;
  brush: BrushView;
  onChoose: (category: BrushCategory) => void;
  extra?: {
    items: readonly SettingsListItem[];
    groups: readonly { id: string; label: string }[];
    /** The extra item shown now, if any. */
    selected?: string;
    onSelect: (id: string) => void;
  };
  /** Added to the list's own class, for a presentation's layout and colors. */
  class?: string;
}) {
  const items = createMemo(() => [
    ...groups.flatMap((group) =>
      props.categories
        .filter((category) => category.group === group.id)
        .map((category) => ({
          id: category.id,
          label: category.label,
          icon: categoryIcons[category.id] ?? 'brush',
          trailing: category.status(props.brush),
          group: category.group
        }))
    ),
    ...(props.extra?.items ?? [])
  ]);

  return (
    <SettingsList
      class={props.class}
      label="Brush setting categories"
      items={items()}
      groups={[...groups, ...(props.extra?.groups ?? [])]}
      selected={props.extra?.selected ?? props.chosen.id}
      onSelect={(id) => {
        const category = props.categories.find((candidate) => candidate.id === id);
        if (category) {
          props.onChoose(category);
        } else {
          props.extra?.onSelect(id);
        }
      }}
    />
  );
}

/** The two groups of the category column, in order. */
const groups = [
  { id: 'basics', label: 'Basics' },
  { id: 'advanced', label: 'Advanced' }
] as const satisfies readonly { id: BrushCategory['group']; label: string }[];

/**
 * A category in the column: its icon, name and status line; the whole row chooses it. The chosen category is marked
 * as selected; whether the category does anything is told by its status alone. The button is named by the category's
 * name and described by its status, also in the medium layout, where both are hidden and only the icon shows.
 */
function CategoryButton(props: { category: BrushCategory; brush: BrushView; chosen: boolean; onChoose: () => void }) {
  const status = createMemo(() => props.category.status(props.brush));
  const nameId = createUniqueId();
  const statusId = createUniqueId();

  return (
    <button
      type="button"
      class={styles.category}
      aria-current={props.chosen ? 'true' : undefined}
      aria-labelledby={nameId}
      aria-describedby={statusId}
      onClick={() => props.onChoose()}
    >
      <span class={styles.categoryIcon}>
        <SketchIcon name={categoryIcons[props.category.id] ?? 'brush'} size={20} />
      </span>
      <span class={styles.categoryText}>
        <span id={nameId} class={styles.categoryName}>
          {props.category.label}
        </span>
        <span id={statusId} class={styles.categoryStatus}>
          {status()}
        </span>
      </span>
      <span class={styles.chevron}>
        <SketchIcon name="right" size={16} />
      </span>
    </button>
  );
}

/**
 * Icons of the categories by ID; others show a brush. Each has a different outline, since the medium layout shows the
 * icons alone.
 */
export const categoryIcons: Record<string, SketchIconName> = {
  painting: 'sliders',
  'brush-tip': 'selectEllipse',
  shapeDynamics: 'sizes',
  transfer: 'bars',
  scattering: 'scatter',
  texture: 'texture',
  dualBrush: 'dualTip',
  colorDynamics: 'hue',
  brushPose: 'tilt',
  'stroke-correction': 'lasso',
  bristle: 'bristles',
  erodible: 'pencil'
};

/**
 * The chosen category's settings: a way back to the category list (shown only where the layout shows one at a time),
 * its name as the heading, its status (shown where the column has no room for it) and its rows, with the stroke
 * correction's moving sample above them.
 */
export function CategoryPane(props: {
  category: BrushCategory;
  /**
   * The host's row for a number setting, in place of the editor's own slider, such as a control the
   * host uses elsewhere for the same setting; `undefined` keeps the editor's row. Called once per row as it is made,
   * under the row's owner, with the setting and the category it is shown in. The host's row edits the setting itself:
   * the editor sends no patch for it.
   */
  hostRow?: (setting: NumberSetting, category: BrushCategory) => JSX.Element | undefined;
  brush: BrushView;
  onChange: (text: string) => void;
  /** Called by the way back to the category list. */
  onBack: () => void;
  /** Added to the pane's own class, for a presentation's layout. */
  class?: string;
  /** A line of the host's under the title, such as how to use its rows; none by default. */
  hint?: JSX.Element;
  /** Leaves out the way back, the heading and the status, for a presentation that shows the category's name itself. */
  plain?: boolean;
}) {
  const titleId = createUniqueId();

  return (
    <section
      class={[styles.pane, props.class]}
      aria-label={props.plain ? props.category.label : undefined}
      aria-labelledby={props.plain ? undefined : titleId}
    >
      <Show when={!props.plain}>
        <button type="button" class={styles.back} onClick={() => props.onBack()}>
          <SketchIcon name="left" size={18} />
          All categories
        </button>
        <h2 id={titleId} class={styles.title}>
          {props.category.label}
        </h2>
        <p class={styles.paneStatus}>{props.category.status(props.brush)}</p>
      </Show>
      {props.hint}
      <Show when={props.category.note?.(props.brush)}>
        {(note) => (
          <p class={styles.paneNote} role="note" data-reason>
            {note()}
          </p>
        )}
      </Show>
      <Show when={props.category.id === 'stroke-correction'}>
        <StrokeCorrectionDemo brush={props.brush.brush} />
      </Show>
      <CategoryRows hostRow={props.hostRow} category={props.category} brush={props.brush} onChange={props.onChange} />
    </section>
  );
}

/**
 * The rows of a category whose settings apply to the brush, in schema order. Rows of a section stand together under
 * its heading; other rows stand without one. Within either, rows form groups (`rowGroups`) that the studio draws as one
 * fused outline each. Rows are made once per setting, sections once per heading and groups once per first row, so
 * values change in place and no row appears, disappears or moves while one is used.
 */
function CategoryRows(props: {
  hostRow?: Parameters<typeof CategoryPane>[0]['hostRow'];
  category: BrushCategory;
  brush: BrushView;
  onChange: (text: string) => void;
}) {
  const rows = createMemo(() => props.category.settings.filter((setting) => setting.applies(props.brush)));
  const runs = createMemo(() => sectionRuns(rows()));

  return (
    <div class={styles.rows}>
      <For each={runs()} keyed={(run) => run.key}>
        {(run) => (
          <Show
            when={run().title}
            fallback={
              <RowGroups
                hostRow={props.hostRow}
                category={props.category}
                rows={run().rows}
                brush={props.brush}
                onChange={props.onChange}
              />
            }
          >
            {(title) => (
              <Section
                hostRow={props.hostRow}
                category={props.category}
                title={title()}
                rows={run().rows}
                brush={props.brush}
                onChange={props.onChange}
              />
            )}
          </Show>
        )}
      </For>
    </div>
  );
}

/**
 * Splits `rows` into runs of consecutive rows that share a section or have none. A section's run is keyed by its
 * title, a run of rows without one by its place among such runs.
 */
function sectionRuns(rows: readonly BrushSetting[]) {
  const runs: { key: string; title?: string; rows: BrushSetting[] }[] = [];
  let loose = 0;
  for (const row of rows) {
    const last = runs.at(-1);
    if (last && last.title === row.section) {
      last.rows.push(row);
    } else {
      runs.push({ key: row.section ?? `#${loose++}`, title: row.section, rows: [row] });
    }
  }

  return runs;
}

/**
 * The groups one run of rows (a section's, or rows without one) falls into, the studio drawing each as one fused
 * outline: consecutive rows of the same family form a group, and a new group begins where the family changes. The
 * families (`rowFamily`) are sliders; list rows, a switch or a long choice that opens its options, each a full-width
 * line with its label inside; and a short choice, whose label heads its own options, so it is always a group alone.
 * A section's heading ends a group too, since the runs are split by section first. Keyed by the first row's ID.
 */
export function rowGroups(rows: readonly BrushSetting[]) {
  const groups: { key: string; family: RowFamily; rows: BrushSetting[] }[] = [];
  for (const row of rows) {
    const family = rowFamily(row);
    const last = groups.at(-1);
    if (last && last.family === family && family !== 'choice') {
      last.rows.push(row);
    } else {
      groups.push({ key: row.id, family, rows: [row] });
    }
  }

  return groups;
}

/** The family a row belongs to for grouping; see `rowGroups`. */
export function rowFamily(setting: BrushSetting) {
  return setting.kind === 'number'
    ? 'slider'
    : setting.kind === 'choice' && setting.options.length <= inlineChoiceLimit
      ? 'choice'
      : 'list';
}

/** A family of rows that may fuse into one group. */
export type RowFamily = ReturnType<typeof rowFamily>;

/**
 * The rows of one run in their groups (`rowGroups`), each group a box of its own, named by its family. Under a group,
 * the reason each of its greyed rows gives (`disabledReason`).
 */
function RowGroups(props: {
  hostRow?: Parameters<typeof CategoryPane>[0]['hostRow'];
  category: BrushCategory;
  rows: readonly BrushSetting[];
  brush: BrushView;
  onChange: (text: string) => void;
}) {
  const groups = createMemo(() => rowGroups(props.rows));

  return (
    <For each={groups()} keyed={(group) => group.key}>
      {(group) => (
        <>
          <div class={styles.rowGroup} data-family={group().family}>
            <For each={group().rows}>
              {(setting) => (
                <Row
                  hostRow={props.hostRow}
                  category={props.category}
                  setting={setting}
                  brush={props.brush}
                  onChange={props.onChange}
                />
              )}
            </For>
          </div>
          <For each={group().rows}>
            {(setting) => (
              <Show when={!setting.enabled(props.brush) && setting.disabledReason?.(props.brush)}>
                {(reason) => (
                  <p class={styles.rowReason} data-reason>
                    {reason()}
                  </p>
                )}
              </Show>
            )}
          </For>
        </>
      )}
    </For>
  );
}

/** A section of rows under a short heading, announced as a group named by it. */
function Section(props: {
  hostRow?: Parameters<typeof CategoryPane>[0]['hostRow'];
  category: BrushCategory;
  title: string;
  rows: readonly BrushSetting[];
  brush: BrushView;
  onChange: (text: string) => void;
}) {
  const titleId = createUniqueId();

  return (
    <div class={styles.section} role="group" aria-labelledby={titleId}>
      <h3 id={titleId} class={styles.sectionTitle}>
        {props.title}
      </h3>
      <RowGroups
        hostRow={props.hostRow}
        category={props.category}
        rows={props.rows}
        brush={props.brush}
        onChange={props.onChange}
      />
    </div>
  );
}

/** A setting's row: the host's for a number setting when it has one, otherwise the editor's own `SettingRow`. */
function Row(props: {
  hostRow?: Parameters<typeof CategoryPane>[0]['hostRow'];
  category: BrushCategory;
  setting: BrushSetting;
  brush: BrushView;
  onChange: (text: string) => void;
}) {
  // A row is made once per setting, so neither its setting nor the host's row changes under it.
  const setting = untrack(() => props.setting);
  const hosted = untrack(() => (setting.kind === 'number' ? props.hostRow?.(setting, props.category) : undefined));

  return hosted ?? <SettingRow setting={setting} brush={props.brush} onChange={props.onChange} />;
}
