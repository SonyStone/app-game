import { blendModes } from '@app-game/paint-core/blendModes';
import { createMemo, merge, onSettled, Show } from 'solid-js';
import { hexToRgb } from '../../../features/color';
import {
  blendModeLabel,
  BlendModePicker,
  createBlendPictures,
  layerCommand,
  type LayerCommand,
  LayerList,
  LayerName
} from '../../../features/layers';
import { dispatchPropertyWrite } from '../../../features/operators';
import { path } from '../../../features/properties';
import { PanelHeader } from '../../../shared/ui/PanelHeader';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import styles from '../LayerParts.module.css';
import { cellGap } from '../grid';
import { createDocumentExtension } from '../layers/documentExtension';
import { createDocumentLayers } from '../layers/documentLayers';
import { LayerOpenerPart } from '../layers/LayerOpenerPart';
import { LayersStripPart } from '../layers/LayersStripPart';
import type { LegoServices } from '../LegoServices';
import { anyRoom, lookFits, type LookSpec } from '../looks';
import { fits, fitsLines, type TextStyle } from '../textFit';
import { definePart, type PartBinding } from './definition';

/**
 * The layer list's looks: a picture of a stack of layers that opens the list in a popup, rows wrapped under their
 * name, and wide rows from where a row has room for its eye, its thumbnail, a name and its grip side by side. The
 * picture is the look of a part too narrow for a row's thumbnail and eye together. Declared before the definitions,
 * which read it as they are made.
 */
const listLooks: readonly LookSpec[] = [
  { id: 'icon', label: 'Picture', min: anyRoom },
  { id: 'narrow', label: 'Narrow', min: anyRoom },
  { id: 'wide', label: 'Wide', min: { width: 136, height: 0 } }
];

/** The layers strip's adaptive looks: compact thumbnail tiles (< 160 px) and indented wide tree (>= 160 px). */
const stripLooks: readonly LookSpec[] = [
  { id: 'strip', label: 'Strip', min: anyRoom },
  { id: 'wide', label: 'Wide', min: { width: 160, height: 0 } }
];
/** The width in CSS pixels from which the list shows its rows by itself: a row's eye beside a whole thumbnail. */
const listRowsWidth = 52;

