import { editable } from '@app-game/paint-core/input';
import { createElementSize } from '@solid-primitives/resize-observer';
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack, useContext } from 'solid-js';
import { FaceModeSelect, type DeveloperSettings } from '../../features/developer';
import { capturePointer } from '../../shared/ui/capturePointer';
import { PickerScale } from '../../shared/ui/createPickerPixels';
import { PanelHeader } from '../../shared/ui/PanelHeader';
import { SettingsList, SettingsRows, SettingsSplit, type SettingsListItem } from '../../shared/ui/SettingsList';
import { SketchIcon, type SketchIconName } from '../../shared/ui/SketchIcon';
import { partData, partsBounds, placeBeside, type Part, type Rect, type Span } from './board';
import { FileCommands, type FileCommandSet } from './FileMenu';
import { FaceBoardContext } from './GpuFace';
import { useGrid } from './grid';
import { type createKits, type Kit } from './kits';
import { LegoServicesContext, type LegoServices } from './LegoServices';
import styles from './LegoStudio.module.css';
import { accentOptions, cornerOptions, luminancePresets } from './options';
import { PartFrame } from './PartFrame';
import { boxSections, kindLabel, lookOf, partDefaultSpan } from './parts';
import { gridSizeKind, uiBrightnessKind } from './parts/options';
import { opaqueData } from './partStorage';
import dialogStyles from './PartsTray.module.css';
import { resolveLegoTheme } from './theme';
import { WorkspacePreview } from './WorkspacePreview';
import { isSaved, type SavedWorkspaceId, type WorkspaceControls } from './workspaces';

/** Which of the two dialogs opens: the Menu, or the box of parts. */
export type CatalogTarget = 'interface' | 'parts';

/** The dialog's name, as its title and for assistive technology. */
export function catalogName(target: CatalogTarget | undefined) {
  return target === 'interface' ? 'Menu' : 'Add parts';
}

/**
 * Two modal dialogs of one build, a sidebar beside its pages: the Menu (`initial="interface"`) with the drawing's
 * files, the workspaces and the interface's settings, and Add parts (`initial="parts"`), the box of kits and parts to
 * drag onto the board, with its search. They are apart because they serve different moments: the Menu while drawing, the
 * box while arranging the board; the Menu's last row leads to the box. On narrow screens, sections and their content
 * become two screens, the second with the way back in its header.
 *
 * Each is a plate over the board like any other panel, the Menu beside its button (`anchor`): nothing dims or blurs the
 * board, so what `Interface` changes shows on it at once.
 *
 * `Workspaces`, offered when the editor has `workspaces`, lists them with a miniature of each board, the active one
 * marked: a tap switches at once and leaves the dialog open; see `WorkspacesSection`.
 *
 * `File` lists the File menu's commands (`FileCommands`), so they are at hand with nothing on the board; a command
 * closes the dialog once it ran or a file was picked, and waits for the engine as in the menu.
 *
 * `Developer`, offered where the host has such switches, holds what looks into the editor itself.
 *
 * The Menu lands on `Interface` (grid size slider, live `GridSample`, `Edit layout`, and `Reset board` where there are
 * no workspaces to reset instead). The box lands on the category used last (`Tools` at first) and shows its parts by
 * size (`PartsBySize`). Its search finds kits, parts and the user's brushes, which have no category of their own: the
 * brush library groups them and pins them to the board. Dragging a part or kit out slides the dialog away (`data-away`)
 * onto the live 1:1 board, whether in edit mode or live mode. Nothing mounts while `open` is false.
 */
