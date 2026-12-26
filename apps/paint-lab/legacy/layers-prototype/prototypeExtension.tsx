import {
  LayerActionTile,
  LayerBlendRow,
  LegoSlider,
  type LayerNode,
  type LayersStripExtension
} from '@app-game/paint/kit';
import { For, Show, type Accessor } from 'solid-js';
import { BlendIfScale } from './BlendIfScale';
import {
  defaultBlendIf,
  findPrototypeNode,
  isDefaultBlendIfRange,
  isEffectivelyVisible,
  layerColorHex,
  layerColorTags,
  lockToggles,
  prototypeNode,
  isPsdBlendMode,
  type BlendIfRange,
  type LayerLocks,
  type LayerLockKind
} from './layerExtras';
import type { MockLayersService } from './mockLayers';
import { PaperRow } from './PaperRow';
import styles from './PrototypeExtension.module.css';

/**
 * What the prototype adds to the layers strip beyond the drawing's properties: a Reference badge, a colour tag dot,
 * Fill beside Opacity on the Blending page, the Locks, Color tag and Blend If pages, Solo on a long press of the eye,
 * the pinned Paper row, favourite blend modes, Clear, and an Undo of its own in the toast. Edits go to `mock`, which
 * keeps them as it does every other layer property.
 */
export function prototypeExtension(
  mock: Pick<
    MockLayersService,
    | 'layers'
    | 'update'
    | 'soloId'
    | 'toggleSolo'
    | 'paper'
    | 'setPaper'
    | 'favoriteBlends'
    | 'toggleFavoriteBlend'
    | 'clear'
    | 'canUndo'
    | 'undo'
  >
): LayersStripExtension {
  return {
    eye: {
      longPress: mock.toggleSolo,
      tap(node) {
        // A press on the eye of the soloed layer ends the Solo instead of hiding the layer.
        if (mock.soloId() === node.id) {
          mock.toggleSolo(node.id);
          return true;
        }

        return false;
      },
      shown: (node) => isEffectivelyVisible(mock.layers(), node, mock.soloId()),
      marked: (id) => mock.soloId() === id
    },
    footer: (view) => <PaperRow paper={mock.paper} set={mock.setPaper} {...view} />,
    toastActions: (dismiss) => (
      <Show when={mock.canUndo()}>
        <button
          type="button"
          onClick={() => {
            mock.undo();
            dismiss();
          }}
        >
          Undo
        </button>
      </Show>
    ),
    actions: (layer) => <LayerActionTile icon="erase" label="Clear" onClick={() => mock.clear(layer().id)} />,
    blendListHead: ({ modes, selected, choose }) => (
      <Show when={mock.favoriteBlends().length > 0}>
        <p class={styles.sectionLabel}>Favorites</p>
        <For each={mock.favoriteBlends().flatMap((id) => modes().filter((mode) => mode.id === id))}>
          {(mode) => (
            <LayerBlendRow
              label={mode.label}
              short={mode.short}
              selected={selected() === mode.id}
              onSelect={() => choose(mode.id)}
            >
              <FavoriteStar mock={mock} id={mode.id} label={mode.label} />
            </LayerBlendRow>
          )}
        </For>
      </Show>
    ),
    blendRowEnd: (mode) => <FavoriteStar mock={mock} id={mode.id} label={mode.label} />,
    badges: (node) => (
      <Show when={prototypeNode(node()).reference}>
        <span class={styles.refBadge}>Ref</span>
      </Show>
    ),
    marker: (node, place) => (
      <Show when={layerColorHex(prototypeNode(node()).colorTag)}>
        {(hex) =>
          place.kind === 'tile' ? (
            <span
              class={styles.colorDot}
              data-strip-dot=""
              data-shifted={place.shifted() ? '' : undefined}
              style={{ background: hex() }}
            />
          ) : (
            <span class={styles.colorDot} style={{ background: hex() }} />
          )
        }
      </Show>
    ),
    blendingSliders: (layer) => (
      <LegoSlider
        label="Fill"
        value={prototypeNode(layer()).fill ?? 100}
        vertical
        onChange={fillEditor(mock, layer)}
      />
    ),
    pages: [
      {
        id: 'locks',
        title: 'Locks',
        icon: 'lock',
        summary: (layer) => locksSummary(layer()),
        body: (layer) => (
          <>
            <div class={styles.lightToggleGrid}>
              <For each={lockToggles}>
                {(toggle) => (
                  <button
                    type="button"
                    class={styles.lightToggleTile}
                    aria-pressed={prototypeNode(layer()).locks?.[toggle.kind] ? 'true' : 'false'}
                    onClick={() =>
                      mock.update(layer().id, { locks: lockPatch(toggle.kind, !prototypeNode(layer()).locks?.[toggle.kind]) })
                    }
                  >
                    {toggle.label}
                  </button>
                )}
              </For>
            </div>
            <button
              type="button"
              class={styles.lightToggleTile}
              aria-pressed={prototypeNode(layer()).reference ? 'true' : 'false'}
              onClick={() => mock.update(layer().id, { reference: !prototypeNode(layer()).reference })}
            >
              Reference layer
            </button>
          </>
        )
      },
      {
        id: 'color',
        title: 'Color tag',
        icon: 'picker',
        summary: (layer) => (
          <Show when={layerColorHex(prototypeNode(layer()).colorTag)} fallback="None">
            {(hex) => <span class={styles.navColorDot} style={{ background: hex() }} />}
          </Show>
        ),
        body: (layer) => (
          <div class={styles.tagTile} role="group" aria-label="Color tag">
            <For each={layerColorTags}>
              {(tag) => (
                <button
                  type="button"
                  class={styles.tagDot}
                  aria-label={`Tag ${tag.label}`}
                  aria-pressed={(prototypeNode(layer()).colorTag ?? 'none') === tag.id ? 'true' : 'false'}
                  data-none={tag.hex === undefined ? '' : undefined}
                  style={tag.hex ? { background: tag.hex } : undefined}
                  onClick={() => mock.update(layer().id, { colorTag: tag.id })}
                />
              )}
            </For>
          </div>
        )
      },
      {
        id: 'blendif',
        title: 'Blend If',
        icon: 'sliders',
        summary: (layer) => (blendIfModified(layer()) ? 'Custom' : 'Default'),
        headerAction: { icon: 'reset', label: 'Reset', run: (layer) => mock.update(layer.id, { blendIf: defaultBlendIf() }) },
        body: (layer) => (
          <>
            <p class={styles.popHint}>Tap a handle to split feathering halves; drag any handle across 0–255.</p>
            <BlendIfScale
              title="This Layer"
              range={(prototypeNode(layer()).blendIf ?? defaultBlendIf()).thisLayer}
              onChange={blendIfEditor(mock, layer, 'thisLayer')}
            />
            <BlendIfScale
              title="Underlying"
              range={(prototypeNode(layer()).blendIf ?? defaultBlendIf()).underlying}
              onChange={blendIfEditor(mock, layer, 'underlying')}
            />
          </>
        )
      }
    ]
  };
}

