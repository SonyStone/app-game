import { createEventListener } from '@solid-primitives/event-listener';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import { besideRect } from '../board';
import { createPressFollower } from './createPressFollower';
import type { LayersStripExtension } from './layersExtension';
import {
  blendModeGroups,
  blendModeInfo,
  paperPresets,
  type LayerField,
  type LayerLockKind,
  type LayerNode,
  type LayersModel,
  type PsdBlendMode
} from './layersModel';
import styles from './LayersStrip.module.css';

/** The popover's own pages, `main`, `blending` and `mask`, or the ID of a page the host plugs in. */
type PopoverPage = string;

/**
 * Native LEGO Paint Layer Properties popover (`popover="manual"`): a dark `.popup` plate carrying light
 * `--lego-tile` tiles, a native pointer-driven `Opacity` slider, fused toggle segments, icon actions, and
 * `.settingsRows` navigation to nested subpages (`Blending` with a vertical Opacity slider, `Mask`, and the pages a host
 * plugs in through `extension`). Follows selection across tiles without closing-and-reopening flicker.
 *
 * Shows only what `model` and `extension` offer (see `LayersModel` and `LayersStripExtension`): the model's blend
 * modes, alpha lock, clipping, masks, groups and clearing, and the host's pages and sliders. A folder of a model whose folders only blend (`groups.blendOnly`) shows
 * its name, blend mode (Pass Through first) and opacity, visibility in place of the layer toggles, and Dup, Group,
 * Ungroup and Delete. A name is committed on Enter or blur and a slider on release, so each edit is one change of the
 * model. Duplicate, Group, Merge and Delete wait for `model.ready()`.
 */