export function PartsTray(props: {
  open: boolean;
  /** Session-wide input indicator, also available when the board is being edited. */
  pointerSettings?: Pick<DeveloperSettings, 'pointerDebug' | 'setPointerDebug'>;
  /** The dialog to show: `interface` for the Menu, `parts` (the default) for the box of parts. */
  initial?: CatalogTarget;
  /** What opened the Menu, in client pixels, for it to stand beside. */
  anchor?: Rect;
  /** Turns the Menu into the box of parts; without it the Menu offers no way there. */
  onAddParts?: () => void;
  /** Whether the dialog moves out of the way while a lifted part or kit is carried over the 1:1 board. */
  away?: boolean;
  presets: LegoServices['presets']['all'];
  kits: ReturnType<typeof createKits>;
  /** The drawing's file commands for `File`, each guarded by the host so failures are reported. */
  files: FileCommandSet;
  /** Part kinds currently on the board, shown with an "On board" mark in the catalog. */
  onBoard?: ReadonlySet<string>;
  /** Lifts a new part of `kind`, or a copy of `kit`, from the press `event`. */
  onLift: (event: PointerEvent, kind: string) => void;
  onLiftKit: (event: PointerEvent, kit: Kit) => void;
  onReset: () => void;
  /** Closes the dialog and enters layout edit mode when supplied. */
  onEditLayout?: () => void;
  onClose: () => void;
  /** The kit to light up and bring into view: one just kept, or the one a kept part or group matched. */
  flashKit: string | undefined;
  /** The editor's workspaces, listed under `Workspaces`; without them the section is left out. */
  workspaces?: WorkspaceControls;
}) {
  const faceBoard = useContext(FaceBoardContext);
  const services = useContext(LegoServicesContext);
  const [lastPartCategory, setLastPartCategory] = createSignal('Tools');
  const [categoryId, setCategoryId] = createSignal(() => {
    if (!props.open) {
      return untrack(lastPartCategory);
    }

    return props.initial === 'interface' ? interfaceCategoryId : untrack(lastPartCategory);
  });
  const [frame, setFrame] = createSignal<HTMLElement>();
  const frameSize = createElementSize(frame);
  /** Whether the sidebar and a section's content are two screens, as `.sheet` turns narrow in the stylesheet. */
  const narrow = () => (frameSize.width ?? Infinity) < narrowFrame;
  /** The screen shown where the sidebar and a section's content are two screens. */
  const [view, setView] = createSignal<'list' | 'detail'>('list');
  const [query, setQuery] = createSignal(() => {
    void props.open;
    return '';
  });

  const isMenu = () => props.initial === 'interface';
  const families = () => partFamilies(props.presets);
  const menuItems = createMemo<readonly SettingsListItem[]>(() => [
    { id: fileCategoryId, label: 'File', icon: 'paper' },
    ...(props.workspaces ? [{ id: workspacesCategoryId, label: 'Workspaces', icon: 'workspace' as const }] : []),
    { id: interfaceCategoryId, label: 'Interface', icon: 'sliders' },
    ...(props.pointerSettings || faceBoard
      ? [{ id: developerCategoryId, label: 'Developer', icon: 'tools' as const }]
      : []),
    ...(props.onAddParts ? [{ id: addPartsId, label: 'Add parts', icon: 'plus' as const }] : [])
  ]);
  const boxItems = createMemo<readonly SettingsListItem[]>(() => [
    {
      id: kitsCategoryId,
      label: kitsCategoryId,
      icon: familyIcons[kitsCategoryId],
      trailing: String(props.kits.kits().length)
    },
    ...boxFamilies.map((entry) => ({
      id: entry.id,
      label: entry.title,
      icon: familyIcons[entry.id] ?? 'tools',
      trailing: String(entry.kinds.length)
    }))
  ]);
  const sidebarItems = () => (isMenu() ? menuItems() : boxItems());
  const selectedItem = () => sidebarItems().find((candidate) => candidate.id === categoryId()) ?? sidebarItems()[0]!;
  const selectedFamily = () => boxFamilies.find((candidate) => candidate.id === categoryId());

  const needle = createMemo(() => query().trim().toLowerCase());
  createEffect(
    () => [props.open, props.away, categoryId(), view(), needle(), frameSize.width, frameSize.height],
    () => faceBoard?.invalidate()
  );
  const matchingFamilies = createMemo(() => {
    const search = needle();
    if (!search) {
      return [];
    }

    const presets = props.presets();
    return families()
      .map((entry) => ({
        id: entry.id,
        title: entry.title,
        kinds: entry.kinds
          .filter((kind) => {
            const label = kind === 'floating' ? 'Floating panel' : kindLabel(kind, presets);
            return label.toLowerCase().includes(search) || entry.title.toLowerCase().includes(search);
          })
          .slice(0, foundLimit)
      }))
      .filter((entry) => entry.kinds.length > 0);
  });
  const matchingKits = createMemo(() => {
    const all = props.kits.kits();
    const search = needle();
    if (!search) {
      return all;
    }

    if (kitsCategoryId.toLowerCase().includes(search)) {
      return all;
    }

    return all.filter((kit) => kit.name.toLowerCase().includes(search));
  });

  return (
    <Show when={props.open}>
      <CatalogDialog />
    </Show>
  );

  /** The Menu's plate, beside the control that opened it; without one it lies in the middle, as the box does. */
  function place(): JSX.CSSProperties | undefined {
    const { anchor } = props;
    if (!isMenu() || !anchor || innerWidth < narrowFrame + 2 * frameMargin) {
      return undefined;
    }

    const view = { width: innerWidth, height: innerHeight };
    const size = { width: menuSize.width, height: Math.min(menuSize.height, view.height - 2 * frameMargin) };
    const { x, y } = placeBeside(anchor, size, view, { left: 0, top: 0, ...view });
    return { position: 'absolute', left: `${x}px`, top: `${y}px`, margin: '0' };
  }

  /** Owns the modal dialog element while open; unmounting releases all part and kit previews. */
  function CatalogDialog() {
    const [dialog, setDialog] = createSignal<HTMLDialogElement>();
    createEffect(dialog, (element) => {
      if (element && !element.open) {
        element.tabIndex = -1;
        showModal(element);
      }
    });

    /** The switches for looking into the editor itself. */
    const DeveloperSection = () => (
      <div class={dialogStyles.interface}>
        <Show when={props.pointerSettings}>
          {(settings) => (
            <div class={dialogStyles.controlGroup}>
              <label class={dialogStyles.pointerToggle}>
                <input
                  type="checkbox"
                  checked={settings().pointerDebug()}
                  onChange={(event) => settings().setPointerDebug(event.currentTarget.checked)}
                />
                <span>Pointer and hover</span>
                <span aria-hidden="true" class={dialogStyles.pointerLegend}>
                  Blue hover · Orange press
                </span>
              </label>
            </div>
          )}
        </Show>
        <Show when={faceBoard}>
          {(board) => (
            <>
              <FaceModeSelect
                settings={board().settings}
                tone={
                  services && resolveLegoTheme(services.workspace.luminance(), services.workspace.accent()).isLight
                    ? 'light'
                    : 'dark'
                }
              />
              <label class={dialogStyles.workerToggle}>
                <input
                  type="checkbox"
                  checked={board().workerEnabled()}
                  disabled={board().switching()}
                  onChange={(event) => {
                    const enabled = event.currentTarget.checked;
                    event.currentTarget.checked = board().workerEnabled();
                    board().setWorkerEnabled(enabled);
                  }}
                />
                <span>Drawing worker</span>
              </label>
            </>
          )}
        </Show>
      </div>
    );

    /**
     * What the search found: kits, then parts by family. It takes the section's place beside the sidebar, and where
     * the two are separate screens it takes the list's place under the search field, so the field stays in hand.
     */
    const Results = () => (
      <section class={dialogStyles.page} aria-label="Search results">
        <Show when={!narrow()}>
          <PanelHeader title="Search results" onClose={props.onClose} />
        </Show>
        <div class={dialogStyles.pane}>
          <Show
            when={matchingKits().length > 0 || matchingFamilies().length > 0}
            fallback={<p class={dialogStyles.empty}>No matching parts or kits for “{query().trim()}”</p>}
          >
            <Show when={matchingKits().length > 0}>
              <div class={dialogStyles.group}>
                <h4 class={dialogStyles.groupHeading}>Kits</h4>
                <div class={dialogStyles.kitsGrid}>
                  <For each={matchingKits()} keyed={(kit) => kit.id}>
                    {(kit) => (
                      <KitTile
                        kit={kit()}
                        kits={props.kits}
                        flash={props.flashKit === kit().id}
                        onLift={(event) => props.onLiftKit(event, kit())}
                      />
                    )}
                  </For>
                </div>
              </div>
            </Show>
            <For each={matchingFamilies()} keyed={(group) => group.id}>
              {(group) => (
                <div class={dialogStyles.group}>
                  <h4 class={dialogStyles.groupHeading}>{group().title}</h4>
                  <PartsBySize
                    kinds={group().kinds}
                    presets={props.presets}
                    onBoard={props.onBoard}
                    onLift={props.onLift}
                  />
                </div>
              )}
            </For>
          </Show>
        </div>
      </section>
    );

    return (
      <dialog
        ref={setDialog}
        class={dialogStyles.dialog}
        data-away={props.away ? '' : undefined}
        aria-label={catalogName(props.initial)}
        onCancel={(event) => {
          event.preventDefault();
          if (query()) {
            setQuery('');
            return;
          }

          props.onClose();
        }}
        // A press beside the plate closes the menu, as one beside any other panel does.
        onClick={(event) => {
          if (event.target === event.currentTarget || event.target === frame()) {
            props.onClose();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            if (query()) {
              event.preventDefault();
              event.stopPropagation();
              setQuery('');
              return;
            }

            if (editable(event.target)) {
              event.preventDefault();
            }
          }

          event.stopPropagation();
        }}
        onKeyUp={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerMove={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
        onPointerCancel={(event) => event.stopPropagation()}
      >
        <div ref={setFrame} class={dialogStyles.frame} data-menu={isMenu() ? '' : undefined} style={place()}>
          <SettingsSplit
            class={dialogStyles.sheet}
            view={needle() ? (narrow() ? 'list' : 'detail') : view()}
            list={
              <div class={dialogStyles.side}>
                <PanelHeader title={catalogName(props.initial)} onClose={narrow() ? props.onClose : undefined} />
                <Show when={!isMenu()}>
                  <label class={dialogStyles.search}>
                    <SketchIcon name="zoom" size={16} />
                    <input
                      type="search"
                      class={dialogStyles.searchInput}
                      aria-label="Search parts"
                      placeholder="Search parts and kits…"
                      value={query()}
                      onInput={(event) => setQuery(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && query()) {
                          event.preventDefault();
                          event.stopPropagation();
                          setQuery('');
                        }
                      }}
                    />
                    <Show when={query().length > 0}>
                      <button
                        type="button"
                        class={dialogStyles.searchClear}
                        aria-label="Clear search"
                        onClick={() => setQuery('')}
                      >
                        <SketchIcon name="close" size={14} />
                      </button>
                    </Show>
                  </label>
                </Show>
                <Show when={!(needle() && narrow())} fallback={<Results />}>
                  <SettingsList
                    class={dialogStyles.list}
                    label="Sections"
                    items={sidebarItems()}
                    selected={selectedItem().id}
                    onSelect={(id) => {
                      if (id === addPartsId) {
                        props.onAddParts?.();
                        return;
                      }

                      if (query()) {
                        setQuery('');
                      }

                      if (!isMenu()) {
                        setLastPartCategory(id);
                      }

                      setCategoryId(id);
                      setView('detail');
                    }}
                  />
                </Show>
              </div>
            }
          >
            <Show when={!needle()} fallback={<Results />}>
              <section class={dialogStyles.page} aria-label={selectedItem().label} data-section={selectedItem().id}>
                <PanelHeader
                  title={selectedItem().label}
                  back={narrow() ? { label: catalogName(props.initial), onBack: () => setView('list') } : undefined}
                  onClose={props.onClose}
                />
                <div class={dialogStyles.pane}>
                  <Show
                    when={!isMenu()}
                    fallback={
                      <Show
                        when={selectedItem().id !== workspacesCategoryId || !props.workspaces}
                        fallback={
                          <WorkspacesSection
                            workspaces={props.workspaces!}
                            onEditLayout={props.onEditLayout}
                            onReset={props.onReset}
                          />
                        }
                      >
                        <Show when={selectedItem().id === developerCategoryId}>
                          <DeveloperSection />
                        </Show>
                        <Show
                          when={selectedItem().id !== fileCategoryId}
                          fallback={
                            <SettingsRows class={styles.settingsRows} role="menu" label="File commands">
                              <FileCommands commands={props.files} onDone={() => props.onClose()} />
                            </SettingsRows>
                          }
                        >
                          <Show when={selectedItem().id === interfaceCategoryId}>
                            <div class={dialogStyles.interface}>
                              <Show when={services}>{(studio) => <AppearanceSection services={studio()} />}</Show>
                              <div class={dialogStyles.controlGroup}>
                                <h3 class={dialogStyles.groupHeading}>Grid</h3>
                                <div class={[styles.studioTile, dialogStyles.setting]}>
                                  <PartFrame kind={gridSizeKind} span={settingSpan} look="slider" />
                                </div>
                                <GridSample />
                              </div>
                              <div class={dialogStyles.interfaceActions}>
                                <Show when={props.onEditLayout}>
                                  {(editLayout) => (
                                    <button
                                      type="button"
                                      class={dialogStyles.actionTile}
                                      onClick={() => editLayout()()}
                                    >
                                      <SketchIcon name="edit" size={18} />
                                      <span>Edit layout</span>
                                    </button>
                                  )}
                                </Show>
                                <Show when={!props.workspaces}>
                                  <button
                                    type="button"
                                    class={dialogStyles.actionSecondary}
                                    onClick={() => props.onReset()}
                                  >
                                    <SketchIcon name="reset" size={18} />
                                    <span>Reset board</span>
                                  </button>
                                </Show>
                              </div>
                            </div>
                          </Show>
                        </Show>
                      </Show>
                    }
                  >
                    <Show
                      when={selectedItem().id !== kitsCategoryId}
                      fallback={
                        <Show
                          when={props.kits.kits().length > 0}
                          fallback={
                            <p class={dialogStyles.empty}>
                              No kits yet — select parts on the board and tap Keep as kit
                            </p>
                          }
                        >
                          <div class={dialogStyles.kitsGrid}>
                            <For each={props.kits.kits()} keyed={(kit) => kit.id}>
                              {(kit) => (
                                <KitTile
                                  kit={kit()}
                                  kits={props.kits}
                                  flash={props.flashKit === kit().id}
                                  onLift={(event) => props.onLiftKit(event, kit())}
                                />
                              )}
                            </For>
                          </div>
                        </Show>
                      }
                    >
                      <PartsBySize
                        kinds={selectedFamily()?.kinds ?? []}
                        presets={props.presets}
                        onBoard={props.onBoard}
                        onLift={props.onLift}
                      />
                    </Show>
                  </Show>
                </div>
              </section>
            </Show>
          </SettingsSplit>
        </div>
      </dialog>
    );
  }
}

/** The frame width in CSS pixels under which the dialog shows one screen at a time; `PartsTray.module.css` agrees. */
const narrowFrame = 560;
/** The Menu's plate in CSS pixels and what stays free around a plate, as `.frame` has them in the stylesheet. */
const menuSize = { width: 720, height: 600 };
const frameMargin = 8;

const fileCategoryId = 'file';
const workspacesCategoryId = 'workspaces';
const interfaceCategoryId = 'interface';
const developerCategoryId = 'developer';
const kitsCategoryId = 'Kits';
const addPartsId = 'add-parts';

/** Finding more parts of a family than this takes another word, not scrolling: a brush library holds hundreds. */
const foundLimit = 40;

/**
 * The Appearance controls in Interface: simple brightness presets (`Black`, `Dark`, `Gray`, `Light`), the continuous
 * UI brightness slider, accent color selector, and corner style switch.
 */
function AppearanceSection(props: { services: LegoServices }) {
  const luminance = () => props.services.workspace.luminance();
  const accent = () => props.services.workspace.accent();
  const corners = () => props.services.workspace.corners();

  return (
    <>
      <div class={dialogStyles.controlGroup}>
        <h3 class={dialogStyles.groupHeading}>Appearance</h3>
        <div class={dialogStyles.segmented} role="group" aria-label="UI brightness presets">
          <For each={luminancePresets}>
            {(preset) => {
              const active = () => luminance() === preset.value;
              return (
                <button
                  type="button"
                  class={dialogStyles.segmentButton}
                  aria-pressed={active() ? 'true' : 'false'}
                  data-active={active() ? '' : undefined}
                  data-preset={preset.id}
                  onClick={() => {
                    void props.services.operators.dispatch(
                      'studio.setLuminance',
                      { luminance: preset.value },
                      { source: 'menu' }
                    );
                  }}
                >
                  <span
                    class={dialogStyles.presetDot}
                    style={{ background: presetPlates[preset.id] }}
                    aria-hidden="true"
                  />
                  <span>{preset.label}</span>
                </button>
              );
            }}
          </For>
        </div>
        <div class={[styles.studioTile, dialogStyles.setting]}>
          <PartFrame kind={uiBrightnessKind} span={settingSpan} look="slider" />
        </div>
      </div>

      <div class={dialogStyles.controlGroup}>
        <h3 class={dialogStyles.groupHeading}>Accent</h3>
        <div class={dialogStyles.accentRow} role="group" aria-label="Accent color">
          <For each={accentOptions}>
            {(option) => {
              const active = () => accent() === option.id;
              return (
                <button
                  type="button"
                  class={dialogStyles.accentChip}
                  aria-pressed={active() ? 'true' : 'false'}
                  data-active={active() ? '' : undefined}
                  data-accent={option.id}
                  onClick={() => {
                    void props.services.operators.dispatch(
                      'studio.setAccent',
                      { accent: option.id },
                      { source: 'menu' }
                    );
                  }}
                >
                  <span class={dialogStyles.accentDot} style={{ background: option.swatch }} aria-hidden="true" />
                  <span>{option.label}</span>
                </button>
              );
            }}
          </For>
        </div>
      </div>

      <div class={dialogStyles.controlGroup}>
        <h3 class={dialogStyles.groupHeading}>Corners</h3>
        <div class={dialogStyles.segmented} role="group" aria-label="Corner style">
          <For each={cornerOptions}>
            {(option) => {
              const active = () => corners() === option.id;
              return (
                <button
                  type="button"
                  class={dialogStyles.segmentButton}
                  aria-pressed={active() ? 'true' : 'false'}
                  data-active={active() ? '' : undefined}
                  data-corners={option.id}
                  onClick={() => {
                    void props.services.operators.dispatch(
                      'studio.setCorners',
                      { corners: option.id },
                      { source: 'menu' }
                    );
                  }}
                >
                  <span>{option.label}</span>
                </button>
              );
            }}
          </For>
        </div>
      </div>
    </>
  );
}

/** Resolved plate hex for each brightness preset dot, derived from `resolveLegoTheme`. */
const presetPlates = Object.fromEntries(
  luminancePresets.map((preset) => [preset.id, resolveLegoTheme(preset.value, 'blue').plate])
) as Record<(typeof luminancePresets)[number]['id'], string>;

/**
 * The Workspaces section: a card per workspace with its board in miniature, its name and whether it is the active one
 * or holds the user's edits; a tap on a card switches to it. Under them, Edit layout and Save as new, which keeps a
 * copy of the shown board as a workspace of the user's own and asks for its name; then Rename and Delete for such a
 * workspace, or Reset workspace for the others, which brings back the original board (`onReset` resets the active
 * board), and Reset pen menu once the user changed it. A deleted workspace can be brought back while the menu is open.
 */
function WorkspacesSection(props: { workspaces: WorkspaceControls; onEditLayout?: () => void; onReset: () => void }) {
  const active = () => props.workspaces.list().find((workspace) => workspace.id === props.workspaces.active());
  const saved = () => {
    const id = props.workspaces.active();
    return isSaved(id) ? id : undefined;
  };
  const [naming, setNaming] = createSignal<SavedWorkspaceId>();
  const [deleted, setDeleted] = createSignal<{ id: SavedWorkspaceId; name: string }>();

  return (
    <div class={dialogStyles.interface}>
      <div class={dialogStyles.workspaces} role="listbox" aria-label="Workspaces">
        <For each={props.workspaces.list()} keyed={(workspace) => workspace.id}>
          {(workspace) => {
            const shown = () => props.workspaces.active() === workspace().id;
            const edited = () => workspace().id !== 'custom' && props.workspaces.edited(workspace().id);
            return (
              <button
                type="button"
                role="option"
                class={dialogStyles.workspaceCard}
                aria-selected={shown() ? 'true' : 'false'}
                data-workspace={workspace().id}
                data-active={shown() ? '' : undefined}
                onClick={() => {
                  setNaming(undefined);
                  props.workspaces.switchTo(workspace().id);
                }}
              >
                <span class={dialogStyles.workspaceThumb}>
                  <WorkspacePreview
                    board={props.workspaces.boardOf(workspace().id)}
                    view={props.workspaces.view()}
                    stretch={props.workspaces.stretch}
                  />
                </span>
                <span class={dialogStyles.workspaceName}>{workspace().name}</span>
                <span class={dialogStyles.workspaceMeta}>{shown() ? 'Active' : edited() ? 'Edited' : '\u00a0'}</span>
              </button>
            );
          }}
        </For>
      </div>
      <Show when={naming()} keyed>
        {(id) => (
          <WorkspaceName
            name={active()?.name ?? ''}
            onDone={(name) => {
              if (name !== undefined) {
                props.workspaces.rename(id, name);
              }

              setNaming(undefined);
            }}
          />
        )}
      </Show>
      <div class={dialogStyles.interfaceActions}>
        <Show when={props.onEditLayout}>
          {(editLayout) => (
            <button type="button" class={dialogStyles.actionTile} onClick={() => editLayout()()}>
              <SketchIcon name="edit" size={18} />
              <span>Edit layout</span>
            </button>
          )}
        </Show>
        <button
          type="button"
          class={dialogStyles.actionTile}
          onClick={() => {
            setDeleted(undefined);
            setNaming(props.workspaces.saveAs());
          }}
        >
          <SketchIcon name="plus" size={18} />
          <span>Save as new</span>
        </button>
        <Show
          when={saved()}
          keyed
          fallback={
            <button
              type="button"
              class={dialogStyles.actionSecondary}
              title={`Bring back the original ${active()?.name ?? ''} layout`}
              onClick={() => props.onReset()}
            >
              <SketchIcon name="reset" size={18} />
              <span>Reset workspace</span>
            </button>
          }
        >
          {(id) => (
            <>
              <button type="button" class={dialogStyles.actionSecondary} onClick={() => setNaming(id)}>
                <SketchIcon name="rename" size={18} />
                <span>Rename</span>
              </button>
              <button
                type="button"
                class={dialogStyles.actionSecondary}
                onClick={() => {
                  setNaming(undefined);
                  setDeleted({ id, name: active()?.name ?? '' });
                  props.workspaces.remove(id);
                }}
              >
                <SketchIcon name="trash" size={18} />
                <span>Delete</span>
              </button>
            </>
          )}
        </Show>
        <Show when={deleted()} keyed>
          {(workspace) => (
            <button
              type="button"
              class={dialogStyles.actionSecondary}
              onClick={() => {
                setDeleted(undefined);
                props.workspaces.restore(workspace.id);
              }}
            >
              <SketchIcon name="undo" size={18} />
              <span>Bring back “{workspace.name}”</span>
            </button>
          )}
        </Show>
        <Show when={props.workspaces.penMenu?.edited()}>
          <button
            type="button"
            class={dialogStyles.actionSecondary}
            title="Bring back the original pen menu, the same in every workspace"
            onClick={() => props.workspaces.penMenu?.reset()}
          >
            <SketchIcon name="reset" size={18} />
            <span>Reset pen menu</span>
          </button>
        </Show>
      </div>
    </div>
  );
}

/**
 * The field that names a saved workspace, its old name selected: Enter, Save and leaving the field keep the name,
 * Escape gives it up. `onDone` receives the name, or undefined when it was given up.
 */
function WorkspaceName(props: { name: string; onDone: (name: string | undefined) => void }) {
  let field!: HTMLInputElement;
  let done = false;
  const finish = (name: string | undefined) => {
    if (!done) {
      done = true;
      props.onDone(name);
    }
  };
  onSettled(() => {
    field.focus();
    field.select();
  });

  return (
    <form
      class={dialogStyles.workspaceNaming}
      onSubmit={(event) => {
        event.preventDefault();
        finish(field.value);
      }}
    >
      <input
        ref={field}
        type="text"
        class={dialogStyles.workspaceField}
        aria-label="Workspace name"
        value={untrack(() => props.name)}
        maxlength={60}
        autocomplete="off"
        onBlur={() => finish(field.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            finish(undefined);
          }
        }}
      />
      <button type="submit" class={dialogStyles.done}>
        Save
      </button>
    </form>
  );
}

