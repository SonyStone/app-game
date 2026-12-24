import type { PaintSymmetry } from '@app-game/paint-core/symmetry';
import { For, merge, omit, Show } from 'solid-js';
import { BrushLibraryView } from '../../../features/brush-library';
import { dispatchPropertyWrite } from '../../../features/operators';
import { path, symmetryModeSchema } from '../../../features/properties';
import { SketchIcon, type SketchIconName } from '../../../shared/ui/SketchIcon';
import type { Span } from '../board';
import { FileMenu } from '../FileMenu';
import { useGrid } from '../grid';
import { FolderButtonPart } from '../layers/LayerOpenerPart';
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
    (s, f) => ({ onPress: f.command(() => s.operators.dispatch('studio.openBrushEditor', undefined, { source: 'part' })) }),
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
          return s.document.ready();
        },
        import: f.command((file: File) => s.operators.dispatch('file.import', { file }, { source: 'part' })),
        download: f.command(() => s.operators.dispatch('file.download', undefined, { source: 'part' })),
        png: f.command(() => s.operators.dispatch('file.exportPng', undefined, { source: 'part' })),
        psd: f.command(() => s.operators.dispatch('file.exportPsd', undefined, { source: 'part' })),
        get copy() {
          return s.operators.canRun('file.copyPicture')
            ? f.command(() => s.operators.dispatch('file.copyPicture', undefined, { source: 'part' }))
            : undefined;
        },
        place: f.command((file: File) => s.operators.dispatch('file.placeImage', { file }, { source: 'part' })),
        editLayout: f.command(() => s.operators.dispatch('studio.editLayout', undefined, { source: 'part' })),
        options: f.command(() => s.operators.dispatch('studio.openOptions', undefined, { source: 'part' })),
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
    (s, f) => ({
      get active() {
        return s.tools.current() === 'brush';
      },
      onPress: f.command((anchor: Element) => {
        const current = s.tools.current();
        if (current !== 'brush' && current !== 'eraser') {
          void s.operators.dispatch('tool.choose', { tool: 'brush' }, { source: 'part' });
          return;
        }

        f.onPopup(anchor, { kind: 'part', partKind: f.kind });
      })
    }),
    {
      needs: (s, f) => {
        return {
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
              return !s.operators.canRun('tool.setEraserMode', { mode: 'clear' });
            },
            toggle: f.command(() =>
              s.operators.dispatch(
                'tool.setEraserMode',
                { mode: s.tools.eraserMode() === 'clear' ? 'preset' : 'clear' },
                { source: 'part' }
              )
            )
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
          favorites: {
            get ids() {
              return s.presets.favorites.ids();
            },
            toggle: f.command(s.presets.favorites.toggle)
          },
          companion: s.workspace.keepPopup && {
            get on() {
              return s.workspace.popupKept?.() ?? false;
            },
            keep: f.command(s.workspace.keepPopup),
            done: f.onDone
          },
          /** No brush is marked while the eraser erases with the brush: the eraser then has no preset of its own. */
          get preset() {
            return s.tools.current() === 'eraser' && s.tools.erasesWithBrush() ? '' : s.tools.preset();
          },
          get disabled() {
            return !s.document.ready();
          },
          onEditBrush: f.command(() => {
            f.onDone();
            void s.operators.dispatch('studio.openBrushEditor', undefined, { source: 'part' });
          }),
          onImportFile: f.command((file: File) => s.operators.dispatch('brush.importFile', { file }, { source: 'part' })),
          onExportFile: f.command((id: string) => s.operators.dispatch('brush.exportFile', { id }, { source: 'part' })),
          onDeleteGroup: f.command((group: string) =>
            s.operators.dispatch('brush.deleteGroup', { group }, { source: 'part' })
          ),
          onChoose: f.command((id: string) => s.operators.dispatch('brush.usePreset', { id }, { source: 'part' })),
          pinToBoard: s.workspace.placePart
            ? {
                isPinned: (id: string) => s.workspace.onBoard?.(`preset:${id}`) ?? false,
                pin: f.command((id: string, anchor: Element) => {
                  const kind = `preset:${id}`;
                  if (s.workspace.onBoard?.(kind)) {
                    const name = s.presets.listed().find((preset) => preset.id === id)?.name ?? 'Brush';
                    const existing = document.querySelector<HTMLElement>(`[data-part-kind="${CSS.escape(kind)}"] button`);
                    existing?.focus({ preventScroll: true });
                    f.onPopup(anchor, { kind: 'note', text: `${name} is already on the board.` });
                    return;
                  }

                  s.workspace.placePart?.(kind);
                  if (!s.workspace.popupKept?.()) {
                    f.onDone();
                  }
                })
              }
            : undefined
        };
      },
      View: (props) => {
        const library = omit(props, 'eraser');
        return (
          <section class={styles.brushesCard} data-companion={props.companion?.on ? '' : undefined}>
            <BrushLibraryView title="Brushes" sidebar {...library}>
              <Show when={props.eraser.shown}>
                <EraserMode on={props.eraser.on} disabled={props.eraser.disabled} onToggle={props.eraser.toggle} />
              </Show>
            </BrushLibraryView>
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
    needs: (s, f) => {
      const symmetry = s.properties.bind(path.symmetry.mode);
      return {
        get span() {
          return f.span;
        },
        get mode() {
          return symmetry.read();
        },
        get disabled() {
          return !symmetry.available();
        },
        get showModes() {
          return f.look === 'modes';
        },
        onToggle: f.command(() => s.operators.dispatch('symmetry.toggle', undefined, { source: 'part' })),
        onMode: f.command((mode: PaintSymmetry['mode']) => dispatchPropertyWrite(s.operators, symmetry, mode, 'part'))
      };
    },
    View: SymmetryPart
  }),
  // Opens the Options sheet, the editor's own settings, such as the grid size.
  action('options', 'interface', 'Options', 'options', (s, f) => ({
    onPress: f.command(() => s.operators.dispatch('studio.openOptions', undefined, { source: 'part' }))
  })),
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
  action('fullscreen', 'view', 'Full screen', 'fullscreen', (s, f) => {
    const fullscreen = s.properties.bind(path.view.fullscreen);
    return {
      get icon(): SketchIconName {
        return fullscreen.read() ? 'fullscreenExit' : 'fullscreen';
      },
      get active() {
        return fullscreen.read();
      },
      get disabled() {
        return !s.operators.canRun('view.toggleFullscreen');
      },
      // The browser takes full screen only from the press itself, so the request starts inside the click.
      onPress: f.command(() => s.operators.dispatch('view.toggleFullscreen', undefined, { source: 'part' }))
    };
  }),
  readout('zoom', 'Zoom', 'zoom', (s, f) => {
    const zoom = s.properties.bind(path.view.zoom);
    return {
      get text() {
        return zoom.display.format(zoom.read());
      },
      get disabled() {
        return Math.abs(zoom.read() - 1) < 0.005;
      },
      onPress: f.command(() => s.operators.dispatch('camera.resetZoom', undefined, { source: 'part' }))
    };
  }),
  readout('rotation', 'Rotation', 'rotate', (s, f) => {
    const angle = s.properties.bind(path.view.angle);
    return {
      get text() {
        return angle.display.format(angle.read());
      },
      get disabled() {
        return Math.abs(angle.read()) <= 0.005;
      },
      onPress: f.command(() => s.operators.dispatch('camera.resetRotation', undefined, { source: 'part' }))
    };
  }),
  action('quickshape', 'aids', 'QuickShape', 'quickshape', (s, f) => ({
    get active() {
      return s.tools.quickShape();
    },
    onPress: f.command(() => s.operators.dispatch('quickShape.toggle', undefined, { source: 'part' }))
  })),
  // Opens the brush studio on its Pen page, the one place where pen pressure is measured and edited.
  action('pressure', 'pen', 'Pressure calibration', 'pressure', (s, f) => ({
    onPress: f.command(() => s.operators.dispatch('studio.openPen', undefined, { source: 'part' }))
  })),
  tool('eraser', 'Eraser', 'erase', { columns: 3, rows: 1 }, 'tools', (services) => ({
    get mark() {
      return services.tools.erasesWithBrush() ? ('brush' as const) : undefined;
    },
    get hint() {
      return services.tools.erasesWithBrush() ? 'Eraser: erases with the current brush' : 'Eraser: erases with its own brush';
    }
  })),
  tool('lasso', 'Lasso', 'lasso'),
  tool('fill', 'Fill', 'fill'),
  action('transform', 'tools', 'Transform', 'move', (s, f) => ({
    get active() {
      return s.tools.transforming();
    },
    onPress: f.command(() => s.operators.dispatch('transform.toggle', undefined, { source: 'part' }))
  })),
  action('undo', 'history', 'Undo', 'undo', (s, f) => ({
    get disabled() {
      return !s.document.canUndo();
    },
    onPress: f.command(() => s.operators.dispatch('history.undo', undefined, { source: 'part' }))
  })),
  action('redo', 'history', 'Redo', 'redo', (s, f) => ({
    get disabled() {
      return !s.document.canRedo();
    },
    onPress: f.command(() => s.operators.dispatch('history.redo', undefined, { source: 'part' }))
  })),
  // A history action, so it fuses with Undo and Redo rather than with the drawing tools.
  tool('local-undo', 'Local undo', 'localUndo', { columns: 3, rows: 1 }, 'history'),
  action('mixing', 'colors', 'Mixing', 'mixing', (s, f) => ({
    get active() {
      return s.workspace.isWindowOpen('palette');
    },
    onPress: f.command(() => s.operators.dispatch('window.toggle', { id: 'palette' }, { source: 'part' }))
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
  /** A small glyph in the corner that tells the action's mode. */
  mark?: SketchIconName;
  /** The tooltip where the label alone does not tell what a press does. */
  hint?: string;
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
      data-pen-button
      class={styles.action}
      data-active={props.active ? '' : undefined}
      disabled={props.disabled}
      aria-pressed={props.active === undefined ? undefined : props.active ? 'true' : 'false'}
      title={props.hint ?? (props.status ? `${props.label}: ${props.status}` : props.label)}
      aria-label={props.label}
      onClick={(event) => props.onPress(event.currentTarget)}
    >
      <SketchIcon
        name={props.icon}
        size={Math.min(40, 20 + (Math.min(props.span.columns, props.span.rows) - 1) * 10)}
      />
      <Show when={name()}>{(shown) => <span class={styles.name}>{shown()}</span>}</Show>
      <Show when={props.mark}>
        {(mark) => (
          <span class={styles.actionMark} aria-hidden="true">
            <SketchIcon name={mark()} size={12} />
          </span>
        )}
      </Show>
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
      data-pen-button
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

/**
 * A part that selects the tool `id` while active; `group` sets which neighbours it fuses with (default `tools`), and
 * `state` adds what the button shows of the tool's mode.
 */
function tool(
  id: 'eraser' | 'lasso' | 'fill' | 'local-undo',
  label: string,
  icon: SketchIconName,
  defaultSpan?: Span,
  group: PartGroup = 'tools',
  state: (services: LegoServices) => Pick<Parameters<typeof ActionPart>[0], 'mark' | 'hint'> = () => ({})
) {
  return action(
    id,
    group,
    label,
    icon,
    (services, frame) => merge(state(services), {
      get active() {
        return services.tools.current() === id;
      },
      onPress: frame.command((anchor: Element) => {
        const result = services.operators.dispatch('tool.toggle', { tool: id }, { source: 'part' });
        if (id === 'fill' && 'status' in result && result.status === 'refused' && result.code === 'disabled') {
          frame.onPopup(anchor, { kind: 'note', text: fillNote });
        }
      })
    }),
    undefined,
    defaultSpan
  );
}

const fillNote = 'Fill paints inside a selection. Select an area, then choose Fill and tap inside it.';

/** Compact toggle with a mode label; the larger look also chooses the symmetry axes. */
function SymmetryPart(props: {
  span: Span;
  mode: PaintSymmetry['mode'];
  showModes: boolean;
  /** Prevents native input changes while the session rejects document commands. */
  disabled: boolean;
  onToggle: () => void;
  onMode: (mode: PaintSymmetry['mode']) => void;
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
            : symmetryModeLabels[props.mode]
        }
        onPress={props.onToggle}
      />
      <Show when={props.showModes}>
        <select
          aria-label="Paint symmetry mode"
          disabled={props.disabled}
          value={props.mode}
          onChange={(event) => {
            const mode = symmetryModeSchema.options.find((option) => option === event.currentTarget.value);

            if (mode) {
              props.onMode(mode);
            }
          }}
        >
          <For each={symmetryModeSchema.options}>
            {(mode) => <option value={mode}>{symmetryModeLabels[mode]}</option>}
          </For>
        </select>
      </Show>
    </div>
  );
}

const symmetryModeLabels = {
  off: 'Off',
  vertical: 'Vertical',
  horizontal: 'Horizontal',
  dual: 'Dual axis',
  diagonal: 'Diagonal',
  radial: 'Radial',
  mandala: 'Mandala'
} satisfies Record<PaintSymmetry['mode'], string>;
