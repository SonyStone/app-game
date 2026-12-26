import type { JSX } from '@solidjs/web';
import { createEventListener } from '@solid-primitives/event-listener';
import { createElementSize } from '@solid-primitives/resize-observer';
import { createMemo, createSignal, Show, untrack, type Accessor } from 'solid-js';
import { SessionStrokePreview } from '../../features/brush';
import { BrushShelf, brushOwnName, newPresetName } from '../../features/brush-library';
import { CompactBrushSettings } from '../../features/brush-editor';
import { penPressureStatus } from '../../features/pressure-calibration';
import type { PaintSession } from '../../features/session';
import { capturePointer } from '../../shared/ui/capturePointer';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { besideRect, clamp, type Point, type Rect } from './board';
import styles from './BrushPanel.module.css';
import { referenceCell } from './grid';
import type { LegoServices } from './LegoServices';
import type { BrushPanelLook } from './options';

/**
 * The brushes and the settings of the one in use, in one panel beside the drawing: the library and the settings are
 * its two pages. Nothing covers the drawing or waits for the panel. While the settings show, the latest stroke drawn
 * with the brush is drawn again with every change (`createStrokeRedraw`), in place of a pad to try the brush on. Done
 * keeps the brush and the stroke; Cancel gives both back as they were.
 *
 * Two looks, tried against each other on the same content:
 *
 * - `side`: the panel stands along the free hand's edge, as tall as the view, until it is closed;
 * - `card`: a small panel beside the control that called it, moved by its header. Its library closes with the next
 *   stroke, as other popups do; its settings stay.
 */
export function BrushPanel(props: {
  look: BrushPanelLook;
  page: 'library' | 'settings';
  session: PaintSession;
  services: LegoServices;
  /** The room between the docked columns of the board. */
  area: Rect;
  /** The room of a panel `width` wide from `left` on, clear of the board's strips at the top and the bottom. */
  column: (left: number, width: number) => Rect;
  /** The edge the free hand works at. */
  side: 'left' | 'right';
  /** The control that called the panel, or the place of the pen, in board pixels. */
  anchor: Rect | undefined;
  hostRow: Parameters<typeof CompactBrushSettings>[0]['hostRow'];
  /** The settings category used last, and its change. */
  category: { get: () => string | undefined; set: (id: string) => void };
  onPage: (page: 'library' | 'settings') => void;
  onLook: (look: BrushPanelLook) => void;
  onPen: () => void;
  onClose: () => void;
}) {
  const [panel, setPanel] = createSignal<HTMLElement>();
  const size = createElementSize(panel);
  /** Where the user moved the card, until it is closed. */
  const [moved, setMoved] = createSignal<Point>();
  const place = createMemo((): JSX.CSSProperties => {
    const { area } = props;
    if (props.look === 'side') {
      const left = props.side === 'left' ? area.left + margin : area.left + area.width - sideWidth - margin;
      const { top, height } = props.column(left, sideWidth);
      return { top: `${top + margin}px`, height: `${height - 2 * margin}px`, left: `${left}px` };
    }

    const box = { width: size.width ?? 0, height: size.height ?? 0 };
    const view = { width: area.left + area.width, height: area.height };
    const at = moved() ?? (props.anchor ? cardPlace(props.anchor, box, view, area) : { x: area.left + margin, y: area.top + margin });
    return {
      left: `${clamp(at.x, view.width - box.width)}px`,
      top: `${clamp(at.y, view.height - box.height)}px`,
      'max-height': `${area.height - 2 * margin}px`,
      visibility: size.width ? undefined : 'hidden'
    };
  });

  // The card's library is a popup: a press beside it puts it away.
  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const outside = event.target instanceof Element && !panel()?.contains(event.target) && !event.target.closest('[data-part-kind="action:brushes"]');
      if (outside && untrack(() => props.look === 'card' && props.page === 'library')) {
        props.onClose();
      }
    },
    { capture: true }
  );

  return (
    <section
      ref={setPanel}
      class={styles.panel}
      data-look={props.look}
      data-keeps-panel
      data-brush-panel
      aria-label={props.page === 'library' ? 'Brushes' : 'Brush settings'}
      style={place()}
    >
      <Show when={props.page === 'library'} fallback={<SettingsPage {...props} grip={grip} />}>
        <LibraryPage {...props} grip={grip} />
      </Show>
    </section>
  );

  /** Moves the card by a press on its header; presses on the header's controls stay theirs. */
  function grip(event: PointerEvent & { currentTarget: HTMLElement }) {
    const element = panel();
    if (props.look !== 'card' || event.button !== 0 || !element || (event.target as Element).closest('button')) {
      return;
    }

    const from = { x: event.clientX - element.offsetLeft, y: event.clientY - element.offsetTop };
    const header = event.currentTarget;
    capturePointer(event);
    const move = (next: PointerEvent) => setMoved({ x: next.clientX - from.x, y: next.clientY - from.y });
    const end = () => {
      header.removeEventListener('pointermove', move);
      header.removeEventListener('pointerup', end);
      header.removeEventListener('pointercancel', end);
    };
    header.addEventListener('pointermove', move);
    header.addEventListener('pointerup', end);
    header.addEventListener('pointercancel', end);
  }
}