/** The span the grid-size slider shows at in Interface, matching brush studio rows. */
const settingSpan: Span = { columns: 6, rows: 1 };

/** The icons of the categories in the catalog sidebar, by id. */
const familyIcons: Record<string, SketchIconName> = {
  Kits: 'folder',
  Plates: 'scene',
  Tools: 'tools',
  Color: 'hue',
  Values: 'sliders',
  Layers: 'layers',
  Brushes: 'brush'
};

/** The box's categories: its sections, an empty plate leading the tools, as it is where new parts go. */
const boxFamilies = boxSections.map((section) =>
  section.id === 'Tools' ? { ...section, kinds: ['floating', ...section.kinds] } : section
);

/**
 * Parts by how much of the board they take, each at the size it lands with as far as there is room: panels of several
 * rows as cards, wide parts of one row in full, and one-cell buttons close together with their names under them, so that
 * a button never takes the room of a panel.
 */
function PartsBySize(props: {
  kinds: readonly string[];
  presets: LegoServices['presets']['all'];
  onBoard?: ReadonlySet<string>;
  onLift: (event: PointerEvent, kind: string) => void;
}) {
  const sizes = createMemo(() =>
    (['button', 'strip', 'panel'] as const)
      .map((size) => ({ size, kinds: props.kinds.filter((kind) => catalogSize(partDefaultSpan(kind)) === size) }))
      .filter(({ kinds }) => kinds.length > 0)
  );

  return (
    <For each={sizes()} keyed={({ size }) => size}>
      {(group) => (
        <div class={dialogStyles.parts} data-size={group().size}>
          <For each={group().kinds}>
            {(kind) => (
              <PartTile
                kind={kind}
                size={catalogSize(partDefaultSpan(kind))}
                presets={props.presets}
                onBoard={props.onBoard?.has(kind)}
                onLift={(event) => props.onLift(event, kind)}
              />
            )}
          </For>
        </div>
      )}
    </For>
  );
}

