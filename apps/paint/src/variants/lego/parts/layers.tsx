import { createMemo, createSignal, merge, onSettled, Show } from 'solid-js';
import {
  blendModeLabel,
  BlendModePicker,
  layerCommand,
  type LayerCommand,
  LayerList,
  type DocumentState
} from '../../../features/layers';
import { dispatchPropertyWrite } from '../../../features/operators';
import { SketchIcon } from '../../../shared/ui/SketchIcon';
import styles from '../LayerParts.module.css';
import { createDocumentLayers } from '../layers/documentLayers';
import { LayerOpenerPart } from '../layers/LayerOpenerPart';
import { LayersStripPart } from '../layers/LayersStripPart';
import type { LegoServices } from '../LegoServices';
import { anyRoom, lookFits, type LookSpec } from '../looks';
import { fits, fitsLines, type TextStyle } from '../textFit';
import { definePart, type PartBinding } from './definition';
import { createEditSession } from './editSession';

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
    needs: (s, f) => ({
      model: documentLayersModel(s, f),
      get wide() {
        return f.look === 'wide';
      },
      get interactive() {
        return f.mode === 'live';
      },
      get acquireThumbnails() {
        return f.mode !== 'preview';
      }
    }),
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
      needs: listNeeds,
      View: (props) => (
        <div class={styles.popupList}>
          <LayerListView {...props} narrow={false} />
        </div>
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
    needs: (s, f) => ({
      get state() {
        return s.layers.state();
      },
      get pictured() {
        const node = s.layers.state().nodes.find((candidate) => candidate.id === s.layers.state().activeId);
        return !fits(node?.name ?? '', nameStyle, f.width - nameChrome);
      },
      onRename: f.command((id: string, name: string) =>
        dispatchPropertyWrite(s.operators, s.properties.layer(id).name, name, 'part')
      )
    }),
    View: (props) => (
      <div class={styles.nameField} data-pictured={props.pictured ? '' : undefined}>
        <ActiveLayerName state={props.state} class={styles.name} onRename={props.onRename} />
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
      // A folder shows its layers as they are: it shows Normal here and takes no blend mode.
      const active = createMemo(() => s.layers.state().layers.find((layer) => layer.id === s.layers.state().activeId));
      const mode = createMemo(() => active()?.blend ?? 'normal');
      const linear = createMemo(() => s.layers.state().linearBlending);
      return {
        get mode() {
          return mode();
        },
        get linear() {
          return linear();
        },
        get compact() {
          return !fits(blendModeLabel(mode()), blendStyle, f.width - blendChrome);
        },
        // The list has no draft, so its session is clean until the pick, which is one event: it lands on the layer the
        // list shows as it is made, however the selection moved while the list was open (see `createEditSession`).
        onChange: f.command((blend: Parameters<typeof BlendModePicker>[0]['mode']) => {
          const layer = active();
          if (layer) {
            dispatchPropertyWrite(s.operators, s.properties.layer(layer.id).blend, blend, 'part');
          }
        })
      };
    },
    View: (props) => (
      <div class={styles.blendPart} data-compact={props.compact ? '' : undefined}>
        <BlendModePicker {...props} classes={styles} />
        <Show when={props.compact}>
          <BlendRings />
        </Show>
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
        return s.layers.state().linearBlending;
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

/**
 * The rings of the blend preview's two circles (see `blendPreview`), drawn over a compact blend mode's preview so that
 * it reads as the blend of two layers rather than a blob of color.
 */
function BlendRings() {
  return (
    <svg class={styles.blendRings} viewBox="0 0 256 256" aria-hidden="true">
      <circle cx="96" cy="128" r="80" />
      <circle cx="160" cy="128" r="80" />
    </svg>
  );
}

/**
 * The active node's name as a field: committed on Enter or blur, a blank name restoring the old one, and Escape
 * abandoning the edit and going no further. Typing starts an edit session (see `createEditSession`) on the node
 * shown: the field then keeps that node and the draft if the selection moves, and the commit renames that node only,
 * or nothing if it is gone.
 */
function ActiveLayerName(props: {
  state: DocumentState;
  class?: string;
  onRename: (id: string, name: string) => void;
}) {
  const node = (id: string) => props.state.nodes.find((candidate) => candidate.id === id);
  const session = createEditSession<string>((id) => node(id) !== undefined);
  const [draft, setDraft] = createSignal<string>();
  const shownName = () => node(props.state.activeId)!.name;
  // A memo, so that the field is written over only when its text changes, not when the document does.
  const text = createMemo(() => (session.target !== undefined ? (draft() ?? shownName()) : shownName()));
  /** Ends the edit; the field then shows the node selected. */
  const end = (field: HTMLInputElement) => {
    session.end();
    setDraft(undefined);
    field.value = shownName();
  };
  const commit = (field: HTMLInputElement) => {
    if (session.lost) {
      end(field);
      return;
    }

    const id = session.target ?? props.state.activeId;
    const named = node(id)!.name;
    const next = field.value.trim();
    session.end();
    setDraft(undefined);
    if (!next) {
      // A blank name would leave the layer unlabelled in the list.
      field.value = shownName();
      return;
    }

    if (next !== named) {
      props.onRename(id, next);
    }
  };

  return (
    <input
      class={props.class}
      aria-label="Layer name"
      maxlength={64}
      value={text()}
      onInput={(event) => {
        if (session.target === undefined) {
          session.start(() => props.state.activeId);
        }

        setDraft(event.currentTarget.value);
      }}
      onChange={(event) => commit(event.currentTarget)}
      onBlur={(event) => {
        if (session.active) {
          commit(event.currentTarget);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          // Abandons the edit and nothing else: an open menu or popup stays for the next Escape.
          event.preventDefault();
          event.stopPropagation();
          end(event.currentTarget);
          event.currentTarget.blur();
        }
      }}
    />
  );
}

/** How the layer name's field sets the name, and the pixels its padding takes beside it. */
const nameStyle: TextStyle = { size: 13 };
const nameChrome = 2 * 8;

/** The list's own state: whether it may acquire thumbnails (never in previews) and the thumbnails' source. */
function listNeeds(services: LegoServices, frame: PartBinding) {
  return merge(layerNeeds(services, frame), {
    get acquire() {
      return frame.mode !== 'preview';
    },
    want: services.layers.wantThumbnails,
    thumbnail: services.layers.thumbnail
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
function labelFits(label: string, frame: Pick<PartBinding, 'width' | 'height'>) {
  const lines = Math.floor((frame.height - 2 * layerButtonPadding) / (layerLabelStyle.size * layerLabelLine));
  return fitsLines(label, layerLabelStyle, frame.width - layerButtonChrome, lines);
}

const layerLabelStyle: TextStyle = { size: 11 };
const layerLabelLine = 1.1;
const layerButtonPadding = 4;
/** The pixels a layer button's padding, its 20 px icon and the gap take beside its label. */
const layerButtonChrome = 2 * layerButtonPadding + 20 + 6;

/** How the blend mode button sets its name, and the pixels its padding, the 24 px preview and the gap take. */
const blendStyle: TextStyle = { size: 13 };
const blendChrome = 2 * 4 + 24 + 6;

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
    needs: (s, f) => ({
      get control() {
        return layerCommand(command, s.layers.state(), s.layers.ready());
      },
      get disabled() {
        return !s.operators.canRun(operatorId);
      },
      get wide() {
        return labelFits(layerCommand(command, s.layers.state(), s.layers.ready()).label, f);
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
      return services.layers.state();
    },
    get ready() {
      return services.layers.ready();
    },
    onAction: frame.command((action: Parameters<typeof LayerList>[0]['onAction'] extends (a: infer A) => void ? A : never) =>
      services.operators.dispatch('layer.action', action, { source: 'part' })
    )
  };
}

/** Demand lives under the mounted list owner, releasing on preview transition or disposal. */
function WantThumbnails(props: { want: LegoServices['layers']['wantThumbnails'] }) {
  onSettled(() => props.want(26));
  return undefined;
}

/**
 * The drawing's layers for a strip or Layers button: edits go through the part's guarded command, so previews and
 * Edit mode never send them, and thumbnails are read only outside previews.
 */
function documentLayersModel(services: LegoServices, frame: PartBinding) {
  return createDocumentLayers({
    layers: services.layers,
    layerProperties: services.properties,
    send: frame.command((action) => services.operators.dispatch('layer.action', action, { source: 'part' })),
    view: frame.command((command) =>
      command.type === 'mask-overlay'
        ? services.operators.dispatch('layer.setMaskOverlay', { enabled: command.enabled }, { source: 'part' })
        : services.operators.dispatch('layer.setMaskPaint', { paint: command.paint }, { source: 'part' })
    ),
    thumbnails: () => frame.mode !== 'preview'
  });
}
