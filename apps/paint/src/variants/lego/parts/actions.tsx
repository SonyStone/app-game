import { For, merge, omit, Show } from 'solid-js';
import { BrushLibrary } from '../../../features/brush-library/BrushLibrary';
import { SketchIcon, type SketchIconName } from '../../../shared/ui/SketchIcon';
import type { Span } from '../board';
import { FileMenu } from '../FileMenu';
import { useGrid } from '../grid';
import { FolderButtonPart } from '../layersPrototype/LayerOpenerPart';
import type { LegoServices } from '../LegoServices';
import styles from '../LegoStudio.module.css';
import { anyRoom, lookFits, type LookSpec } from '../looks';
import { fitText, type TextStyle } from '../textFit';
import { definePart, type PartBinding, type PartGroup } from './definition';

/**
 * Symmetry's looks: the toggle, and with room for a list of the modes under it, wide enough for "Horizontal" and two
 * rows high, the toggle and that list. Declared before the definitions, which read it as they are made.
 */
const symmetryLooks: readonly LookSpec[] = [
  { id: 'button', label: 'Button', min: anyRoom },
  { id: 'modes', label: 'Modes', min: { width: 88, height: 56 } }
];

/** Single-command definitions. Each binding reads only the capability needed by its button. */
export const actionParts = [
  action(
    'brush-editor',
    'brush',
    'Brush settings',
    'sliders',
    (s, f) => ({ onPress: f.command(s.brushEditor.open) }),
    undefined,
    { columns: 3, rows: 1 }
  ),
  action(
    'file',
    'file',
    'File',
    'paper',
    () => ({}),
    {
      needs: (s, f) => ({
        get ready() {
          return s.files.ready();
        },
        import: f.command(s.files.import),
        download: f.command(s.files.download),
        png: f.command(s.files.png),
        psd: f.command(s.files.psd),
        place: f.command(s.files.place),
        editLayout: f.command(s.options.editLayout),
        options: f.command(s.options.open),
        onDone: f.onDone
      }),
      View: FileMenu
    },
    { columns: 2, rows: 1 }
  ),
  action(
    'brushes',
    'brush',
    'Brushes',
    'brush',
    () => ({}),
    {
      needs: (s, f) => ({
        /** The brushes as they draw now, so a sample follows the brush's unsaved edits. */
        get presets() {
          return s.presets.listed().map(s.presets.drawn);
        },
        resources: s.presets.resources,
        modified: s.presets.modified,
        eraser: {
          get shown() {
            return s.tools.current() === 'eraser';
          },
          get on() {
            return s.tools.erasesWithBrush();
          },
          get disabled() {
            return !s.tools.canClear();
          },
          toggle: f.command(() => s.tools.setEraserMode(s.tools.eraserMode() === 'clear' ? 'preset' : 'clear'))
        },
        own: {
          get deleting() {
            return s.presets.own.deleting();
          },
          rename: f.command(s.presets.own.rename),
          remove: f.command(s.presets.own.remove),
          undo: f.command(s.presets.own.undo)
        },
        get recent() {
          return s.presets.recent();
        },
        /** No brush is marked while the eraser erases with the brush: the eraser then has no preset of its own. */
        get preset() {
          return s.tools.current() === 'eraser' && s.tools.erasesWithBrush() ? '' : s.tools.preset();
        },
        get disabled() {
          return !s.layers.ready();
        },
        onImport: s.presets.openAbr && f.command(s.presets.openAbr),
        onImportFile: f.command(s.presets.importFile),
        onExportFile: f.command(s.presets.exportFile),
        onChoose: f.command(s.presets.use)
      }),
      View: (props) => {
        const library = omit(props, 'eraser');
        return (
          <section class={styles.brushesCard}>
            <BrushLibrary title="Brushes" sidebar {...library}>
              <Show when={props.eraser.shown}>
                <EraserMode on={props.eraser.on} disabled={props.eraser.disabled} onToggle={props.eraser.toggle} />
              </Show>
            </BrushLibrary>
          </section>
        );
      }
    },
    { columns: 3, rows: 1 }
  ),
  definePart({
    kind: 'action:symmetry',
    family: 'action',
    group: 'aids',
    section: 'Tools',
    label: 'Symmetry',
    icon: 'symmetry',
    looks: { looks: symmetryLooks, auto: (room) => (lookFits(symmetryLooks[1]!, room) ? 'modes' : 'button') },
    needs: (s, f) => ({
      get span() {
        return f.span;
      },
      get mode() {
        return s.symmetry.mode();
      },
      get disabled() {
        return !s.symmetry.canUpdate();
      },
      get showModes() {
        return f.look === 'modes';
      },
      onToggle: f.command(s.symmetry.toggle),
      onMode: f.command(s.symmetry.setMode)
    }),
    View: SymmetryPart
  }),
  // Opens the Options sheet, the editor's own settings, such as the grid size.
  action('options', 'interface', 'Options', 'options', (s, f) => ({ onPress: f.command(s.options.open) })),
  definePart({
    kind: 'action:folder',
    family: 'action',
    group: 'interface',
    section: 'Tools',
    label: 'Drawer button',
    icon: 'folder',
    defaultSpan: { columns: 1, rows: 1 },
    owned: { parts: [] },
    needs: (_s, f) => ({
      get span() {
        return f.span;
      },
      get open() {
        return f.open;
      },
      onOpen: f.onOpen
    }),
    View: FolderButtonPart
  }),
  action('fullscreen', 'view', 'Full screen', 'fullscreen', (s, f) => ({
    get icon(): SketchIconName {
      return s.view.fullscreen.active() ? 'fullscreenExit' : 'fullscreen';
    },
    get active() {
      return s.view.fullscreen.active();
    },
    get disabled() {
      return !s.view.fullscreen.available();
    },
    // The browser takes full screen only from the press itself, so the request starts inside the click.
    onPress: f.command(() => s.view.fullscreen.toggle())
  })),
  readout('zoom', 'Zoom', 'zoom', (s, f) => ({
    get text() {
      return `${Math.round(s.view.zoom() * 100)}%`;
    },
    get disabled() {
      return Math.abs(s.view.zoom() - 1) < 0.005;
    },
    onPress: f.command(s.view.resetZoom)
  })),
  readout('rotation', 'Rotation', 'rotate', (s, f) => ({
    get text() {
      return `${Math.round((s.view.angle() * 180) / Math.PI)}°`;
    },
    get disabled() {
      return Math.abs(s.view.angle()) <= 0.005;
    },
    onPress: f.command(s.view.resetRotation)
  })),
  action('quickshape', 'aids', 'QuickShape', 'quickshape', (s, f) => ({
    get active() {
      return s.quickShape.enabled();
    },
    onPress: f.command(s.quickShape.toggle)
  })),
  // Opens the brush studio on its Pen page, the one place where pen pressure is measured and edited.
  action('pressure', 'pen', 'Pressure calibration', 'pressure', (s, f) => ({ onPress: f.command(s.pen.open) })),
  tool('eraser', 'Eraser', 'erase', { columns: 3, rows: 1 }),
  tool('lasso', 'Lasso', 'lasso'),
  tool('fill', 'Fill', 'fill'),
  action('transform', 'tools', 'Transform', 'move', (s, f) => ({
    get active() {
      return s.transform.active();
    },
    onPress: f.command(s.transform.toggle)
  })),
  action('undo', 'history', 'Undo', 'undo', (s, f) => ({
    get disabled() {
      return !s.history.canUndo();
    },
    onPress: f.command(s.history.undo)
  })),
  action('redo', 'history', 'Redo', 'redo', (s, f) => ({
    get disabled() {
      return !s.history.canRedo();
    },
    onPress: f.command(s.history.redo)
  })),
  // A history action, so it fuses with Undo and Redo rather than with the drawing tools.
  tool('local-undo', 'Local undo', 'localUndo', { columns: 3, rows: 1 }, 'history'),
  action('mixing', 'colors', 'Mixing', 'mixing', (s, f) => ({
    get active() {
      return s.windows.isOpen('palette');
    },
    onPress: f.command(() => s.windows.toggle('palette'))
  }))
];