function catalogSize({ columns, rows }: Span) {
  return rows > 1 ? 'panel' : columns > 1 ? 'strip' : 'button';
}

/** The families of parts the search and the spawn menu offer: Plates, the box's sections, then the user's brushes. */
export function partFamilies(presets: LegoServices['presets']['all']) {
  const brushes = presets().map((preset) => `preset:${preset.id}`);
  return [
    { id: 'Plates', title: 'Plates', kinds: ['floating'] },
    ...boxSections,
    { id: 'Brushes', title: 'Brushes', kinds: brushes }
  ];
}

/**
 * A part of `kind` as the catalog or spawn menu shows it: rendered at its `partDefaultSpan(kind)` with its matching
 * automatic look, scaled through `PickerScale` to fit neatly inside the card's preview slot. A press lifts a new one.
 */
export function PartTile(props: {
  kind: string;
  presets: LegoServices['presets']['all'];
  /** Whether a part of this kind is already placed on the board. */
  onBoard?: boolean;
  /** Compact preview slot for the radial spawn menu. */
  compact?: boolean;
  /** How the catalog shows it; see `PartsBySize`. */
  size?: ReturnType<typeof catalogSize>;
  onLift: (event: PointerEvent) => void;
}) {
  const grid = useGrid();
  const label = () => (props.kind === 'floating' ? 'Floating panel' : kindLabel(props.kind, props.presets()));
  const span = () => partDefaultSpan(props.kind);
  const size = () => ({ width: grid.length(span().columns), height: grid.length(span().rows) });
  const slot = () => (props.compact ? compactPreviewBox : catalogPreviewBoxes[props.size ?? 'panel']);
  const scale = () => Math.min(1, slot().width / size().width, slot().height / size().height);
  const look = () =>
    props.kind === 'floating' ? undefined : lookOf({ kind: props.kind, span: span() }, grid.room(span()));

  return (
    <div
      class={styles.trayItem}
      data-on-board={props.onBoard ? '' : undefined}
      data-compact={props.compact ? '' : undefined}
      data-size={props.size}
    >
      <div class={styles.trayPreviewSlot} data-compact={props.compact ? '' : undefined}>
        <div
          class={styles.trayTile}
          title={label()}
          data-span={`${span().columns}x${span().rows}`}
          style={{
            width: `${size().width * scale()}px`,
            height: `${size().height * scale()}px`,
            '--tile-scale': `${scale()}`
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return;
            }

            capturePointer(event);
            props.onLift(event);
          }}
        >
          <div
            class={styles.trayScaled}
            style={{ width: `${size().width}px`, height: `${size().height}px`, scale: `${scale()}` }}
            inert
          >
            <PickerScale value={scale}>
              <Show when={props.kind !== 'floating'} fallback={<span class={styles.floatingSample} />}>
                <PartFrame
                  class={styles.content}
                  mode="preview"
                  kind={props.kind}
                  span={span()}
                  look={look()}
                  onPopup={() => {}}
                />
              </Show>
            </PickerScale>
          </div>
        </div>
      </div>
      <span class={styles.trayCaption}>{label()}</span>
      <Show when={props.onBoard}>
        <span class={styles.trayOnBoard} role="img" aria-label="On the board" title="On the board">
          <SketchIcon name="check" size={12} />
        </span>
      </Show>
    </div>
  );
}

