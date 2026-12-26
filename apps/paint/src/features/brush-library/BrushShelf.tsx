import type { BrushResource } from '@app-game/abr-paint/resources';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from 'solid-js';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { brushOwnName } from './brushOwnName';
import type { BrushPreset } from './brushPresets';
import styles from './BrushShelf.module.css';
import { brushSets, setOf, type BrushSet } from './brushSets';
import { StrokePreview } from './StrokePreview';

/**
 * The brush library for a panel that stays beside the drawing: the sets, the chosen set's brushes, and a bar for the
 * brush in use, which keeps its commands in one place whatever the list shows. Two looks, tried against each other:
 *
 * - `rows`: the sets as a line of chips, the brushes one under another as wide strokes;
 * - `tiles`: the set's name as a menu that opens the list of sets, the brushes in two columns.
 *
 * Search looks through every set by name. A set's brushes show their own names, without the pack's. Choosing a brush
 * leaves the shelf open.
 */
export function BrushShelf(props: {
  look: 'rows' | 'tiles';
  presets: readonly BrushPreset[];
  recent: readonly string[];
  favorites: { ids: readonly string[]; toggle: (id: string) => void };
  /** The preset the tool paints with. */
  preset: string;
  resources: (preset: BrushPreset) => Promise<Result<BrushResource[], unknown>>;
  /** Whether a brush differs from its saved state. */
  modified: (id: string) => boolean;
  /** Brushes cannot be chosen now. */
  disabled: boolean;
  /** Whether the search field shows, as the panel's header switches it. */
  searching: boolean;
  /** Whether the commands of the whole library show, as the panel's header switches them. */
  managing: boolean;
  onChoose: (id: string) => void;
  onSettings: () => void;
  onImport: (file: File) => void;
  onExport: (id: string) => void;
  onDeleteGroup: (group: string) => void;
  own: {
    deleting: ReadonlyMap<string, number>;
    rename: (id: string, name: string) => void;
    remove: (id: string, next?: string) => void;
    undo: (id: string) => void;
  };
  pin?: { isPinned: (id: string) => boolean; toggle: (id: string) => void };
}) {
  const listed = createMemo(() => props.presets.filter(({ id }) => !props.own.deleting.has(id)));
  const sets = createMemo(() => brushSets(listed(), props.recent, props.favorites.ids));
  const [chosen, setChosen] = createSignal(untrack(() => setOf(sets(), props.preset)));
  const shown = createMemo(
    () => sets().find((set) => set.id === chosen()) ?? sets().find((set) => set.id === setOf(sets(), props.preset))!
  );
  /** The list of sets is open in place of the brushes; only in tiles. */
  const [choosingSet, setChoosingSet] = createSignal(false);
  const [query, setQuery] = createSignal('');
  const found = createMemo(() => {
    const words = props.searching ? query().trim().toLowerCase().split(/\s+/).filter(Boolean) : [];
    return words.length === 0
      ? undefined
      : listed()
          .filter(({ name }) => words.every((word) => name.toLowerCase().includes(word)))
          .slice(0, foundLimit);
  });
  /** Sections the user opened or closed, by set and label; the others follow the brush in use. */
  const [folded, setFolded] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const open = (set: BrushSet, label: string) =>
    folded().get(`${set.id}\0${label}`) ??
    (set.sections.length === 1 ||
      set.sections.find(({ presets }) => presets.some(({ id }) => id === props.preset))?.label === label ||
      (label === set.sections[0]!.label && !set.presets.some(({ id }) => id === props.preset)));
  const [list, setList] = createSignal<HTMLElement>();
  const current = () => props.presets.find(({ id }) => id === props.preset);

  createEffect(
    () => [list(), shown().id] as const,
    ([element]) => {
      // Scrolling returns a promise in newer browsers, which is no cleanup.
      void element?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'center' });
    }
  );

  const Brush = (own: { preset: BrushPreset; full?: boolean }) => (
    <button
      type="button"
      class={styles.brush}
      role="option"
      aria-selected={own.preset.id === props.preset ? 'true' : 'false'}
      aria-label={own.preset.name}
      title={own.preset.name}
      disabled={props.disabled || !!own.preset.unavailable}
      onClick={() => props.onChoose(own.preset.id)}
    >
      <span class={styles.name}>
        {own.full ? own.preset.name : brushOwnName(own.preset.name)}
        <Show when={props.modified(own.preset.id)}>
          <span class={styles.modified} title="Changed, not saved" />
        </Show>
      </span>
      <StrokePreview
        settings={own.preset.settings}
        height={sampleHeight}
        resources={async () => {
          const result = await props.resources(own.preset);
          if (result.isErr()) {
            throw result.error;
          }

          return result.value;
        }}
      />
    </button>
  );

  return (
    <div class={styles.shelf} data-look={props.look}>
      <Show when={props.searching}>
        <SearchField value={query()} onInput={setQuery} />
      </Show>
      <Show when={props.managing}>
        <LibraryCommands
          exportable={!!current()}
          group={shown().kind === 'group' ? shown().name : undefined}
          disabled={props.disabled}
          onImport={props.onImport}
          onExport={() => props.onExport(props.preset)}
          onDeleteGroup={props.onDeleteGroup}
        />
      </Show>
      <Show when={!found()}>
        <Show
          when={props.look === 'rows'}
          fallback={
            <button
              type="button"
              class={styles.setMenu}
              aria-expanded={choosingSet() ? 'true' : 'false'}
              onClick={() => setChoosingSet(!choosingSet())}
            >
              <SketchIcon name={setIcons[shown().kind]} size={18} />
              <span>{shown().name}</span>
              <small>{shown().presets.length}</small>
              <SketchIcon name={choosingSet() ? 'up' : 'down'} size={16} />
            </button>
          }
        >
          <div class={styles.chips} role="tablist" aria-label="Brush sets">
            <For each={sets()} keyed={(set) => set.id}>
              {(set) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={shown().id === set().id ? 'true' : 'false'}
                  onClick={(event) => {
                    setChosen(set().id);
                    event.currentTarget.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: 'smooth' });
                  }}
                >
                  {set().name}
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>
      <Show
        when={!(choosingSet() && props.look === 'tiles' && !found())}
        fallback={
          <div class={styles.setList} role="listbox" aria-label="Brush sets">
            <For each={sets()} keyed={(set) => set.id}>
              {(set) => (
                <button
                  type="button"
                  role="option"
                  aria-selected={shown().id === set().id ? 'true' : 'false'}
                  onClick={() => {
                    setChosen(set().id);
                    setChoosingSet(false);
                  }}
                >
                  <SketchIcon name={setIcons[set().kind]} size={18} />
                  <span>{set().name}</span>
                  <small>{set().presets.length}</small>
                </button>
              )}
            </For>
          </div>
        }
      >
        <div ref={setList} class={styles.list} role="listbox" aria-label="Brushes">
          <Show
            when={found()}
            fallback={
              <For each={shown().sections} keyed={(section) => `${shown().id}\0${section.label}`}>
                {(section) => (
                  <>
                    <Show when={section().label}>
                      {(label) => (
                        <button
                          type="button"
                          class={styles.section}
                          aria-expanded={open(shown(), label()) ? 'true' : 'false'}
                          onClick={() => {
                            const set = shown();
                            const next = !open(set, label());
                            setFolded((before) => new Map(before).set(`${set.id}\0${label()}`, next));
                          }}
                        >
                          <SketchIcon name={open(shown(), label()) ? 'down' : 'right'} size={14} />
                          <span>{label()}</span>
                          <small>{section().presets.length}</small>
                        </button>
                      )}
                    </Show>
                    <Show when={!section().label || open(shown(), section().label)}>
                      <div class={styles.brushes}>
                        <For each={section().presets} keyed={(preset) => preset.id}>
                          {(preset) => <Brush preset={preset()} />}
                        </For>
                      </div>
                    </Show>
                  </>
                )}
              </For>
            }
          >
            {(presets) => (
              <Show when={presets().length > 0} fallback={<p class={styles.empty}>No brush is named “{query().trim()}”</p>}>
                <div class={styles.brushes}>
                  <For each={presets()} keyed={(preset) => preset.id}>
                    {(preset) => <Brush preset={preset()} full />}
                  </For>
                </div>
              </Show>
            )}
          </Show>
        </div>
      </Show>
      <Show when={[...props.own.deleting.keys()].at(-1)} keyed>
        {(id) => (
          <div class={styles.undo} role="status">
            <span>{brushOwnName(props.presets.find((preset) => preset.id === id)?.name ?? 'Brush')} deleted</span>
            <button type="button" onClick={() => props.own.undo(id)}>
              Undo
            </button>
          </div>
        )}
      </Show>
      <Show when={current()?.id} keyed>
        <CurrentBrush
          preset={current()!}
          starred={props.favorites.ids.includes(props.preset)}
          pinned={props.pin?.isPinned(props.preset)}
          disabled={props.disabled}
          onStar={() => props.favorites.toggle(props.preset)}
          onPin={props.pin && (() => props.pin!.toggle(props.preset))}
          onRename={(name) => props.own.rename(props.preset, name)}
          onDelete={() => {
            const ids = shown().presets.map(({ id }) => id);
            const index = ids.indexOf(props.preset);
            props.own.remove(props.preset, ids[index + 1] ?? ids[index - 1]);
          }}
          onSettings={props.onSettings}
        />
      </Show>
    </div>
  );
}