/**
 * The eraser's mode in the Brushes popup while the eraser is the tool: a switch "Erase with the current brush", on
 * while the eraser erases with the brush's preset, off while it erases with its own. Choosing a brush in the popup for
 * the eraser turns it off; this turns it back on. Disabled while the brush cannot erase, as a Mixer Brush.
 */
function EraserMode(props: { on: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      class={styles.eraserMode}
      role="switch"
      aria-checked={props.on ? 'true' : 'false'}
      disabled={props.disabled}
      onClick={() => props.onToggle()}
    >
      <span>Erase with the current brush</span>
      <span class={styles.eraserSwitch} aria-hidden="true" />
    </button>
  );
}

/**
 * Controlled action look. Its callback owns command policy; the view only sizes and labels the button. Beside the
 * icon it names the action (or its status) when the name fits the room the button leaves it, the short name (or
 * `statusShort`) when only that fits, and nothing otherwise.
 */
export function ActionPart(props: {
  label: string;
  /** A shorter name, shown when the label does not fit. */
  short?: string;
  icon: SketchIconName;
  span: Span;
  active?: boolean;
  disabled?: boolean;
  onPress: (anchor: Element) => void;
  status?: string;
  /** A shorter status, shown when `status` does not fit. */
  statusShort?: string;
}) {
  const grid = useGrid();
  const name = () =>
    fitText(
      grid.length(props.span.columns) - actionChrome,
      actionNameStyle,
      props.status ?? props.label,
      props.status ? props.statusShort : props.short
    );
  return (
    <button
      type="button"
      class={styles.action}
      data-active={props.active ? '' : undefined}
      disabled={props.disabled}
      aria-pressed={props.active === undefined ? undefined : props.active ? 'true' : 'false'}
      title={props.status ? `${props.label}: ${props.status}` : props.label}
      aria-label={props.label}
      onClick={(event) => props.onPress(event.currentTarget)}
    >
      <SketchIcon
        name={props.icon}
        size={Math.min(40, 20 + (Math.min(props.span.columns, props.span.rows) - 1) * 10)}
      />
      <Show when={name()}>{(shown) => <span class={styles.name}>{shown()}</span>}</Show>
    </button>
  );
}