export function LayerPropertiesPopover(props: {
  anchor: Element;
  layer: LayerNode;
  model: LayersModel;
  /** The pages and Blending sliders the host adds. */
  extension?: LayersStripExtension;
  onClose: () => void;
}) {
  const [page, setPage] = createSignal<PopoverPage>('main');
  const [editingName, setEditingName] = createSignal(false);
  const [element, setElement] = createSignal<HTMLDivElement>();
  const [place, setPlace] = createSignal<{ x: number; y: number }>({ x: 16, y: 16 });

  const layer = () => props.layer;
  const model = () => props.model;
  const capabilities = () => props.model.capabilities;
  const busy = () => !props.model.ready();

  /** The followed layer's ID alone: an edit to another field rebuilds `props.layer` but must not restart the popover. */
  const layerId = createMemo(() => props.layer.id);
  const fields = createMemo(() => props.model.properties(layerId()));

  // Reset inline name editing and invalid mask subpage when selection switches to another layer.
  createEffect(
    layerId,
    () => {
      nameDraft = false;
      setEditingName(false);
      if (untrack(() => page() === 'mask' && !props.layer.mask)) {
        setPage('main');
      }
    }
  );

  // Re-position beside the active anchor tile whenever the popover mounts or follows selection.
  createEffect(
    () => ({ popover: element(), anchor: props.anchor }),
    ({ popover, anchor }) => {
      if (!popover) {
        return;
      }

      const anchorRect = anchor.getBoundingClientRect();
      const view = {
        width: Math.max(320, window.innerWidth || 1024),
        height: Math.max(320, window.innerHeight || 768)
      };
      const rect = {
        left: anchorRect.left,
        top: anchorRect.top,
        width: anchorRect.width || 60,
        height: anchorRect.height || 60
      };
      setPlace(besideRect(rect, { width: 276, height: 420 }, view));

      try {
        if (!popover.matches(':popover-open')) {
          popover.showPopover?.();
        }
      } catch {
        // Popover API unsupported in jsdom; fixed positioning still applies.
      }
    }
  );

  onCleanup(() => {
    const popover = element();
    try {
      if (popover?.matches(':popover-open')) {
        popover.hidePopover?.();
      }
    } catch {
      // Ignore jsdom popover teardown.
    }
  });

  // Single capture listener for outside presses; ignores clicks inside `[data-layers-strip]` so tiles can switch/toggle cleanly.
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const popover = element();
      if (!popover || !(event.target instanceof Element)) {
        return;
      }

      if (popover.contains(event.target) || event.target.closest('[data-layers-strip]')) {
        return;
      }

      props.onClose();
    },
    { capture: true }
  );

  createEventListener(window, 'keydown', (event) => {
    if (event.key !== 'Escape') {
      return;
    }

    event.preventDefault();
    if (editingName()) {
      nameDraft = false;
      setEditingName(false);
    } else if (page() !== 'main') {
      setPage('main');
    } else {
      props.onClose();
    }
  });

  /** Whether the name field still holds an edit to commit; Enter and the blur that may follow commit it once. */
  let nameDraft = false;
  /** The name the field started from; a rename elsewhere meanwhile must not overwrite the draft. */
  const [nameStart, setNameStart] = createSignal('');
  /** The name field of the layer whose rename began. */
  let nameField: LayerField<string> | undefined;
  const editName = () => {
    nameDraft = true;
    nameField = fields().name;
    setNameStart(layer().name);
    setEditingName(true);
  };

  /** Commits a nonempty changed name and leaves editing; an empty name keeps the old one. */
  const commitName = (value: string) => {
    if (!nameDraft) {
      return;
    }

    nameDraft = false;
    setEditingName(false);
    // A field closed without a change keeps whatever the name became meanwhile.
    if (value.trim() !== nameStart()) {
      nameField?.set(value);
    }
  };

  const modeLabel = () => blendModeInfo(fields().blend.read()).label;
  /** A folder that blends but has no locks, clipping, mask or merging of its own; see `groups.blendOnly`. */
  const blendOnly = () => layer().type === 'group' && !!model().groups?.blendOnly;
  const isActiveMask = () => model().activeId() === layer().id && model().masks?.target() === 'mask';
  const availableModes = () =>
    capabilities().blendModes.filter((mode) => (layer().type === 'group' ? true : !mode.groupOnly));
  const hasLock = (kind: LayerLockKind) => capabilities().locks.includes(kind);
  const hasQuickToggles = () => hasLock('alpha') || capabilities().clipping || !!model().masks;
  const pages = () => props.extension?.pages ?? [];
  const hasNavigation = () => pages().length > 0;
  const openPage = () => pages().find((candidate) => candidate.id === page());

  /** Adds a mask, or opens the Mask page of a node that has one; a folder has it too. Nothing without masks. */
  const maskButton = () => (
    <Show when={model().masks}>
      {(masks) => (
        <button
          type="button"
          class={styles.fusedBtn}
          aria-label={layer().mask ? 'Open mask settings' : 'Add mask'}
          aria-pressed={layer().mask ? 'true' : 'false'}
          onClick={() => {
            if (!layer().mask) {
              masks().add(layer().id);
            } else {
              setPage('mask');
            }
          }}
        >
          <span aria-hidden="true">◐</span>
          <span>{layer().mask ? 'Mask ›' : 'Mask'}</span>
        </button>
      )}
    </Show>
  );

  return (
    <div
      ref={setElement}
      class={styles.popover}
      popover="manual"
      role="dialog"
      aria-label={`Layer properties: ${layer().name}`}
      data-keeps-panel
      style={{ left: `${place().x}px`, top: `${place().y}px` }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {/* MAIN PAGE */}
      <Show when={page() === 'main'}>
        <div class={styles.popGrid}>
          {/* 1. Light header tile: 1×1 thumb + 5×1 inline editable name */}
          <div class={styles.nameCard}>
            <div class={styles.nameThumb}>
              <Show when={layer().type !== 'group'} fallback={<SketchIcon name="folder" size={16} />}>
                <Show when={layer().thumb} fallback={<SketchIcon name="paper" size={16} />}>
                  {(src) => <img src={src()} alt="" />}
                </Show>
              </Show>
            </div>
            <Show
              when={editingName()}
              fallback={
                <button type="button" class={styles.nameBtn} aria-label="Rename layer" onClick={editName}>
                  <span class={styles.nameText}>{layer().name}</span>
                  <SketchIcon name="pencil" size={14} />
                </button>
              }
            >
              <input
                type="text"
                class={styles.nameInput}
                aria-label="Layer name"
                maxlength={64}
                value={nameStart()}
                autofocus
                onBlur={(event) => commitName(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    commitName(event.currentTarget.value);
                  }
                }}
              />
            </Show>
          </div>

          {/* 2. Blend mode light tile */}
          <button
            type="button"
            class={styles.tileRowBtn}
            aria-label="Open blend modes"
            onClick={() => setPage('blending')}
          >
            <span class={styles.tileRowLead}>
              <SketchIcon name="gradient" size={16} />
              <span>Blend mode</span>
            </span>
            <span class={styles.tileRowValue}>
              {modeLabel()} <span aria-hidden="true">›</span>
            </span>
          </button>

          {/* 3. Native LEGO Opacity slider tile (no native <input type="range">) */}
          <LegoSlider label="Opacity" value={fields().opacity.read()} onChange={fields().opacity.set} />

          {/* 4. A blending folder's visibility, in place of the layer toggles it does not have */}
          <Show when={blendOnly()}>
            <div class={styles.fusedRow} role="group" aria-label="Folder visibility">
              <button
                type="button"
                class={styles.fusedBtn}
                aria-pressed={fields().visible.read() ? 'true' : 'false'}
                onClick={() => fields().visible.set(!fields().visible.read())}
              >
                <SketchIcon name={fields().visible.read() ? 'eye' : 'hidden'} size={14} />
                <span>{fields().visible.read() ? 'Shown' : 'Hidden'}</span>
              </button>
              {maskButton()}
            </div>
          </Show>

          {/* 4. Fused main toggle tiles: α Lock | ↳ Clip | ◐ Mask › */}
          <Show when={hasQuickToggles() && !blendOnly()}>
            <div class={styles.fusedRow} role="group" aria-label="Layer quick toggles">
              <Show when={hasLock('alpha')}>
                <button
                  type="button"
                  class={styles.fusedBtn}
                  aria-pressed={fields().alphaLock.read() ? 'true' : 'false'}
                  onClick={() => fields().alphaLock.set(!fields().alphaLock.read())}
                >
                  <span aria-hidden="true">α</span>
                  <span>Lock</span>
                </button>
              </Show>
              <Show when={capabilities().clipping}>
                <button
                  type="button"
                  class={styles.fusedBtn}
                  aria-pressed={fields().clipping.read() ? 'true' : 'false'}
                  onClick={() => fields().clipping.set(!fields().clipping.read())}
                >
                  <span aria-hidden="true">↳</span>
                  <span>Clip</span>
                </button>
              </Show>
              {maskButton()}
            </div>
          </Show>

          {/* 5. Icon actions row: Duplicate, Group, Merge, Clear — gap — Delete */}
          <div class={styles.actionsRow} role="group" aria-label="Layer actions">
            <button
              type="button"
              class={styles.actionTile}
              disabled={busy()}
              onClick={() => {
                model().duplicate(layer().id);
                props.onClose();
              }}
            >
              <SketchIcon name="copy" size={16} />
              <span>Dup</span>
            </button>
            <Show when={model().groups}>
              {(groups) => (
                <button
                  type="button"
                  class={styles.actionTile}
                  disabled={busy()}
                  onClick={() => {
                    groups().group([layer().id]);
                    props.onClose();
                  }}
                >
                  <SketchIcon name="folder" size={16} />
                  <span>Group</span>
                </button>
              )}
            </Show>
            <Show
              when={blendOnly() && model().groups?.ungroup}
              fallback={
                <button
                  type="button"
                  class={styles.actionTile}
                  disabled={busy() || !model().canMergeDown(layer().id)}
                  onClick={() => {
                    model().mergeDown(layer().id);
                    props.onClose();
                  }}
                >
                  <SketchIcon name="mergeDown" size={16} />
                  <span>Merge</span>
                </button>
              }
            >
              {(ungroup) => (
                <button
                  type="button"
                  class={styles.actionTile}
                  disabled={busy()}
                  onClick={() => {
                    ungroup()(layer().id);
                    props.onClose();
                  }}
                >
                  <SketchIcon name="folder" size={16} />
                  <span>Ungroup</span>
                </button>
              )}
            </Show>
            <Show when={model().clear}>
              {(clear) => (
                <button type="button" class={styles.actionTile} onClick={() => clear()(layer().id)}>
                  <SketchIcon name="erase" size={16} />
                  <span>Clear</span>
                </button>
              )}
            </Show>
            <span class={styles.actionSpacer} aria-hidden="true" />
            <button
              type="button"
              class={styles.actionTile}
              data-danger=""
              disabled={busy() || !model().canDelete(layer().id)}
              onClick={() => {
                model().delete(layer().id);
                props.onClose();
              }}
            >
              <SketchIcon name="trash" size={16} />
              <span>Delete</span>
            </button>
          </div>

          {/* 6. SettingsRows-style navigation block on the dark plate */}
          <Show when={hasNavigation()}>
            <div class={styles.navList} role="group" aria-label="More layer settings">
              <For each={pages()}>
                {(entry) => (
                  <button
                    type="button"
                    class={styles.navRow}
                    aria-label={`Open ${entry.title}`}
                    onClick={() => setPage(entry.id)}
                  >
                    <span class={styles.navIcon}>
                      <SketchIcon name={entry.icon} size={14} />
                    </span>
                    <span class={styles.navLabel}>{entry.title}</span>
                    <span class={styles.navTrailing}>{entry.summary(layer)}</span>
                    <span class={styles.navChevron} aria-hidden="true">
                      ›
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      </Show>

      {/* SUBPAGE: BLENDING (the model's modes on the left + vertical Opacity and the host's sliders on the right) */}
      <Show when={page() === 'blending'}>
        <div class={styles.subHeader}>
          <button type="button" class={styles.popBack} onClick={() => setPage('main')}>
            ‹ Back
          </button>
          <h3 class={styles.popTitle}>Blending</h3>
        </div>
        <div class={styles.blendingSplit}>
          <div class={styles.blendList} role="listbox" aria-label="Blend modes">
            <Show when={model().favoriteBlends}>
              {(favorites) => (
                <>
                  <p class={styles.sectionLabel}>Favorites</p>
                  <For
                    each={favorites()
                      .modes()
                      .filter((id) => availableModes().some((m) => m.id === id))}
                  >
                    {(modeId) => {
                      const info = () => blendModeInfo(modeId);
                      return (
                        <BlendRow
                          mode={modeId}
                          label={info().label}
                          selected={fields().blend.read() === modeId}
                          favorite={true}
                          onSelect={() => fields().blend.set(modeId)}
                          onToggleFav={() => favorites().toggle(modeId)}
                        />
                      );
                    }}
                  </For>
                </>
              )}
            </Show>

            <For each={blendModeGroups}>
              {(groupName) => {
                const entries = () => availableModes().filter((mode) => mode.group === groupName);
                return (
                  <Show when={entries().length > 0}>
                    <p class={styles.sectionLabel}>{groupName}</p>
                    <For each={entries()}>
                      {(mode) => (
                        <BlendRow
                          mode={mode.id}
                          label={mode.label}
                          selected={fields().blend.read() === mode.id}
                          favorite={model().favoriteBlends?.modes().includes(mode.id)}
                          onSelect={() => fields().blend.set(mode.id)}
                          onToggleFav={model().favoriteBlends && (() => model().favoriteBlends?.toggle(mode.id))}
                        />
                      )}
                    </For>
                  </Show>
                );
              }}
            </For>
          </div>

          <div class={styles.verticalSliders}>
            <LegoSlider label="Opacity" value={fields().opacity.read()} vertical onChange={fields().opacity.set} />
            {props.extension?.blendingSliders?.(layer)}
          </div>
        </div>
      </Show>

      {/* SUBPAGE: MASK */}
      <Show when={page() === 'mask' && model().masks && layer().mask ? model().masks : undefined}>
        {(masks) => (
          <div class={styles.popGrid}>
            <div class={styles.subHeader}>
              <button type="button" class={styles.popBack} onClick={() => setPage('main')}>
                ‹ Back
              </button>
              <h3 class={styles.popTitle}>Mask</h3>
            </div>

            <div class={styles.fusedRowTwo} role="group" aria-label="Paint target">
              <button
                type="button"
                class={styles.fusedBtn}
                aria-pressed={!isActiveMask() ? 'true' : 'false'}
                onClick={() => masks().setTarget(layer().id, 'layer')}
              >
                Layer
              </button>
              <button
                type="button"
                class={styles.fusedBtn}
                aria-pressed={isActiveMask() ? 'true' : 'false'}
                onClick={() => masks().setTarget(layer().id, 'mask')}
              >
                Mask
              </button>
            </div>

            <div class={styles.lightToggleGrid}>
              <button
                type="button"
                class={styles.lightToggleTile}
                aria-pressed={layer().mask?.enabled ? 'true' : 'false'}
                onClick={() => masks().toggleEnabled(layer().id)}
              >
                Enabled
              </button>
              <button
                type="button"
                class={styles.lightToggleTile}
                aria-pressed={masks().overlay() ? 'true' : 'false'}
                onClick={() => masks().toggleOverlay()}
              >
                Red overlay
              </button>
            </div>

            <Show when={masks().toggleLinked || (masks().apply && masks().canApply?.(layer().id))}>
              <div class={styles.lightToggleGrid}>
                <Show when={masks().toggleLinked}>
                  {(toggleLinked) => (
                    <button
                      type="button"
                      class={styles.lightToggleTile}
                      aria-pressed={layer().mask?.linked ? 'true' : 'false'}
                      onClick={() => toggleLinked()(layer().id)}
                    >
                      Linked
                    </button>
                  )}
                </Show>
                <Show when={masks().canApply?.(layer().id) ? masks().apply : undefined}>
                  {(apply) => (
                    <button
                      type="button"
                      class={styles.lightToggleTile}
                      onClick={() => {
                        apply()(layer().id);
                        setPage('main');
                      }}
                    >
                      Apply mask
                    </button>
                  )}
                </Show>
              </div>
            </Show>

            <div class={styles.lightToggleGrid}>
              <button
                type="button"
                class={styles.lightToggleTile}
                aria-pressed={layer().mask?.inverted ? 'true' : 'false'}
                onClick={() => masks().invert(layer().id)}
              >
                Invert mask
              </button>
              <button
                type="button"
                class={styles.lightToggleTile}
                data-danger=""
                onClick={() => {
                  masks().remove(layer().id);
                  setPage('main');
                }}
              >
                Delete mask
              </button>
            </div>
          </div>
        )}
      </Show>

      {/* SUBPAGES the host plugs in */}
      <Show when={openPage()}>
        {(entry) => (
          <div class={styles.popGrid}>
            <div class={styles.subHeader}>
              <button type="button" class={styles.popBack} onClick={() => setPage('main')}>
                ‹ Back
              </button>
              <h3 class={styles.popTitle}>{entry().title}</h3>
              <Show when={entry().headerAction}>
                {(action) => (
                  <button type="button" class={styles.popBack} onClick={() => action().run(layer())}>
                    {action().label}
                  </button>
                )}
              </Show>
            </div>
            {entry().body(layer)}
          </div>
        )}
      </Show>
    </div>
  );
}

/**
 * Native LEGO Paint pointer slider tile (`--lego-track`, `--lego-accent` fill, white thumb, readable value chip).
 * Supports both horizontal (main page `Opacity`) and vertical (`Blending` page `Opacity` and the host's sliders)
 * orientations.
 * A drag shows its value as it goes and calls `onChange` once, on release, with the value under the pointer even when
 * that is where the drag began (the layer may have changed meanwhile), so `onChange` drops a value that changes nothing;
 * a cancelled drag calls nothing. An arrow key changes it by 5 at once.
 */
export function LegoSlider(props: {
  label: string;
  value: number;
  vertical?: boolean;
  onChange: (next: number) => void;
}) {
  let trackRef!: HTMLDivElement;
  /** The value under the pointer during a drag, shown instead of `value` until release. */
  const [draft, setDraft] = createSignal<number>();
  const shown = () => draft() ?? props.value;
  /** Follows the slider's drag on the window, stopped if the popover closes mid-drag. */
  const followPress = createPressFollower();

  const valueAt = (clientX: number, clientY: number) => {
    const rect = trackRef.getBoundingClientRect();
    let fraction: number;
    if (props.vertical) {
      const height = rect.height || 100;
      fraction = 1 - (clientY - rect.top) / height;
    } else {
      const width = rect.width || 100;
      fraction = (clientX - rect.left) / width;
    }

    return Math.max(0, Math.min(100, Math.round(fraction * 100)));
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }

    event.stopPropagation();
    event.preventDefault();
    const pointer = event.pointerId;
    // The whole drag belongs to what the slider showed when it began, whatever the selection does meanwhile: the edit
    // goes to that layer's setter, which compares it with that layer's value at release.
    const commit = props.onChange;
    try {
      trackRef.setPointerCapture(pointer);
    } catch {
      // Unsupported in jsdom.
    }

    let latest = valueAt(event.clientX, event.clientY);
    setDraft(latest);

    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointer) {
        return;
      }

      latest = valueAt(moveEvent.clientX, moveEvent.clientY);
      setDraft(latest);
    };

    const onEnd = (endEvent: PointerEvent) => {
      if (endEvent.pointerId !== pointer) {
        return;
      }

      stopFollowing();
      setDraft(undefined);
      if (endEvent.type === 'pointerup') {
        commit(latest);
      }
    };

    const stopFollowing = followPress({ move: onMove, end: onEnd });
  };

  return (
    <div
      ref={trackRef}
      class={[styles.legoSlider, props.vertical && styles.legoSliderVertical]}
      role="slider"
      tabindex={0}
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={shown()}
      aria-orientation={props.vertical ? 'vertical' : 'horizontal'}
      style={{ '--fraction': `${shown()}%` }}
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
          event.preventDefault();
          props.onChange(Math.min(100, props.value + 5));
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
          event.preventDefault();
          props.onChange(Math.max(0, props.value - 5));
        }
      }}
    >
      <div class={styles.legoSliderFill} />
      <div class={styles.legoSliderThumb} />
      <div class={styles.legoSliderLabel}>
        <span>{props.label}</span>
        <span class={styles.legoSliderChip}>{shown()}%</span>
      </div>
    </div>
  );
}