/** Finding more than this many brushes takes another word, not scrolling. */
const foundLimit = 120;
/** The height of a brush's sample stroke, in CSS pixels. */
const sampleHeight = 44;

const setIcons = {
  favorites: 'star', recent: 'recent', basic: 'brush', mine: 'pencil', group: 'folder'
} as const satisfies Record<BrushSet['kind'], SketchIconName>;

/** The name to look for, taking the keyboard as it appears. */
function SearchField(props: { value: string; onInput: (value: string) => void }) {
  let field!: HTMLInputElement;
  onSettled(() => field.focus());

  return (
    <input
      ref={field}
      type="search"
      class={styles.search}
      aria-label="Search brushes"
      placeholder="Search brushes"
      autocomplete="off"
      spellcheck={false}
      value={props.value}
      onInput={(event) => props.onInput(event.currentTarget.value)}
    />
  );
}

/** Import and export, and deleting a whole imported set, which asks once more. */
function LibraryCommands(props: {
  exportable: boolean;
  group: string | undefined;
  disabled: boolean;
  onImport: (file: File) => void;
  onExport: () => void;
  onDeleteGroup: (group: string) => void;
}) {
  let picker!: HTMLInputElement;
  const [asking, setAsking] = createSignal(() => {
    void props.group;
    return false;
  });

  return (
    <div class={styles.commands} role="group" aria-label="Library">
      <input
        ref={picker}
        type="file"
        hidden
        accept=".paintbrush,.abr"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) {
            props.onImport(file);
          }
        }}
      />
      <button type="button" disabled={props.disabled} onClick={() => picker.click()}>
        Import…
      </button>
      <button type="button" disabled={props.disabled || !props.exportable} onClick={() => props.onExport()}>
        Export brush
      </button>
      <Show when={props.group} keyed>
        {(group) => (
          <button
            type="button"
            data-danger={asking() ? '' : undefined}
            disabled={props.disabled}
            onClick={() => {
              if (asking()) {
                props.onDeleteGroup(group);
              }

              setAsking(!asking());
            }}
          >
            {asking() ? `Delete ${group}?` : 'Delete set'}
          </button>
        )}
      </Show>
    </div>
  );
}

