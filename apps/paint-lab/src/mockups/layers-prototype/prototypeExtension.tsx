import {
  findNode,
  LegoSlider,
  type LayerLockKind,
  type BlendIfRange,
  type LayerNode,
  type LayersStripExtension
} from '@app-game/paint/lego/layers-strip';
import { For, Show, type Accessor } from 'solid-js';
import { BlendIfScale } from './BlendIfScale';
import { defaultBlendIf, isDefaultBlendIfRange, layerColorHex, layerColorTags, lockToggles } from './layerExtras';
import type { MockLayersService } from './mockLayers';
import styles from './PrototypeExtension.module.css';

/**
 * What the prototype adds to the layers strip beyond the drawing's properties: a Reference badge, a colour tag dot,
 * Fill beside Opacity on the Blending page, and the Locks, Color tag and Blend If pages. Edits go to `mock`, which
 * keeps them as it does every other layer property.
 */
export function prototypeExtension(mock: Pick<MockLayersService, 'layers' | 'update'>): LayersStripExtension {
  return {
    badges: (node) => (
      <Show when={node().reference}>
        <span class={styles.refBadge}>Ref</span>
      </Show>
    ),
    marker: (node, place) => (
      <Show when={layerColorHex(node().colorTag)}>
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
        value={layer().fill ?? 100}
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
                    aria-pressed={layer().locks?.[toggle.kind] ? 'true' : 'false'}
                    onClick={() =>
                      mock.update(layer().id, { locks: lockPatch(toggle.kind, !layer().locks?.[toggle.kind]) })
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
              aria-pressed={layer().reference ? 'true' : 'false'}
              onClick={() => mock.update(layer().id, { reference: !layer().reference })}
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
          <Show when={layerColorHex(layer().colorTag)} fallback="None">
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
                  aria-pressed={(layer().colorTag ?? 'none') === tag.id ? 'true' : 'false'}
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
        headerAction: { label: 'Reset', run: (layer) => mock.update(layer.id, { blendIf: defaultBlendIf() }) },
        body: (layer) => (
          <>
            <p class={styles.popHint}>Tap a handle to split feathering halves; drag any handle across 0–255.</p>
            <BlendIfScale
              title="This Layer"
              range={(layer().blendIf ?? defaultBlendIf()).thisLayer}
              onChange={blendIfEditor(mock, layer, 'thisLayer')}
            />
            <BlendIfScale
              title="Underlying"
              range={(layer().blendIf ?? defaultBlendIf()).underlying}
              onChange={blendIfEditor(mock, layer, 'underlying')}
            />
          </>
        )
      }
    ]
  };
}

/** The Locks row's trailing text: the locks and the Reference flag that are on, or `Off`. */
function locksSummary(layer: LayerNode) {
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

function blendIfModified(layer: LayerNode) {
  const range = layer.blendIf;
  return !!range && (!isDefaultBlendIfRange(range.thisLayer) || !isDefaultBlendIfRange(range.underlying));
}

/** A `locks` patch setting the one lock `kind`. */
function lockPatch(kind: LayerLockKind, locked: boolean) {
  const patch: Partial<NonNullable<LayerNode['locks']>> = {};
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
    const current = findNode(mock.layers(), id);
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
    const current = findNode(mock.layers(), id);
    if (!current) {
      return;
    }

    const ranges = current.blendIf ?? defaultBlendIf();
    mock.update(id, { blendIf: { ...ranges, [half]: range } });
  };
}