/** Under a control of the board where there is room, so that the controls beside it stay in reach, else beside it. */
function cardPlace(anchor: Rect, box: { width: number; height: number }, view: { width: number; height: number }, area: Rect) {
  const under = anchor.top + anchor.height + margin;
  return anchor.height > 0 && under + box.height <= view.height - margin
    ? { x: Math.max(area.left, anchor.left), y: under }
    : besideRect(anchor, box, view, area);
}

type PageProps = Parameters<typeof BrushPanel>[0] & {
  /** Takes a press on the header to move the panel by. */
  grip: (event: PointerEvent & { currentTarget: HTMLElement }) => void;
};

/** The brush library: search and the library's commands behind the header's switches, the shelf under it. */
function LibraryPage(props: PageProps) {
  const { services } = untrack(() => props);
  const { presets, operators, tools, workspace } = services;
  const [searching, setSearching] = createSignal(false);
  const [managing, setManaging] = createSignal(false);
  const dispatch = (...args: Parameters<typeof operators.dispatch>) => void operators.dispatch(...args);
  const pinned = (id: string) => workspace.onBoard?.(`preset:${id}`) ?? false;

  return (
    <>
      <header class={styles.header} onPointerDown={(event) => props.grip(event)}>
        <h2>Brushes</h2>
        <LookSwitch look={props.look} onLook={(look) => props.onLook(look)} />
        <HeaderSwitch label="Search" icon="zoom" on={searching} onToggle={setSearching} />
        <HeaderSwitch label="Library commands" icon="more" on={managing} onToggle={setManaging} />
        <button type="button" aria-label="Close" onClick={() => props.onClose()}>
          <SketchIcon name="close" size={18} />
        </button>
      </header>
      <BrushShelf
        look={props.look === 'side' ? 'rows' : 'tiles'}
        presets={presets.listed().map(presets.drawn)}
        recent={presets.recent()}
        favorites={{ ids: presets.favorites.ids(), toggle: presets.favorites.toggle }}
        preset={tools.preset()}
        resources={presets.resources}
        modified={presets.modified}
        disabled={!services.document.ready()}
        searching={searching()}
        managing={managing()}
        onChoose={(id) => dispatch('brush.usePreset', { id }, { source: 'part' })}
        onSettings={() => props.onPage('settings')}
        onImport={(file) => dispatch('brush.importFile', { file }, { source: 'part' })}
        onExport={(id) => dispatch('brush.exportFile', { id }, { source: 'part' })}
        onDeleteGroup={(group) => dispatch('brush.deleteGroup', { group }, { source: 'part' })}
        own={{
          deleting: presets.own.deleting(),
          rename: presets.own.rename,
          remove: presets.own.remove,
          undo: presets.own.undo
        }}
        pin={
          workspace.togglePart && {
            isPinned: pinned,
            toggle: (id) => workspace.togglePart?.(`preset:${id}`)
          }
        }
      />
    </>
  );
}