/** The brush in use: its name and what can be done with it. Renaming edits the name in place. */
function CurrentBrush(props: {
  preset: BrushPreset;
  starred: boolean;
  pinned: boolean | undefined;
  disabled: boolean;
  onStar: () => void;
  onPin?: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  onSettings: () => void;
}) {
  const [renaming, setRenaming] = createSignal(false);

  return (
    <footer class={styles.current}>
      <Show
        when={!renaming()}
        fallback={
          <form
            class={styles.renaming}
            onSubmit={(event) => {
              event.preventDefault();
              const name = new FormData(event.currentTarget).get('name');
              if (typeof name === 'string' && name.trim()) {
                props.onRename(name.trim());
              }

              setRenaming(false);
            }}
          >
            <input
              ref={(field) => queueMicrotask(() => field.select())}
              name="name"
              aria-label="Brush name"
              value={untrack(() => props.preset.name)}
              maxlength={80}
              autocomplete="off"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation();
                  setRenaming(false);
                }
              }}
            />
            <button type="submit" aria-label="Save name">
              <SketchIcon name="check" size={18} />
            </button>
          </form>
        }
      >
        <button
          type="button"
          aria-label="Favorite"
          aria-pressed={props.starred ? 'true' : 'false'}
          title={props.starred ? 'Remove from favorites' : 'Add to favorites'}
          onClick={() => props.onStar()}
        >
          <SketchIcon name="star" size={18} />
        </button>
        <Show when={props.onPin}>
          <button
            type="button"
            aria-label="On the board"
            aria-pressed={props.pinned ? 'true' : 'false'}
            title={props.pinned ? 'Take off the board' : 'Put on the board'}
            disabled={props.disabled}
            onClick={() => props.onPin?.()}
          >
            <SketchIcon name="pin" size={18} />
          </button>
        </Show>
        <Show when={!props.preset.builtIn}>
          <button type="button" aria-label="Rename" title="Rename" disabled={props.disabled} onClick={() => setRenaming(true)}>
            <SketchIcon name="rename" size={18} />
          </button>
          <button type="button" aria-label="Delete" title="Delete" disabled={props.disabled} onClick={() => props.onDelete()}>
            <SketchIcon name="trash" size={18} />
          </button>
        </Show>
        <button type="button" class={styles.settings} onClick={() => props.onSettings()}>
          <SketchIcon name="sliders" size={18} />
          <span>Settings</span>
        </button>
      </Show>
    </footer>
  );
}
