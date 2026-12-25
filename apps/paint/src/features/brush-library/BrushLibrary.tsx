import type { BrushResource } from '@app-game/abr-paint/resources';
import type { JSX } from '@solidjs/web';
import type { Result } from 'neverthrow';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { PopoverHeader } from '../../shared/ui/PopoverHeader';
import { SettingsBack, SettingsList, SettingsSplit } from '../../shared/ui/SettingsList';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import styles from './BrushLibrary.module.css';
import type { BrushPreset } from './brushPresets';
import { brushSets, setOf, type BrushGroupSection, type BrushSet } from './brushSets';
import { legacySampledId } from './nativeDocument';
import { StrokePreview } from './StrokePreview';

/**
 * Procreate's Brush Library: root brush sets in a column on the left (a `SettingsList`), the chosen set's brushes on
 * the right as full-bleed stroke preview cards with names overlaid on a soft top scrim, and any nested ABR subgroups as
 * collapsible sections. Where a host's container query makes the split narrow, the sets and a set's brushes are two
 * screens, a tap on a set opening its brushes under a way back. Choosing a brush applies it and keeps the library open;
 * choosing a set only browses. The library opens on the set of the brush in use.
 *
 * Drawn in the Procreate variant's colors (its `--pc-*` properties) by default. A host restyles it through
 * `--brush-library-sets` (the sets column's ground), `--brush-library-pane` (the brushes' ground),
 * `--brush-library-chosen` (the active brush ring and chosen set pill), `--brush-library-ink`, `--brush-library-quiet`,
 * `--brush-library-line` (the hairline between the columns), `--brush-library-icon` and `--brush-library-icon-ink`
 * (the sets' icon tiles and action buttons in the sidebar look), `--brush-library-disabled` (header commands while
 * brushes cannot be chosen), `--brush-library-height` (the columns' height), and in the sidebar look
 * `--brush-library-row-radius` and `--brush-library-icon-radius`.
 *
 * With `modified`, a brush changed since it was saved carries a quiet "Modified" badge after its name.
 *
 * With `onDeleteGroup`, imported root groups (`kind === 'group'`) show a two-tap Delete group control above their
 * brushes so an entire imported pack can be removed in one action.
 *
 * With `own`, the brush in use, when it is one of the user's own (not built-in), shows Rename and Delete at the bottom
 * right of its preview card. Rename turns the card's top bar into an inline text field with the name selected, Cancel
 * and Confirm beside it: Enter confirms, Escape ends the renaming only, a blank name cannot be confirmed. Delete takes
 * the brush away at once, the brush in use moving to the next one listed (or the one before), and its row becomes a
 * strip that offers Undo until the deletion is final. Without `own` no brush offers either, as in Procreate's look.
 *
 * With `pinToBoard`, the brush in use (built-in or user-owned) shows a Pin to board button in its action bar so it can
 * be placed directly on the host board without entering layout edit mode. With `favorites` it shows a star beside it,
 * and the starred brushes head the sets. With `companion` the library can stay open beside the drawing, to try one brush
 * after another: it then shows one column, a set's brushes or the sets, under a header with only Done.
 */
