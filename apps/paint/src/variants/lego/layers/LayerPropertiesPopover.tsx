import { adjustmentNames, type AdjustmentKind } from '@app-game/paint-core/adjustments';
import { effectNames } from '@app-game/paint-core/layerEffects';
import { createEventListener } from '@solid-primitives/event-listener';
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, onCleanup, Show, untrack } from 'solid-js';
import { SketchIcon, type SketchIconName } from '../../../shared/ui/SketchIcon';
import { PanelButton, PanelHeader } from '../../../shared/ui/PanelHeader';
import { besideRect } from '../board';
import { AdjustmentPage, resetSettings } from './AdjustmentPage';
import { EffectList, EffectSettings } from './EffectPages';
import type { LayersStripExtension } from './layersExtension';
import { blendModeGroups, blendModeInfo, type LayerField, type LayerNode, type LayersModel } from './layersModel';
import styles from './LayersStrip.module.css';
import { LegoSlider } from './LegoSlider';

/** The popover's own pages, `main`, `blending`, `mask`, `effects`, `effect` and `adjustment`, or the ID of a page the host plugs in. */
type PopoverPage = string;

/**
 * Native LEGO Paint Layer Properties popover (`popover="manual"`): a dark `.popup` plate carrying light
 * `--lego-tile` tiles, a native pointer-driven `Opacity` slider, fused toggle segments, icon actions, and
 * `.settingsRows` navigation to nested subpages (`Blending` with a vertical Opacity slider, `Mask`, and the pages a host
 * plugs in through `extension`). Follows selection across tiles without closing-and-reopening flicker.
 *
 * Shows only what `model` and `extension` offer (see `LayersModel` and `LayersStripExtension`): the model's blend
 * modes, alpha lock, clipping, masks and groups, and the host's pages, sliders, actions and blend list additions. A folder of a model whose folders only blend (`groups.blendOnly`) shows
 * its name, blend mode (Pass Through first) and opacity, visibility in place of the layer toggles, and Duplicate, Group,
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
  /** Moves the popover along with the active layer, before a command that adds one. */
  onFollowActive: () => void;
}) {
  const [page, setPage] = createSignal<PopoverPage>(untrack(() => homePage(props.layer)));
  /** Whether the Blending page lists every mode rather than the common ones and the layer's own. */
  const [everyMode, setEveryMode] = createSignal(false);
  const [editingName, setEditingName] = createSignal(false);
  /** The effect that the `effect` page shows, by its place in the layer's effects. */
  const [openEffect, setOpenEffect] = createSignal(0);
  const [element, setElement] = createSignal<HTMLDivElement>();
  const [place, setPlace] = createSignal<{ x: number; y: number }>({ x: 16, y: 16 });

  const layer = () => props.layer;
  const model = () => props.model;
  const capabilities = () => props.model.capabilities;
  const busy = () => !props.model.ready();

  /** The followed layer's ID alone: an edit to another field rebuilds `props.layer` but must not restart the popover. */
  const layerId = createMemo(() => props.layer.id);
  const fields = createMemo(() => props.model.properties(layerId()));

  // Reset inline name editing and a subpage the layer does not have when selection switches to another layer.
  createEffect(layerId, () => {
    nameDraft = false;
    setEditingName(false);
    const next = untrack(() => {
      const current = page();
      const home = homePage(props.layer);
      if (current === 'blending' && home === 'main') {
        return current;
      }

      return (current === 'mask' && props.layer.mask) || openPage() ? current : home;
    });
    setPage(next);
  });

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
      setPlace(besideRect(rect, { width: 340, height: 420 }, view));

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
      setPage(page() === 'effect' ? 'effects' : 'main');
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

  const mode = () => blendModeInfo(capabilities().blendModes, fields().blend.read());
  /** A folder that blends but has no locks, clipping, mask or merging of its own; see `groups.blendOnly`. */
  const blendOnly = () => layer().type === 'group' && !!model().groups?.blendOnly;
  const isActiveMask = () => model().activeId() === layer().id && model().masks?.target() === 'mask';
  const availableModes = () =>
    capabilities().blendModes.filter((mode) => (layer().type === 'group' ? true : !mode.groupOnly));
  const shownModes = () => {
    const modes = availableModes();
    return everyMode() || !modes.some((mode) => mode.common)
      ? modes
      : modes.filter((mode) => mode.common || mode.id === fields().blend.read());
  };
  const hasLock = (kind: string) => capabilities().locks.includes(kind) && !layer().adjustment;
  const hasQuickToggles = () => hasLock('alpha') || capabilities().clipping || !!model().masks;
  const pages = () => (props.extension?.pages ?? []).filter((entry) => entry.offered?.(layer()) ?? true);
  const hasNavigation = () => pages().length > 0;
  /** The settings of an adjustment layer that can be edited here. */
  const settings = () => (model().adjustments ? layer().adjustment?.settings : undefined);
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

  /** The header of a page inside the popover, which leads back to the layer's own. */
  const PageHeader = (own: { title: string; children?: JSX.Element }) => (
    <PanelHeader
      title={own.title}
      back={{ label: 'Layer properties', onBack: () => setPage('main') }}
      onClose={props.onClose}
    >
      {own.children}
    </PanelHeader>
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
          <PanelHeader
            title={layer().name}
            lead={
              <div class={styles.nameThumb}>
                <Show when={layer().type !== 'group'} fallback={<SketchIcon name="folder" size={16} />}>
                  <Show when={layer().thumb} fallback={<SketchIcon name={layer().icon ?? 'paper'} size={16} />}>
                    {(src) => <img src={src()} alt="" />}
                  </Show>
                </Show>
              </div>
            }
            naming={
              editingName() ? (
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
              ) : undefined
            }
            onClose={props.onClose}
          >
            <Show when={!editingName()}>
              <PanelButton label="Rename layer" icon="rename" onPress={editName} />
            </Show>
          </PanelHeader>

          {/* 2. Blend mode light tile */}
          <button
            type="button"
            class={styles.tileRowBtn}
            aria-label="Open blend modes"
            onClick={() => {
              setEveryMode(false);
              setPage('blending');
            }}
          >
            <span class={styles.tileRowLead}>
              <Show
                when={props.extension?.blendPicture && mode()}
                fallback={<SketchIcon name="gradient" size={16} />}
                keyed
              >
                {(shown) => <span class={styles.blendPicture}>{props.extension!.blendPicture!(shown)}</span>}
              </Show>
              <span>Blend mode</span>
            </span>
            <span class={styles.tileRowValue}>
              {mode().label} <span aria-hidden="true">›</span>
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
              <span>Duplicate</span>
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
            <Show when={(model().adjustments || model().effects) && !layer().adjustment}>
              <button type="button" class={styles.actionTile} disabled={busy()} onClick={() => setPage('effects')}>
                <SketchIcon name="sliders" size={16} />
                <span>Effects</span>
              </button>
            </Show>
            {props.extension?.actions?.(layer, props.onClose)}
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
          <Show when={hasNavigation() || settings()}>
            <div class={styles.navList} role="group" aria-label="More layer settings">
              <Show when={settings()}>
                {(current) => (
                  <button type="button" class={styles.navRow} onClick={() => setPage('adjustment')}>
                    <span class={styles.navIcon}>
                      <SketchIcon name="sliders" size={14} />
                    </span>
                    <span class={styles.navLabel}>{adjustmentNames[current().kind]}</span>
                    <span class={styles.navTrailing} />
                    <span class={styles.navChevron} aria-hidden="true">
                      ›
                    </span>
                  </button>
                )}
              </Show>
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
        <PageHeader title="Blend mode" />
        <div class={styles.blendingSplit}>
          <div class={styles.blendList} role="listbox" aria-label="Blend modes">
            {props.extension?.blendListHead?.({
              modes: availableModes,
              selected: () => fields().blend.read(),
              choose: (id) => fields().blend.set(id)
            })}

            <For
              each={
                everyMode() || !shownModes().some((mode) => mode.common) ? blendModeGroups(shownModes()) : ['Common']
              }
            >
              {(groupName) => {
                const entries = () => shownModes().filter((mode) => groupName === 'Common' || mode.group === groupName);
                return (
                  <Show when={entries().length > 0}>
                    <Show when={groupName !== 'Common'}>
                      <p class={styles.sectionLabel}>{groupName}</p>
                    </Show>
                    <For each={entries()}>
                      {(mode) => (
                        <LayerBlendRow
                          label={mode.label}
                          short={mode.short}
                          picture={props.extension?.blendPicture && (() => props.extension!.blendPicture!(mode))}
                          selected={fields().blend.read() === mode.id}
                          onSelect={() => fields().blend.set(mode.id)}
                        >
                          {props.extension?.blendRowEnd?.(mode)}
                        </LayerBlendRow>
                      )}
                    </For>
                  </Show>
                );
              }}
            </For>
            <Show when={shownModes().length < availableModes().length}>
              <button type="button" class={styles.blendMore} onClick={() => setEveryMode(true)}>
                All modes
              </button>
            </Show>
          </div>

          <div class={styles.verticalSliders}>
            <LegoSlider label="Opacity" value={fields().opacity.read()} vertical onChange={fields().opacity.set} />
            {props.extension?.blendingSliders?.(layer)}
          </div>
        </div>
      </Show>

      {/* SUBPAGE: EFFECTS (those of this layer, and the effects and adjustments that can be put on it) */}
      <Show when={page() === 'effects'}>
        <div class={styles.popGrid}>
          <PageHeader title="Effects" />
          <Show when={model().effects}>
            {(effects) => (
              <EffectList
                effects={layer().effects ?? []}
                color={effects().color()}
                disabled={busy()}
                onChange={(next) => effects().set(layer().id, next)}
                onOpen={(index) => {
                  setOpenEffect(index);
                  setPage('effect');
                }}
              />
            )}
          </Show>
          <Show when={model().adjustments}>
            {(adjustments) => (
              <>
                <p class={styles.sectionLabel}>Recolor</p>
                <div class={styles.lightToggleGrid} role="group" aria-label="Add adjustment">
                  <For each={adjustmentKinds}>
                    {(kind) => (
                      <button
                        type="button"
                        class={styles.lightToggleTile}
                        disabled={busy()}
                        onClick={() => {
                          props.onFollowActive();
                          adjustments().add(layer().id, kind);
                        }}
                      >
                        {adjustmentNames[kind]}
                      </button>
                    )}
                  </For>
                </div>
              </>
            )}
          </Show>
        </div>
      </Show>

      {/* SUBPAGE: EFFECT (the settings of one effect) */}
      <Show when={page() === 'effect' ? model().effects : undefined}>
        {(effects) => {
          const list = () => layer().effects ?? [];
          const name = () => {
            const effect = list()[openEffect()];
            return effect && effectNames[effect.kind];
          };
          return (
            <div class={styles.popGrid}>
              <PanelHeader
                title={name() ?? 'Effect'}
                back={{ label: 'Effects', onBack: () => setPage('effects') }}
                onClose={props.onClose}
              >
                <PanelButton
                  label={`Delete ${name() ?? 'effect'}`}
                  icon="trash"
                  onPress={() => {
                    const removed = openEffect();
                    setPage('effects');
                    effects().set(
                      layer().id,
                      list().filter((_, index) => index !== removed)
                    );
                  }}
                />
              </PanelHeader>
              <EffectSettings
                effects={list()}
                index={openEffect()}
                color={effects().color()}
                onPreview={(next) => effects().preview(layer().id, next)}
                onChange={(next) => effects().set(layer().id, next)}
                onMove={setOpenEffect}
              />
            </div>
          );
        }}
      </Show>

      {/* SUBPAGE: ADJUSTMENT (the settings of an adjustment layer) */}
      <Show when={page() === 'adjustment' ? settings() : undefined}>
        {(current) => (
          <div class={styles.popGrid}>
            <PageHeader title={adjustmentNames[current().kind]}>
              <PanelButton
                label="Reset"
                icon="reset"
                onPress={() => model().adjustments?.set(layer().id, resetSettings(current()))}
              />
            </PageHeader>
            <AdjustmentPage
              settings={current()}
              onPreview={(next) => model().adjustments?.preview(layer().id, next)}
              onCommit={(next) => model().adjustments?.set(layer().id, next)}
            />
          </div>
        )}
      </Show>

      {/* SUBPAGE: MASK */}
      <Show when={page() === 'mask' && model().masks && layer().mask ? model().masks : undefined}>
        {(masks) => (
          <div class={styles.popGrid}>
            <PageHeader title="Mask" />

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
            <PageHeader title={entry().title}>
              <Show when={entry().headerAction}>
                {(action) => (
                  <PanelButton label={action().label} icon={action().icon} onPress={() => action().run(layer())} />
                )}
              </Show>
            </PageHeader>
            {entry().body(layer)}
          </div>
        )}
      </Show>
    </div>
  );
}