/** The settings of the brush in use, over the way back to the library and Cancel and Done. */
function SettingsPage(props: PageProps) {
  const { session } = untrack(() => props);
  const { brushStudio: editor } = session.commands;
  const { library, brushTools: tools } = session.tools;
  const preview = {
    brush: session.tools.current, pressureCalibration: session.host.pressureCalibration, library, tools
  };
  editor.stroke.follow();
  // What Cancel returns to: the brush as it was when the page opened, or when another brush was chosen since.
  const baseline = createMemo(() => {
    tools.selection();
    return untrack(editor.checkpoint);
  });
  const name = () => library.find(tools.preset())?.name ?? 'Brush';
  const [naming, setNaming] = createSignal(false);
  void library.loadAll();

  return (
    <>
      <header class={styles.header} onPointerDown={(event) => props.grip(event)}>
        <button type="button" aria-label="Brushes" title="Back to the brushes" onClick={() => props.onPage('library')}>
          <SketchIcon name="left" size={18} />
        </button>
        <h2 title={name()}>{brushOwnName(name())}</h2>
        <LookSwitch look={props.look} onLook={(look) => props.onLook(look)} />
        <HeaderSwitch label="Save as new brush" icon="copy" on={naming} onToggle={setNaming} />
      </header>
      <Show when={naming()}>
        <NewName
          name={newPresetName(name(), library.presets().map((preset) => preset.name))}
          onSave={async (next) => {
            if (await editor.saveAs(next, baseline())) {
              setNaming(false);
            }
          }}
        />
      </Show>
      <Show when={editor.editError()}>{(message) => <p class={styles.error} role="alert">{message()}</p>}</Show>
      <div class={styles.sample}>
        <SessionStrokePreview session={preview} editor={editor} height={sampleHeight} />
        <Show when={!editor.stroke.follows()}>
          <span class={styles.hint}>Draw a stroke to try the brush</span>
        </Show>
      </div>
      <Show
        when={editor.view()}
        fallback={<p class={styles.empty}>Import this brush again from its file to edit it.</p>}
      >
        {(view) => (
          <CompactBrushSettings
            look={props.look === 'side' ? 'sections' : 'tabs'}
            brush={view()}
            onChange={(text) => void editor.update(text)}
            hostRow={props.hostRow}
            startCategory={untrack(() => props.category.get())}
            onCategory={(id) => props.category.set(id)}
            pen={{
              status: penPressureStatus(session.host.pressureCalibration.calibration()?.curve),
              onOpen: () => props.onPen()
            }}
          />
        )}
      </Show>
      <footer class={styles.footer}>
        <button
          type="button"
          onClick={() => {
            void editor.revert(baseline());
            editor.stroke.restore();
            props.onClose();
          }}
        >
          Cancel
        </button>
        <button type="button" class={styles.done} onClick={() => props.onClose()}>
          Done
        </button>
      </footer>
    </>
  );
}

/** Names the brush saved as new, the suggested name selected. */
function NewName(props: { name: string; onSave: (name: string) => Promise<void> }) {
  const [saving, setSaving] = createSignal(false);

  return (
    <form
      class={styles.naming}
      onSubmit={async (event) => {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get('name');
        if (typeof name === 'string' && name.trim() && !saving()) {
          setSaving(true);
          await props.onSave(name.trim());
          setSaving(false);
        }
      }}
    >
      <input
        ref={(field) => queueMicrotask(() => field.select())}
        name="name"
        aria-label="New brush name"
        value={untrack(() => props.name)}
        maxlength={80}
        autocomplete="off"
      />
      <button type="submit" disabled={saving()}>
        Save
      </button>
    </form>
  );
}

function HeaderSwitch(props: {
  label: string;
  icon: Parameters<typeof SketchIcon>[0]['name'];
  on: Accessor<boolean>;
  onToggle: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.on() ? 'true' : 'false'}
      onClick={() => props.onToggle(!props.on())}
    >
      <SketchIcon name={props.icon} size={18} />
    </button>
  );
}

/** Switches between the two looks while they are on trial. */
function LookSwitch(props: { look: BrushPanelLook; onLook: (look: BrushPanelLook) => void }) {
  return (
    <button
      type="button"
      class={styles.look}
      title="Try the other look of this panel"
      onClick={() => props.onLook(props.look === 'side' ? 'card' : 'side')}
    >
      {props.look === 'side' ? 'A' : 'B'}
    </button>
  );
}

/** The height of the settings' sample stroke in CSS pixels, as `.sample` in the stylesheet. */
const sampleHeight = referenceCell;
const sideWidth = 320;
const margin = 8;