/** How `.action` sets a name: its type, and the pixels its padding, the 20 px icon and the gap take beside it. */
const actionNameStyle: TextStyle = { size: 11, weight: 600, letterSpacing: -0.25 };
const actionChrome = 2 * 4 + 20 + 6;

/**
 * Shorter names of the actions whose names are long, shown where only these fit. No short name is another part's
 * name or short name, so two parts never show the same caption: Brush settings is "Settings", the editor's own
 * settings are "Options".
 */
export const shortNames: Readonly<Record<string, string>> = {
  'brush-editor': 'Settings',
  pressure: 'Pressure'
};

function action<N extends object, P extends object = N>(
  id: string,
  group: PartGroup,
  label: string,
  icon: SketchIconName,
  needs: (services: LegoServices, frame: PartBinding) => N,
  popup?: {
    needs: (services: LegoServices, frame: PartBinding) => P;
    View: (props: P) => ReturnType<typeof ActionPart>;
  },
  defaultSpan?: Span
) {
  return definePart({
    kind: `action:${id}`,
    family: 'action',
    group,
    section: 'Tools',
    label,
    icon,
    defaultSpan,
    popup,
    needs: (services, frame) =>
      merge(
        {
          label,
          short: shortNames[id],
          icon,
          get span() {
            return frame.span;
          },
          onPress: (anchor: Element) => frame.onPopup(anchor, { kind: 'part', partKind: frame.kind })
        },
        needs(services, frame)
      ),
    View: ActionPart
  });
}

/**
 * A number of the canvas view that a press returns to its rest: the zoom level to 100%, the rotation to 0°. The part
 * shows the number, alone in one cell and beside its icon with more room, and is inert while the view is at rest.
 */