/** Ordinary LEGO views of shared layer state. Only the mounted list acquires thumbnails, outside preview. */
export const layerParts = [
  definePart({
    kind: 'layers:strip',
    family: 'action',
    group: 'layer-list',
    section: 'Layers',
    label: 'Layers strip',
    icon: 'layers',
    defaultSpan: { columns: 2, rows: 8 },
    stretch: 'rows',
    looks: { looks: stripLooks, auto: (room) => (lookFits(stripLooks[1]!, room) ? 'wide' : 'strip') },
    needs: (s, f) => {
      const model = documentLayersModel(s, f);
      return {
        model,
        extension: createDocumentExtension(s.document, model),
        get wide() {
          return f.look === 'wide';
        },
        get interactive() {
          return f.mode === 'live';
        },
        get acquireThumbnails() {
          return f.mode !== 'preview';
        }
      };
    },
    View: LayersStripPart
  }),
  definePart({
    kind: 'layers:opener',
    family: 'action',
    group: 'layer-list',
    section: 'Layers',
    label: 'Layers button',
    icon: 'layers',
    defaultSpan: { columns: 2, rows: 2 },
    owned: {
      parts: [{ id: 'strip', kind: 'layers:strip', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 8 } }]
    },
    needs: (s, f) => ({
      model: documentLayersModel(s, f),
      get open() {
        return f.open;
      },
      onOpen: f.onOpen,
      get acquireThumbnails() {
        return f.mode !== 'preview';
      }
    }),
    View: LayerOpenerPart
  }),
  definePart({
    kind: 'layers:list',
    family: 'action',
    group: 'layer-list',
    section: 'Layers',
    label: 'Layer list',
    icon: 'layers',
    defaultSpan: { columns: 4, rows: 5 },
    stretch: 'rows',
    looks: {
      looks: listLooks,
      auto: (room) => (lookFits(listLooks[2]!, room) ? 'wide' : room.width >= listRowsWidth ? 'narrow' : 'icon')
    },
    needs: (s, f) =>
      merge(listNeeds(s, f), {
        get look() {
          return f.look;
        },
        onOpen: (anchor: Element) => f.onPopup(anchor, { kind: 'part', partKind: f.kind })
      }),
    View: (props) => (
      <Show when={props.look === 'icon'} fallback={<LayerListView {...props} narrow={props.look === 'narrow'} />}>
        <button
          type="button"
          class={styles.action}
          aria-label="Layer list"
          onClick={(event) => props.onOpen(event.currentTarget)}
        >
          <SketchIcon name="layers" size={20} />
        </button>
      </Show>
    ),
    popup: {
      needs: (s, f) => merge(listNeeds(s, f), { onDone: f.onDone }),
      View: (props) => (
        <>
          <PanelHeader title="Layers" onClose={props.onDone} />
          <div class={styles.popupList}>
            <LayerListView {...props} narrow={false} />
          </div>
        </>
      )
    }
  }),
  definePart({
    kind: 'layers:name',
    family: 'action',
    group: 'layer-props',
    section: 'Layers',
    label: 'Layer name',
    icon: 'rename',
    defaultSpan: { columns: 4, rows: 1 },
    needs: (s, f) =>
      merge(layerNeeds(s, f), {
        get pictured() {
          const node = s.document.state().nodes.find((candidate) => candidate.id === s.document.state().activeId);
          return !fits(node?.name ?? '', nameStyle, f.width - nameChrome);
        },
        // LayerName names the layer it shows at the change; the rename goes through that layer's name property.
        onAction: f.command(
          (action: Parameters<typeof LayerName>[0]['onAction'] extends (a: infer A) => void ? A : never) => {
            if (
              action.type === 'update' &&
              typeof action.patch.name === 'string' &&
              Object.keys(action.patch).length === 1
            ) {
              dispatchPropertyWrite(
                s.operators,
                s.properties.bind(path.layer(action.id).name),
                action.patch.name,
                'part'
              );
            } else {
              s.operators.dispatch('layer.action', action, { source: 'part' });
            }
          }
        )
      }),
    View: (props) => (
      <div class={styles.nameField} data-pictured={props.pictured ? '' : undefined}>
        <LayerName
          layer={props.state.nodes.find((node) => node.id === props.state.activeId)!}
          class={styles.name}
          onAction={props.onAction}
        />
        <Show when={props.pictured}>
          <span class={styles.nameGlyph} aria-hidden="true">
            <SketchIcon name="rename" size={20} />
          </span>
        </Show>
      </div>
    )
  }),
  definePart({
    kind: 'layers:blend',
    family: 'action',
    group: 'layer-props',
    section: 'Layers',
    label: 'Blend mode',
    icon: 'gradient',
    defaultSpan: { columns: 3, rows: 1 },
    needs: (s, f) => {
      const active = createMemo(() => s.document.state().nodes.find((node) => node.id === s.document.state().activeId));
      const mode = createMemo(() => active()?.blend ?? 'normal');
      const folder = createMemo(() => active()?.kind === 'group');
      const linear = createMemo(() => s.document.state().linearBlending);
      return {
        get mode() {
          return mode();
        },
        get folder() {
          return folder();
        },
        get linear() {
          return linear();
        },
        get compact() {
          return !fits(blendModeLabel(mode()), blendStyle, f.width - 1.5 * f.height - blendChrome);
        },
        pictures: () =>
          s.document.blendPictures && createBlendPictures({
            draw: s.document.blendPictures,
            layer: createMemo(() => s.document.state().activeId),
            modes: createMemo(() => [...(folder() ? (['pass-through'] as const) : []), ...blendModes]),
            drawing: s.document.state
          }),
        // A pick is one event, so the layer it lands on is the one shown as it is made.
        onChange: f.command((blend: Parameters<typeof BlendModePicker>[0]['mode']) => {
          const layer = active();
          if (layer) {
            dispatchPropertyWrite(s.operators, s.properties.bind(path.layer(layer.id).blend), blend, 'part');
          }
        })
      };
    },
    View: (props) => (
      <div class={styles.blendPart} data-compact={props.compact ? '' : undefined}>
        <BlendModePicker
          {...props}
          classes={styles}
          header={(close) => <PanelHeader title="Blend mode" onClose={close} />}
        />
      </div>
    )
  }),
  ...(['add', 'duplicate', 'delete', 'merge-down', 'up', 'down', 'lock', 'clip'] as const).map(commandPart),
  definePart({
    kind: 'layers:smooth-color',
    family: 'action',
    group: 'layer-blending',
    section: 'Layers',
    label: 'Smooth color',
    icon: 'gradient',
    defaultSpan: { columns: 3, rows: 1 },
    needs: (s, f) => ({
      get active() {
        return s.document.state().linearBlending;
      },
      get wide() {
        return labelFits('Smooth color', f);
      },
      onPress: f.command(() => s.operators.dispatch('layer.toggleLinearBlending', undefined, { source: 'part' }))
    }),
    View: (props) => (
      <button
        class={styles.action}
        aria-label="Smooth color"
        aria-pressed={props.active ? 'true' : 'false'}
        title={props.active ? 'Smooth color: on' : 'Smooth color: off, colors mix as Classic'}
        onClick={props.onPress}
      >
        <span class={styles.mixRamp} data-linear={props.active ? '' : undefined} />
        <Show when={props.wide}>
          <span>Smooth color</span>
        </Show>
      </button>
    )
  })
];