/** Adjustments in the order they are offered. */
const adjustmentKinds: readonly AdjustmentKind[] = ['curves', 'hueSaturation'];

/** The page the popover opens on: an adjustment's settings, which it is opened for, or the layer's properties. */
function homePage(layer: LayerNode): PopoverPage {
  return layer.adjustment?.settings ? 'adjustment' : 'main';
}

/**
 * One mode in the Blending list: its picture and name, or its name and short badge, as a selectable option, and `children` after it, such as a
 * host's favourite star. Shared with a host that lists modes of its own, as in a Favorites section.
 */
export function LayerBlendRow(props: {
  label: string;
  short: string;
  /** Drawn before the name, in place of the short name after it. */
  picture?: () => JSX.Element;
  selected: boolean;
  onSelect: () => void;
  children?: JSX.Element;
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
        <Show when={props.picture}>
          {(picture) => <span class={styles.blendPicture}>{picture()()}</span>}
        </Show>
        <span class={styles.blendName}>{props.label}</span>
        <Show when={!props.picture}>
          <span class={styles.popMuted}>{props.short}</span>
        </Show>
      </button>
      {props.children}
    </div>
  );
}

/** An action tile of the popover's action row, such as Delete: an icon over a label. A host's actions use it too. */
export function LayerActionTile(props: {
  icon: SketchIconName;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Marks a destructive action. */
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      class={styles.actionTile}
      data-danger={props.danger ? '' : undefined}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      <SketchIcon name={props.icon} size={16} />
      <span>{props.label}</span>
    </button>
  );
}