function readout(
  id: string,
  label: string,
  icon: SketchIconName,
  needs: (services: LegoServices, frame: PartBinding) => { text: string; disabled: boolean; onPress: () => void }
) {
  return definePart({
    kind: `action:${id}`,
    family: 'action',
    group: 'view',
    section: 'Tools',
    label,
    icon,
    defaultSpan: { columns: 2, rows: 1 },
    needs: (services, frame) =>
      merge(
        {
          label,
          icon,
          get span() {
            return frame.span;
          }
        },
        needs(services, frame)
      ),
    View: ReadoutPart
  });
}

function ReadoutPart(props: {
  label: string;
  icon: SketchIconName;
  span: Span;
  text: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const grid = useGrid();
  const width = () => grid.length(props.span.columns);
  /** The number beside the icon where both fit, else the number alone, else the icon. */
  const withIcon = () => fitText(width() - actionChrome, actionNameStyle, props.text) !== undefined;
  const alone = () => fitText(width() - 2 * 4, actionNameStyle, props.text);

  return (
    <button
      type="button"
      class={styles.action}
      disabled={props.disabled}
      title={`Reset ${props.label.toLowerCase()}`}
      aria-label={`${props.label} ${props.text}`}
      onClick={() => props.onPress()}
    >
      <Show when={withIcon() || !alone()}>
        <SketchIcon name={props.icon} size={20} />
      </Show>
      <Show when={alone()}>{(shown) => <span class={styles.name}>{shown()}</span>}</Show>
    </button>
  );
}

/** A part that selects the tool `id` while active; `group` sets which neighbours it fuses with (default `tools`). */
function tool(
  id: Parameters<LegoServices['tools']['toggle']>[0],
  label: string,
  icon: SketchIconName,
  defaultSpan?: Span,
  group: PartGroup = 'tools'
) {
  return action(
    id,
    group,
    label,
    icon,
    (services, frame) => ({
      get active() {
        return services.tools.current() === id;
      },
      onPress: frame.command((anchor: Element) => {
        if (!services.tools.toggle(id)) {
          frame.onPopup(anchor, { kind: 'note', text: fillNote });
        }
      })
    }),
    undefined,
    defaultSpan
  );
}

const fillNote = 'Fill paints inside a selection: circle an area with the lasso, then tap Fill and tap inside it.';

/** Compact toggle with a mode label; the larger look also chooses the symmetry axes. */
function SymmetryPart(props: {
  span: Span;
  mode: ReturnType<LegoServices['symmetry']['mode']>;
  showModes: boolean;
  /** Prevents native input changes while the session rejects document commands. */
  disabled: boolean;
  onToggle: () => void;
  onMode: LegoServices['symmetry']['setMode'];
}) {
  return (
    <div class={styles.symmetryPart} data-modes={props.showModes ? '' : undefined}>
      <ActionPart
        label="Symmetry"
        icon="symmetry"
        span={props.span}
        active={props.mode !== 'off'}
        disabled={props.disabled}
        status={
          props.mode === 'off' || props.showModes
            ? undefined
            : symmetryModes.find((mode) => mode.id === props.mode)?.label
        }
        onPress={props.onToggle}
      />
      <Show when={props.showModes}>
        <select
          aria-label="Paint symmetry mode"
          disabled={props.disabled}
          value={props.mode}
          onChange={(event) => {
            const mode = symmetryModes.find((mode) => mode.id === event.currentTarget.value);

            if (mode) {
              props.onMode(mode.id);
            }
          }}
        >
          <For each={symmetryModes} keyed={(mode) => mode.id}>
            {(mode) => <option value={mode().id}>{mode().label}</option>}
          </For>
        </select>
      </Show>
    </div>
  );
}

const symmetryModes = [
  { id: 'off', label: 'Off' },
  { id: 'vertical', label: 'Vertical' },
  { id: 'horizontal', label: 'Horizontal' },
  { id: 'dual', label: 'Dual axis' },
  { id: 'diagonal', label: 'Diagonal' },
  { id: 'radial', label: 'Radial' },
  { id: 'mandala', label: 'Mandala' }
] as const;