/** How the layer name's field sets the name, and the pixels its padding takes beside it. */
const nameStyle: TextStyle = { size: 13 };
const nameChrome = 2 * 8;

/** The list's own state: whether it may acquire thumbnails (never in previews) and the thumbnails' source. */
function listNeeds(services: LegoServices, frame: PartBinding) {
  return merge(layerNeeds(services, frame), {
    get acquire() {
      return frame.mode !== 'preview';
    },
    want: services.document.wantThumbnails,
    thumbnail: services.document.thumbnail
  });
}

/** The layer rows, `narrow` wrapped under their names, acquiring thumbnails while `acquire` holds. */
function LayerListView(props: ReturnType<typeof listNeeds> & { narrow: boolean }) {
  return (
    <div class={styles.list} data-narrow={props.narrow ? '' : undefined}>
      <Show when={props.acquire}>
        <WantThumbnails want={props.want} />
      </Show>
      <LayerList
        state={props.state}
        ready={props.ready}
        onAction={props.onAction}
        classes={styles}
        narrow={props.narrow}
        thumbnail={props.acquire ? props.thumbnail : undefined}
      />
    </div>
  );
}

/**
 * Whether a layer button's `label` fits beside its icon (see `.action` in `LayerParts.module.css`): on as many lines
 * as the part's height holds, breaking between words.
 */
function labelFits(label: string, frame: Pick<PartBinding, 'width' | 'height' | 'span'>) {
  const lines = Math.floor((frame.height - 2 * layerButtonPadding) / (layerLabelStyle.size * layerLabelLine));
  const cell = (frame.width + cellGap) / frame.span.columns - cellGap;
  return fitsLines(label, layerLabelStyle, frame.width - (cell - 20) / 2 - layerButtonChrome, lines);
}

const layerLabelStyle: TextStyle = { size: 11 };
const layerLabelLine = 1.1;
const layerButtonPadding = 4;
/** The pixels a layer button's 20 px icon, the gap and the padding after its label take; the icon's own inset comes on top. */
const layerButtonChrome = 20 + 6 + 2;

/** How the blend mode button sets its name, and the pixels around it after the picture, half as wide again as the tile is high. */
const blendStyle: TextStyle = { size: 13 };
const blendChrome = 2 * 8;