/** Compact popover for choosing the pinned Paper tone and visibility in native LEGO popup style. */
export function PaperPopover(props: {
  anchor: Element;
  paper: NonNullable<LayersModel['paper']>;
  onClose: () => void;
}) {
  const [element, setElement] = createSignal<HTMLDivElement>();
  const [place, setPlace] = createSignal<{ x: number; y: number }>({ x: 16, y: 16 });

  createEffect(element, (popover) => {
    if (!popover) {
      return;
    }

    const anchorRect = props.anchor.getBoundingClientRect();
    const view = {
      width: Math.max(320, window.innerWidth || 1024),
      height: Math.max(320, window.innerHeight || 768)
    };
    setPlace(
      besideRect(
        {
          left: anchorRect.left,
          top: anchorRect.top,
          width: anchorRect.width || 60,
          height: anchorRect.height || 30
        },
        { width: 220, height: 140 },
        view
      )
    );

    try {
      if (!popover.matches(':popover-open')) {
        popover.showPopover?.();
      }
    } catch {
      // Popover unsupported in jsdom.
    }

    onCleanup(() => {
      try {
        if (popover.matches(':popover-open')) {
          popover.hidePopover?.();
        }
      } catch {
        // Ignore jsdom popover teardown.
      }
    });
  });

  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const popover = element();
      if (popover && event.target instanceof Element && !popover.contains(event.target)) {
        props.onClose();
      }
    },
    { capture: true }
  );

  const paper = () => props.paper.state();

  return (
    <div
      ref={setElement}
      class={styles.popover}
      popover="manual"
      role="dialog"
      aria-label="Paper settings"
      data-keeps-panel
      style={{ left: `${place().x}px`, top: `${place().y}px`, width: '220px' }}
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div class={styles.popGrid}>
        <div class={styles.subHeader}>
          <h3 class={styles.popTitle}>Paper</h3>
          <button
            type="button"
            class={styles.popBack}
            aria-pressed={paper().visible ? 'true' : 'false'}
            onClick={() => props.paper.set({ visible: !paper().visible })}
          >
            {paper().visible ? 'Visible' : 'Hidden'}
          </button>
        </div>
        <div class={styles.lightToggleGrid}>
          <For each={paperPresets}>
            {(preset) => (
              <button
                type="button"
                class={styles.lightToggleTile}
                aria-pressed={paper().color === preset.color ? 'true' : 'false'}
                onClick={() => props.paper.set({ color: preset.color, label: preset.label, visible: true })}
              >
                {preset.label}
              </button>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

/** One blend mode in the Blending list, with its favourite star where the model keeps favourites. */
function BlendRow(props: {
  mode: PsdBlendMode;
  label: string;
  selected: boolean;
  favorite?: boolean;
  onSelect: () => void;
  onToggleFav?: () => void;
}) {
  return (
    <div class={styles.blendItem}>
      <button
        type="button"
        class={styles.blendSelect}
        role="option"
        aria-selected={props.selected ? 'true' : 'false'}
        onClick={() => props.onSelect()}
      >
        <span>{props.label}</span>
        <span class={styles.popMuted}>{blendModeInfo(props.mode).short}</span>
      </button>
      <Show when={props.onToggleFav}>
        {(toggle) => (
          <button
            type="button"
            class={styles.starBtn}
            aria-label={`Favorite ${props.label}`}
            aria-pressed={props.favorite ? 'true' : 'false'}
            onClick={() => toggle()()}
          >
            {props.favorite ? '★' : '☆'}
          </button>
        )}
      </Show>
    </div>
  );
}