export function BrushLibrary(props: {
  title: string;
  presets: readonly BrushPreset[];
  /** Resolves imported preset textures before their sample is rendered. */
  resources?: (preset: BrushPreset) => Promise<Result<BrushResource[], unknown>>;
  /** The starred presets and their switch; omitted, no star is shown. */
  favorites?: { ids: readonly string[]; toggle: (id: string) => void };
  /** Keeping the library open while drawing: whether it is kept, and its controls; omitted, it is not offered. */
  companion?: { on: boolean; keep: () => void; done: () => void };
  /** Recently used presets, newest first, for the Recent set. */
  recent: readonly string[];
  /** The preset the tool paints with. */
  preset: string;
  /**
   * Whether a brush differs from its saved state, as after an edit in the brush studio; such a brush's name is marked
   * "Modified". Pass the presets as they draw now, so that their samples show the edits too. Omitted, none is marked.
   */
  modified?: (id: string) => boolean;
  /** Brushes cannot be chosen now, for example during a preset upload. */
  disabled: boolean;
  onChoose: (id: string) => void;
  /** Opens the brush settings studio for the active brush; omitted, no Settings button is shown in the header. */
  onEditBrush?: () => void;
  /** Opens the ABR brush importer; omitted, the `+` button is hidden. */
  onImport?: () => void;
  onImportFile?: (file: File) => void;
  onExportFile?: (id: string) => void;
  /** Removes every preset in an imported root group; omitted, imported groups cannot be deleted as a whole. */
  onDeleteGroup?: (group: string) => void;
  /** Rows above the sets, such as the eraser's mode. */
  children?: JSX.Element;
  /** Rows under the columns, such as Mixer Brush commands. */
  footer?: JSX.Element;
  /**
   * Draws the sets as the Settings-style sidebar of LEGO's panels, each on its icon tile with its name and count, the
   * chosen one on an accent pill, instead of Procreate's plain names.
   */
  sidebar?: boolean;
  /** Renaming and deleting the user's own brushes; omitted, brushes can only be chosen. See `createOwnBrushes`. */
  own?: {
    /** Brushes being deleted, by id, with the time (`Date.now()`) their deletion becomes final. */
    deleting: ReadonlyMap<string, number>;
    /** Renames brush `id`; `name` is not blank. */
    rename: (id: string, name: string) => void;
    /** Deletes brush `id` undoably; `next` is the brush to use instead when `id` is in use. */
    remove: (id: string, next?: string) => void;
    undo: (id: string) => void;
  };
  /**
   * Direct board-pinning for the active brush; omitted, no Pin button is shown. `isPinned` reports whether the brush
   * already lies on the current board, and `pin` places it (or focuses/notifies when already placed).
   */
  pinToBoard?: {
    isPinned: (id: string) => boolean;
    pin: (id: string, anchor: Element) => void;
  };
}) {
  let picker: HTMLInputElement | undefined;
  const sets = createMemo(() => brushSets(props.presets, props.recent, props.favorites?.ids));
  const [chosen, setChosen] = createSignal(() => setOf(sets(), props.preset));
  /** The chosen set, or once it is gone, as after deleting its last brush, the set of the brush in use. */
  const shown = createMemo(
    () => sets().find((set) => set.id === chosen()) ?? sets().find((set) => set.id === setOf(sets(), props.preset))
  );
  /** The brush whose name is being edited; choosing another brush ends the renaming. */
  const [renaming, setRenaming] = createSignal<string | undefined>(() => {
    void props.preset;
    return undefined;
  });
  /** Whether the active imported root group is awaiting the second tap to confirm deletion; resets on set switch. */
  const [confirmingDeleteGroup, setConfirmingDeleteGroup] = createSignal(() => {
    void shown()?.id;
    return false;
  });
  /** Explicit open/collapsed overrides for subgroup sections, keyed by `${setId}\0${sectionLabel}`. */
  const [sectionOpen, setSectionOpen] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const deleting = (id: string) => props.own?.deleting.get(id);
  const stayingCount = (presets: readonly BrushPreset[]) =>
    presets.filter((preset) => deleting(preset.id) === undefined).length;
  /**
   * The brush to use instead of `id` once it is deleted: the next one in the shown set that stays, else the one before.
   */
  const successor = (id: string) => {
    const staying = (shown()?.presets ?? []).filter((preset) => preset.id === id || deleting(preset.id) === undefined);
    const index = staying.findIndex((preset) => preset.id === id);
    return (staying[index + 1] ?? staying[index - 1])?.id;
  };
  /** The screen shown where the sets and the brushes are two screens. */
  const [view, setView] = createSignal<'list' | 'detail'>('list');

  const sectionKey = (setId: string, label: string) => `${setId}\0${label}`;

  const isSectionOpen = (set: BrushSet, section: BrushGroupSection) => {
    if (section.label === '') {
      return true;
    }

    const override = sectionOpen().get(sectionKey(set.id, section.label));
    if (override !== undefined) {
      return override;
    }

    const named = set.sections.filter((candidate) => candidate.label !== '');
    if (named.length <= 1) {
      return true;
    }

    const activeSection = named.find((candidate) => candidate.presets.some((preset) => preset.id === props.preset));
    return section.label === (activeSection ?? named[0])?.label;
  };

  const toggleSection = (set: BrushSet, section: BrushGroupSection) => {
    const key = sectionKey(set.id, section.label);
    const next = !isSectionOpen(set, section);
    setSectionOpen((previous) => {
      const updated = new Map(previous);
      updated.set(key, next);
      return updated;
    });
  };

  const renderPreset = (preset: () => BrushPreset) => {
    const sample = () => (
      <StrokePreview
        settings={preset().settings}
        resources={
          props.resources
            ? async () => {
                const result = await props.resources!(preset());
                if (result.isErr()) {
                  throw result.error;
                }
                return result.value;
              }
            : undefined
        }
        height={68}
      />
    );
    const selected = () => preset().id === props.preset;
    const editable = () => !!props.own && !preset().builtIn && selected();
    const pinnable = () => !!props.pinToBoard && selected();
    const starred = () => !!props.favorites?.ids.includes(preset().id);
    const showActions = () => (editable() || pinnable() || (!!props.favorites && selected())) && renaming() !== preset().id;

    return (
      <Show
        when={deleting(preset().id) === undefined}
        fallback={
          <DeletedBrush
            name={preset().name}
            expires={deleting(preset().id)!}
            onUndo={() => props.own?.undo(preset().id)}
          />
        }
      >
        <div class={styles.row} data-actions={showActions() ? '' : undefined}>
          <Show
            when={editable() && renaming() === preset().id}
            fallback={
              <button
                class={styles.brush}
                role="option"
                aria-selected={selected() ? 'true' : 'false'}
                disabled={props.disabled}
                onClick={() => props.onChoose(preset().id)}
              >
                {sample()}
                <span class={styles.brushHeader}>
                  <span class={styles.brushName}>
                    {preset().name}
                    <Show when={starred()}>
                      <span class={styles.starred} title="Favorite">
                        <SketchIcon name="star" size={12} />
                      </span>
                    </Show>
                    <Show when={props.modified?.(preset().id)}>
                      <span class={styles.modified} title="Changed, not saved">
                        Modified
                      </span>
                    </Show>
                  </span>
                </span>
              </button>
            }
          >
            <div class={styles.brush} role="option" aria-selected="true" aria-label={preset().name}>
              {sample()}
              <BrushName
                name={preset().name}
                onConfirm={(name) => {
                  setRenaming(undefined);
                  props.own?.rename(preset().id, name);
                }}
                onCancel={() => setRenaming(undefined)}
              />
            </div>
          </Show>
          <Show when={showActions()}>
            <div class={styles.rowActions} role="group" aria-label={`${preset().name} actions`}>
              <Show when={props.favorites}>
                {(favorites) => (
                  <button
                    type="button"
                    class={styles.starAction}
                    aria-label="Favorite"
                    aria-pressed={starred() ? 'true' : 'false'}
                    title={starred() ? 'Remove from favorites' : 'Add to favorites'}
                    onClick={() => favorites().toggle(preset().id)}
                  >
                    <SketchIcon name="star" size={16} />
                  </button>
                )}
              </Show>
              <Show when={props.pinToBoard}>
                {(pin) => {
                  const pinned = () => pin().isPinned(preset().id);
                  return (
                    <button
                      type="button"
                      class={styles.pinAction}
                      data-pinned={pinned() ? '' : undefined}
                      aria-label={pinned() ? 'Pinned to board' : 'Pin to board'}
                      aria-pressed={pinned() ? 'true' : 'false'}
                      title={
                        pinned()
                          ? `${preset().name} is already on the board`
                          : `Pin ${preset().name} to the board`
                      }
                      disabled={props.disabled}
                      onClick={(event) => pin().pin(preset().id, event.currentTarget)}
                    >
                      <SketchIcon name="pin" size={16} />
                      <span>{pinned() ? 'On board' : 'Pin'}</span>
                    </button>
                  );
                }}
              </Show>
              <Show when={editable()}>
                <button
                  type="button"
                  aria-label="Rename brush"
                  title="Rename"
                  disabled={props.disabled}
                  onClick={() => setRenaming(preset().id)}
                >
                  <SketchIcon name="rename" size={16} />
                </button>
                <button
                  type="button"
                  aria-label="Delete brush"
                  title="Delete"
                  disabled={props.disabled}
                  onClick={() => props.own?.remove(preset().id, successor(preset().id))}
                >
                  <SketchIcon name="trash" size={16} />
                </button>
              </Show>
            </div>
          </Show>
        </div>
      </Show>
    );
  };

  const [list, setList] = createSignal<HTMLElement>();
  // Kept open, the library follows a brush chosen elsewhere, as with the keys or the free hand's stepper.
  createEffect(
    () => (props.companion?.on ? { preset: props.preset, list: list() } : undefined),
    (kept) => {
      kept?.list?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
    }
  );

  return (
    <>
      <PopoverHeader title={props.title}>
        <Show when={props.companion}>
          {(companion) => (
            <button
              type="button"
              class={styles.headerTextButton}
              title={companion().on ? 'Close the brushes' : 'Keep the brushes open while you draw'}
              onClick={() => {
                if (companion().on) {
                  companion().done();
                } else {
                  setView('detail');
                  companion().keep();
                }
              }}
            >
              {companion().on ? 'Done' : 'Keep open'}
            </button>
          )}
        </Show>
        <Show when={!props.companion?.on && props.onEditBrush}>
          {(onEditBrush) => (
            <button
              type="button"
              class={styles.headerTextButton}
              aria-label="Brush settings"
              title="Edit current brush"
              disabled={props.disabled}
              onClick={() => onEditBrush()()}
            >
              Settings
            </button>
          )}
        </Show>
        <Show when={!props.companion?.on && props.onImportFile}>
          <input
            hidden
            type="file"
            accept=".paintbrush,.abr"
            ref={(el) => {
              picker = el;
            }}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) {
                props.onImportFile?.(file);
              }
            }}
          />
          <button
            type="button"
            class={styles.headerTextButton}
            aria-label="Import brushes"
            title="Import .paintbrush or .abr brushes"
            disabled={props.disabled}
            onClick={() => picker?.click()}
          >
            Import
          </button>
        </Show>
        <Show
          when={
            !props.companion?.on &&
            props.onExportFile &&
            props.presets.some(
              (p) =>
                p.id === props.preset &&
                (!!p.abrDocument || ['round', legacySampledId].includes(p.settings.engine?.id ?? 'round'))
            )
          }
        >
          <button
            class={styles.headerTextButton}
            disabled={props.disabled}
            onClick={() => props.onExportFile?.(props.preset)}
          >
            Export .paintbrush
          </button>
        </Show>
        <Show when={props.onImport}>
          {(onImport) => (
            <button
              class={styles.headerButton}
              aria-label="Import ABR brushes"
              title="Import ABR brushes"
              disabled={props.disabled}
              onClick={() => onImport()()}
            >
              <SketchIcon name="plus" size={22} />
            </button>
          )}
        </Show>
      </PopoverHeader>
      {props.children}
      <SettingsSplit
        class={props.sidebar ? `${styles.columns} ${styles.sidebar}` : styles.columns}
        view={view()}
        list={
          <SettingsList
            class={styles.sets}
            label="Brush sets"
            items={sets().map((set) => ({
              id: set.id,
              label: set.name,
              icon: setIcons[set.kind],
              trailing: String(stayingCount(set.presets))
            }))}
            selected={shown()?.id}
            onSelect={(id) => {
              setChosen(id);
              setView('detail');
            }}
          />
        }
      >
        <div class={styles.brushPane}>
          <SettingsBack label="Sets" title={shown()?.name ?? ''} onBack={() => setView('list')} />
          <Show when={props.onDeleteGroup && shown()?.kind === 'group' ? shown() : undefined}>
            {(group) => (
              <div class={styles.groupBar} role="group" aria-label={`${group().name} group actions`}>
                <Show
                  when={confirmingDeleteGroup()}
                  fallback={
                    <button
                      type="button"
                      class={styles.deleteGroupButton}
                      aria-label={`Delete group ${group().name}`}
                      disabled={props.disabled}
                      onClick={() => setConfirmingDeleteGroup(true)}
                    >
                      <SketchIcon name="trash" size={14} />
                      Delete group
                    </button>
                  }
                >
                  <span class={styles.deleteGroupPrompt}>
                    Delete {group().name} ({stayingCount(group().presets)})?
                  </span>
                  <div class={styles.deleteGroupConfirmActions}>
                    <button
                      type="button"
                      class={styles.groupCancelButton}
                      disabled={props.disabled}
                      onClick={() => setConfirmingDeleteGroup(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      class={styles.groupConfirmButton}
                      aria-label={`Confirm delete group ${group().name}`}
                      disabled={props.disabled}
                      onClick={() => {
                        setConfirmingDeleteGroup(false);
                        props.onDeleteGroup?.(group().name);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </Show>
              </div>
            )}
          </Show>
          <div ref={setList} class={styles.brushes} role="listbox" aria-label={`${shown()?.name ?? ''} brushes`}>
            <For each={shown()?.sections ?? []} keyed={(section) => `${shown()?.id ?? ''}\0${section.label}`}>
              {(section) => {
                const open = () => {
                  const activeSet = shown();
                  return activeSet ? isSectionOpen(activeSet, section()) : true;
                };

                return (
                  <Show
                    when={section().label !== ''}
                    fallback={
                      <For each={section().presets} keyed={(preset) => preset.id}>
                        {renderPreset}
                      </For>
                    }
                  >
                    <div class={styles.section}>
                      <button
                        type="button"
                        class={styles.sectionHeader}
                        aria-expanded={open() ? 'true' : 'false'}
                        onClick={() => {
                          const activeSet = shown();
                          if (activeSet) {
                            toggleSection(activeSet, section());
                          }
                        }}
                      >
                        <SketchIcon name={open() ? 'down' : 'right'} size={14} />
                        <span class={styles.sectionLabel}>{section().label}</span>
                        <span class={styles.sectionCount}>{stayingCount(section().presets)}</span>
                      </button>
                      <Show when={open()}>
                        <div class={styles.sectionList}>
                          <For each={section().presets} keyed={(preset) => preset.id}>
                            {renderPreset}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
        </div>
      </SettingsSplit>
      {props.footer}
    </>
  );
}

/**
 * A brush's name being edited in place: a text field starting with `name`, focused with its text selected, then
 * Cancel and Confirm as fused icon tiles. Enter confirms and Escape cancels, the key going no further, so the popup
 * holding the library stays open. Confirm is off while the name is blank.
 */
function BrushName(props: { name: string; onConfirm: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = createSignal(untrack(() => props.name));
  const [field, setField] = createSignal<HTMLInputElement>();
  createEffect(field, (element) => {
    if (element) {
      element.focus({ preventScroll: true });
      element.select();
    }
  });
  const blank = () => value().trim() === '';
  const confirm = () => {
    if (!blank()) {
      props.onConfirm(value().trim());
    }
  };

  return (
    <div class={styles.naming} role="group" aria-label="Rename brush">
      <input
        ref={setField}
        class={styles.namingField}
        type="text"
        aria-label="Brush name"
        value={value()}
        maxlength={80}
        autocomplete="off"
        spellcheck={false}
        enterkeyhint="done"
        onInput={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            confirm();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
      />
      <button type="button" aria-label="Cancel renaming" onClick={() => props.onCancel()}>
        <SketchIcon name="close" size={18} />
      </button>
      <button type="button" class={styles.confirm} aria-label="Confirm name" disabled={blank()} onClick={confirm}>
        <SketchIcon name="check" size={18} />
      </button>
    </div>
  );
}

/**
 * The row of a brush being deleted: its name struck through and, where its sample was, a bar running out the time
 * until `expires` (`Date.now()` time) beside Undo.
 */
function DeletedBrush(props: { name: string; expires: number; onUndo: () => void }) {
  const left = untrack(() => Math.max(0, props.expires - Date.now()));

  return (
    <div class={styles.deleted} role="group" aria-label={`${props.name} deleted`}>
      <span class={styles.brushName}>{props.name}</span>
      <div class={styles.deletedLine}>
        <span class={styles.countdown} style={{ 'animation-duration': `${left}ms` }} />
        <button type="button" class={styles.undo} aria-label="Undo delete" onClick={() => props.onUndo()}>
          <SketchIcon name="undo" size={16} />
          Undo
        </button>
      </div>
    </div>
  );
}

/** The sets' icons, on their tiles in the sidebar look. */
const setIcons: Record<BrushSet['kind'], SketchIconName> = {
  favorites: 'star',
  recent: 'localUndo',
  basic: 'brush',
  group: 'folder',
  mine: 'pencil'
};