/** Add, duplicate and delete manage the layers; the others order and combine the active layer. */
function layerCommandGroup(command: LayerCommand) {
  return command === 'add' || command === 'duplicate' || command === 'delete' ? 'layer-manage' : 'layer-order';
}

function commandPart(command: LayerCommand) {
  const operatorIds: Readonly<Record<LayerCommand, string>> = {
    add: 'layer.add',
    duplicate: 'layer.duplicate',
    delete: 'layer.delete',
    'merge-down': 'layer.mergeDown',
    up: 'layer.moveUp',
    down: 'layer.moveDown',
    lock: 'layer.toggleAlphaLock',
    clip: 'layer.toggleClip'
  };
  const operatorId = operatorIds[command];
  const labels = {
    add: 'Add layer',
    duplicate: 'Duplicate layer',
    delete: 'Delete layer',
    'merge-down': 'Merge down',
    up: 'Move layer up',
    down: 'Move layer down',
    lock: 'Lock transparent pixels',
    clip: 'Clip to layer below'
  };
  return definePart({
    kind: `layer:${command}`,
    family: 'action',
    group: layerCommandGroup(command),
    section: 'Layers',
    label: labels[command],
    // The pen draws on the layer it added; the other commands are often given one after another.
    endsMenu: command === 'add',
    needs: (s, f) => ({
      get control() {
        return layerCommand(command, s.document.state(), s.document.ready());
      },
      get disabled() {
        return !s.operators.canRun(operatorId);
      },
      get wide() {
        return labelFits(layerCommand(command, s.document.state(), s.document.ready()).label, f);
      },
      onPress: f.command(() => s.operators.dispatch(operatorId, undefined, { source: 'part' }))
    }),
    View: (props) => (
      <button
        class={styles.action}
        disabled={props.disabled}
        aria-label={props.control.label}
        aria-pressed={'pressed' in props.control ? (props.control.pressed ? 'true' : 'false') : undefined}
        onClick={props.onPress}
      >
        <SketchIcon name={props.control.icon} size={20} />
        <Show when={props.wide}>
          <span>{props.control.label}</span>
        </Show>
      </button>
    )
  });
}

function layerNeeds(services: LegoServices, frame: PartBinding) {
  return {
    get state() {
      return services.document.state();
    },
    get ready() {
      return services.document.ready();
    },
    onAction: frame.command(
      (action: Parameters<typeof LayerList>[0]['onAction'] extends (a: infer A) => void ? A : never) =>
        services.operators.dispatch('layer.action', action, { source: 'part' })
    )
  };
}

/** Demand lives under the mounted list owner, releasing on preview transition or disposal. */
function WantThumbnails(props: { want: LegoServices['document']['wantThumbnails'] }) {
  onSettled(() => props.want(26));
  return undefined;
}

/**
 * The drawing's layers for a strip or Layers button: edits go through the part's guarded command, so previews and
 * Edit mode never send them, and thumbnails are read only outside previews.
 */
export function documentLayersModel(services: LegoServices, frame: PartBinding) {
  const color = services.properties.bind(path.color.value);
  return createDocumentLayers({
    layers: services.document,
    layerProperties: services.properties,
    send: frame.command((action) => services.operators.dispatch('layer.action', action, { source: 'part' })),
    view: frame.command((command) =>
      command.type === 'mask-overlay'
        ? services.operators.dispatch('layer.setMaskOverlay', { enabled: command.enabled }, { source: 'part' })
        : services.operators.dispatch('layer.setMaskPaint', { paint: command.paint }, { source: 'part' })
    ),
    previewAdjustment: frame.command((id, settings) =>
      services.operators.dispatch('layer.previewAdjustment', { id, settings }, { source: 'part' })
    ),
    previewEffects: frame.command((id, effects) =>
      services.operators.dispatch('layer.previewEffects', { id, effects }, { source: 'part' })
    ),
    brushColor: () => {
      const { r, g, b } = hexToRgb(color.read());
      return [r, g, b];
    },
    thumbnails: () => frame.mode !== 'preview'
  });
}