/** The Locks row's trailing text: the locks and the Reference flag that are on, or `Off`. */
function locksSummary(node: LayerNode) {
  const layer = prototypeNode(node);
  const active: string[] = [];
  if (layer.locks?.alpha) {
    active.push('Alpha');
  }

  if (layer.locks?.pixels) {
    active.push('Pixels');
  }

  if (layer.locks?.position) {
    active.push('Move');
  }

  if (layer.locks?.all) {
    active.push('All');
  }

  if (layer.reference) {
    active.push('Ref');
  }

  return active.length > 0 ? active.join(', ') : 'Off';
}

function blendIfModified(node: LayerNode) {
  const range = prototypeNode(node).blendIf;
  return !!range && (!isDefaultBlendIfRange(range.thisLayer) || !isDefaultBlendIfRange(range.underlying));
}

/** A `locks` patch setting the one lock `kind`. */
function lockPatch(kind: LayerLockKind, locked: boolean) {
  const patch: Partial<LayerLocks> = {};
  patch[kind] = locked;
  return patch;
}

/**
 * The Fill setter of the layer shown now. A slider takes it when a drag begins, so a popover that follows the selection
 * mid-drag does not redirect the edit. A value the layer already has is no edit, so a gesture that ends where the layer
 * is adds nothing to the history, and nothing is written once the layer is gone.
 */
function fillEditor(mock: Pick<MockLayersService, 'layers' | 'update'>, layer: Accessor<LayerNode>) {
  const { id } = layer();
  return (fill: number) => {
    const current = findPrototypeNode(mock.layers(), id);
    if (current && fill !== (current.fill ?? 100)) {
      mock.update(id, { fill });
    }
  };
}

/**
 * The setter of one half of the Blend If ranges of the layer shown now, taken by a scale when a drag begins: the layer
 * is fixed then, so a popover that follows the selection mid-drag does not redirect the edit. The other half is read
 * when the edit is made, so a change to it meanwhile, such as a split by a second input, stays.
 */
function blendIfEditor(
  mock: Pick<MockLayersService, 'layers' | 'update'>,
  layer: Accessor<LayerNode>,
  half: 'thisLayer' | 'underlying'
) {
  const { id } = layer();
  return (range: BlendIfRange) => {
    const current = findPrototypeNode(mock.layers(), id);
    if (!current) {
      return;
    }

    const ranges = current.blendIf ?? defaultBlendIf();
    mock.update(id, { blendIf: { ...ranges, [half]: range } });
  };
}

/** The star at the end of a blend mode's row, which makes the mode a favourite or not. */
function FavoriteStar(props: { mock: Pick<MockLayersService, 'favoriteBlends' | 'toggleFavoriteBlend'>; id: string; label: string }) {
  return (
    <button
      type="button"
      class={styles.starBtn}
      aria-label={`Favorite ${props.label}`}
      aria-pressed={props.mock.favoriteBlends().some((mode) => mode === props.id) ? 'true' : 'false'}
      onClick={() => {
        if (isPsdBlendMode(props.id)) {
          props.mock.toggleFavoriteBlend(props.id);
        }
      }}
    >
      {props.mock.favoriteBlends().some((mode) => mode === props.id) ? '★' : '☆'}
    </button>
  );
}