/** The most CSS pixels a preview takes in the catalog, by its size, and on a compact spawn-menu card. */
const catalogPreviewBoxes = {
  button: { width: 64, height: 64 },
  strip: { width: 240, height: 64 },
  panel: { width: 200, height: 176 }
} as const;
const compactPreviewBox = { width: 84, height: 52 };

/**
 * A kit as the catalog shows it: its parts in miniature, at most `cells` cells across (three by default), with its
 * name; the user's own kits have a delete button. A press lifts a readable kit. Broken kits can only be removed.
 */
export function KitTile(props: {
  kit: Kit;
  kits: ReturnType<typeof createKits>;
  cells?: number;
  /** Lights the kit up and scrolls it into view. */
  flash?: boolean;
  onLift: (event: PointerEvent) => void;
}) {
  const broken = () => opaqueData in props.kit;
  const [tile, setTile] = createSignal<HTMLElement>();
  createEffect(
    () => (props.flash ? tile() : undefined),
    (element) => {
      element?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  );

  return (
    <div ref={setTile} class={styles.trayItem} data-flash={props.flash ? '' : undefined}>
      <div
        class={styles.kitPreview}
        data-broken={broken() ? '' : undefined}
        title={`${broken() ? 'Broken kit' : 'Kit'}: ${props.kit.name}`}
        onPointerDown={(event) => {
          if (broken() || event.button !== 0) {
            return;
          }

          capturePointer(event);
          props.onLift(event);
        }}
      >
        <Show when={!broken()} fallback={<span class={styles.brokenKit}>Broken kit</span>}>
          <KitPreview parts={props.kit.parts} cells={props.cells ?? 3} />
        </Show>
        <Show when={props.kits.isSaved(props.kit.id)}>
          <button
            type="button"
            class={styles.kitRemove}
            aria-label={`Delete kit ${props.kit.name}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => props.kits.remove(props.kit.id)}
          >
            ×
          </button>
        </Show>
      </div>
      <Show
        when={props.kits.isSaved(props.kit.id) && !broken()}
        fallback={<span class={styles.trayCaption}>{props.kit.name}</span>}
      >
        <KitName name={props.kit.name} onRename={(name) => props.kits.rename(props.kit.id, name)} />
      </Show>
    </div>
  );
}

/**
 * A kit of the user's name, which a tap turns into a field to rename it; Enter or leaving it keeps the name, Escape
 * keeps the old one.
 */
function KitName(props: { name: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = createSignal(false);
  /** Set by Escape, so the field's blur as it goes keeps nothing; a plain flag, read in the same event. */
  let cancelled = false;
  const keep = (field: HTMLInputElement) => {
    const name = field.value.trim();
    setEditing(false);
    if (name && name !== props.name) {
      props.onRename(name);
    }
  };

  return (
    <Show
      when={editing()}
      fallback={
        <button
          type="button"
          class={[styles.trayCaption, styles.kitName]}
          title="Rename"
          onClick={() => {
            cancelled = false;
            setEditing(true);
          }}
        >
          {props.name}
        </button>
      }
    >
      <input
        ref={(field) => queueMicrotask(() => field.select())}
        class={styles.kitNameField}
        value={props.name}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            keep(event.currentTarget);
          }

          if (event.key === 'Escape') {
            // Prevented, or the modal dialog takes it as a request to close; the field's blur then keeps nothing.
            event.preventDefault();
            event.stopPropagation();
            cancelled = true;
            setEditing(false);
          }
        }}
        onBlur={(event) => {
          if (!cancelled) {
            keep(event.currentTarget);
          }
        }}
      />
    </Show>
  );
}

/**
 * A kit's parts laid out as on a panel at full size, the block being carried; see `KitPreview` for the catalog's
 * miniature.
 */
export function BlockView(props: { parts: readonly Part[]; immediate?: boolean }) {
  const grid = useGrid();
  const bounds = () => partsBounds(props.parts);

  return (
    <For each={props.parts} keyed={(part) => part.id}>
      {(part) => (
        <div
          class={styles.part}
          style={{
            left: `${(part().cell.column - bounds().column) * grid.pitch()}px`,
            top: `${(part().cell.row - bounds().row) * grid.pitch()}px`,
            width: `${grid.length(part().span.columns)}px`,
            height: `${grid.length(part().span.rows)}px`
          }}
        >
          <PartFrame
            class={styles.content}
            mode="preview"
            immediate={props.immediate}
            kind={part().kind}
            missing={!!part()[partData]?.invalid}
            span={part().span}
            look={lookOf(part(), grid.room(part().span))}
            onPopup={() => {}}
          />
        </div>
      )}
    </For>
  );
}

/** A kit scaled down to at most `cells` cells either way, on a plate like a panel's. */
function KitPreview(props: { parts: readonly Part[]; cells: number }) {
  const grid = useGrid();
  const size = () => {
    const bounds = partsBounds(props.parts);
    return { width: grid.length(bounds.columns), height: grid.length(bounds.rows) };
  };
  const scale = () =>
    Math.min(1, (props.cells * grid.cell()) / size().width, (props.cells * grid.cell()) / size().height);

  return (
    <div
      class={styles.kitPlate}
      style={{
        width: `${size().width * scale() + 8}px`,
        height: `${size().height * scale() + 8}px`,
        '--kit-scale': `${scale()}`
      }}
    >
      <div
        class={styles.kitScaled}
        style={{ width: `${size().width}px`, height: `${size().height}px`, scale: `${scale()}` }}
        inert
      >
        <PickerScale value={scale}>
          <BlockView parts={props.parts} />
        </PickerScale>
      </div>
    </div>
  );
}

/**
 * A small plate of real parts lying on paper as on the board, drawn at the cell in use, so the grid size shows what it
 * does while the dialog covers the board: a slider fused with a knob, then undo and redo, and the eraser fused with
 * the lasso and the fill. The parts are previews: they show the session's values and take no presses.
 */
function GridSample() {
  const grid = useGrid();
  const bounds = partsBounds(sampleParts);

  return (
    <div class={dialogStyles.sampleGround} data-grid-sample>
      <div class={dialogStyles.samplePlate}>
        <div
          class={dialogStyles.sampleParts}
          style={{ width: `${grid.length(bounds.columns)}px`, height: `${grid.length(bounds.rows)}px` }}
        >
          <BlockView parts={sampleParts} immediate />
        </div>
      </div>
    </div>
  );
}

/** The sample's parts; the knob keeps its look at every cell, as a part whose look was chosen does. */
const sampleParts: readonly Part[] = [
  { id: 'size', kind: 'value:size', cell: { column: 0, row: 0 }, span: { columns: 4, rows: 1 } },
  {
    id: 'opacity',
    kind: 'value:opacity',
    cell: { column: 4, row: 0 },
    span: { columns: 1, rows: 1 },
    looks: { '1x1': 'knob' }
  },
  { id: 'undo', kind: 'action:undo', cell: { column: 0, row: 1 }, span: { columns: 1, rows: 1 } },
  { id: 'redo', kind: 'action:redo', cell: { column: 1, row: 1 }, span: { columns: 1, rows: 1 } },
  { id: 'eraser', kind: 'action:eraser', cell: { column: 2, row: 1 }, span: { columns: 1, rows: 1 } },
  { id: 'lasso', kind: 'action:lasso', cell: { column: 3, row: 1 }, span: { columns: 1, rows: 1 } },
  { id: 'fill', kind: 'action:fill', cell: { column: 4, row: 1 }, span: { columns: 1, rows: 1 } }
];

/** Opens `element` as a modal dialog, or merely open where the environment has no modal dialogs, as jsdom. */
function showModal(element: HTMLDialogElement) {
  if (typeof element.showModal === 'function') {
    element.showModal();
  } else {
    element.setAttribute('open', '');
  }
}
