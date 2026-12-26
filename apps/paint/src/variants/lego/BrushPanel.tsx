import type { JSX } from '@solidjs/web';
import { createEventListener } from '@solid-primitives/event-listener';
import { identityPressureCurve, samePressureCurve } from '@app-game/paint-core/pressureCurve';
import { PressureCalibration } from '@app-game/pressure-calibration';
import { createMemo, createSignal, For, Match, Show, Switch, untrack, type Accessor } from 'solid-js';
import { createPresetImages, SessionStrokePreview } from '../../features/brush';
import { BrushShelf, brushOwnName, newPresetName } from '../../features/brush-library';
import { CompactBrushSettings, DrawingPad } from '../../features/brush-editor';
import { penPressureStatus } from '../../features/pressure-calibration';
import type { PaintSession } from '../../features/session';
import { capturePointer } from '../../shared/ui/capturePointer';
import { SketchIcon } from '../../shared/ui/SketchIcon';
import { besideRect, clamp, type Point, type Rect } from './board';
import styles from './BrushPanel.module.css';
import { BrushStepper, brushStepperWidth } from './BrushStepper';
import { referenceCell } from './grid';
import type { LegoServices } from './LegoServices';
import type { LegoBrushPanel } from './legoUiState';
import { leastBrushPanel } from './options';

/**
 * The brushes, the settings of the one in use and the pen's pressure, in one panel beside the control that called it:
 * three pages of one card, moved by its header and drawn to size by its edges. Nothing covers the drawing or waits for
 * the panel.
 *
 * The library is a popup: a press beside it puts it away, unless it is kept open to try brushes on the drawing, with
 * `BrushStepper` then at the free hand. The other pages stay until Done or Cancel. While the settings show, the latest
 * stroke drawn with the brush is drawn again with every change (`createStrokeRedraw`), in place of a pad to try the
 * brush on. Done keeps the brush and the stroke; Cancel gives both back as they were.
 */
export function BrushPanel(props: {
  open: LegoBrushPanel;
  session: PaintSession;
  services: LegoServices;
  /** The size the user drew the panel to; the room there is caps it. */
  size: { width: number; height: number };
  onSize: (size: { width: number; height: number }) => void;
  /** The room between the docked columns of the board. */
  area: Rect;
  /** The edge the free hand works at, and how far the board reaches in from it. */
  free: { side: 'left' | 'right'; inset: number };
  /** The panel is out of the way, while something is carried out of it onto the board. */
  away: boolean;
  hostRow: Parameters<typeof CompactBrushSettings>[0]['hostRow'];
  /** The pen's pressure curve, as the Pen page shows it. */
  curve: JSX.Element;
  /** The settings category used last, and its change. */
  category: { get: () => string | undefined; set: (id: string) => void };
  onPage: (page: LegoBrushPanel['page']) => void;
  onKeep: (kept: boolean) => void;
  onMeasuring: (measuring: boolean) => void;
  onClose: () => void;
}) {
  const [panel, setPanel] = createSignal<HTMLElement>();
  /** Where the user moved the panel and what they draw it to, until it is closed; the size is kept beyond that. */
  const [moved, setMoved] = createSignal<Point>();
  const [drawn, setDrawn] = createSignal<{ width: number; height: number }>();
  const box = createMemo(() => {
    const { width, height } = drawn() ?? props.size;
    return {
      width: Math.min(width, Math.max(leastBrushPanel.width, props.area.width - 2 * margin)),
      height: Math.min(height, Math.max(leastBrushPanel.height, props.area.height - 2 * margin))
    };
  });
  const place = createMemo((): Rect => {
    const { area, open } = props;
    const view = { width: area.left + area.width, height: area.top + area.height };
    const at = moved() ?? (open.anchor ? placeBeside(open.anchor, box(), view, area) : { x: area.left + margin, y: area.top + margin });
    return { left: clamp(at.x, view.width - box().width), top: clamp(at.y, view.height - box().height), ...box() };
  });
  /** A library that lies at the free hand's edge is itself at hand, and would cover the stepper. */
  const stepping = () => {
    const { side, inset } = props.free;
    const { left, width } = place();
    const room = side === 'left' ? left : props.area.left + props.area.width + inset - left - width;
    return props.open.page === 'library' && !!props.open.kept && room >= inset + brushStepperWidth;
  };

  createEventListener(
    window,
    'pointerdown',
    (event) => {
      const { target } = event;
      const outside = target instanceof Element && !panel()?.contains(target) && !target.closest('[data-part-kind="action:brushes"]');
      if (outside && untrack(() => props.open.page === 'library' && !props.open.kept)) {
        props.onClose();
      }
    },
    { capture: true }
  );

  return (
    <>
      <section
        ref={setPanel}
        class={styles.panel}
        data-keeps-panel
        data-brush-panel
        data-away={props.away ? '' : undefined}
        aria-label={pageNames[props.open.page]}
        style={Object.fromEntries(Object.entries(place()).map(([key, value]) => [key, `${value}px`]))}
      >
        <div class={styles.plate}>
          <Switch>
            <Match when={props.open.page === 'library'}>
              <LibraryPage {...props} grip={grip} />
            </Match>
            <Match when={props.open.page === 'settings'}>
              <SettingsPage {...props} grip={grip} />
            </Match>
            <Match when={props.open.page === 'pen'}>
              <PenPage {...props} grip={grip} />
            </Match>
          </Switch>
        </div>
        <For each={edges}>
          {(edge) => (
            <div
              class={styles.edge}
              data-edge={edge}
              aria-hidden="true"
              onPointerDown={(event) => {
                const from = untrack(place);
                follow(event, (dx, dy) => {
                  const next = drawnBy(edge, dx, dy, from, untrack(() => props.area));
                  setMoved({ x: next.left, y: next.top });
                  setDrawn({ width: next.width, height: next.height });
                }, () => {
                  const size = untrack(drawn);
                  if (size) {
                    props.onSize(size);
                  }
                });
              }}
            />
          )}
        </For>
      </section>
      <Show when={stepping()}>
        <BrushStepper
          side={props.free.side}
          inset={props.free.inset}
          onStep={(by) => props.services.operators.dispatch('brush.step', { by }, { source: 'part' })}
        />
      </Show>
    </>
  );

  /** Moves the panel by a press on its header; presses on the header's controls stay theirs. */
  function grip(event: PointerEvent & { currentTarget: HTMLElement }) {
    if (!(event.target as Element).closest('button')) {
      const { left, top } = untrack(place);
      follow(event, (dx, dy) => setMoved({ x: left + dx, y: top + dy }));
    }
  }
}

/**
 * Beside a control in a column at the board's side and under one in a strip along its top, where there is room, so that
 * the controls next to it stay in reach.
 */
function placeBeside(anchor: Rect, box: { width: number; height: number }, view: { width: number; height: number }, area: Rect) {
  const under = anchor.top + anchor.height + margin;
  const inStrip = anchor.top < Math.min(anchor.left, view.width - anchor.left - anchor.width);
  return inStrip && anchor.height > 0 && under + box.height <= view.height - margin
    ? { x: Math.max(area.left, anchor.left), y: under }
    : besideRect(anchor, box, view, area);
}

/** Reports how far a press went until it ends. */
function follow(
  event: PointerEvent & { currentTarget: HTMLElement }, onMove: (dx: number, dy: number) => void, onEnd?: () => void
) {
  if (event.button !== 0) {
    return;
  }

  const { currentTarget: element, clientX, clientY } = event;
  capturePointer(event);
  const move = (next: PointerEvent) => onMove(next.clientX - clientX, next.clientY - clientY);
  const end = () => {
    element.removeEventListener('pointermove', move);
    element.removeEventListener('pointerup', end);
    element.removeEventListener('pointercancel', end);
    onEnd?.();
  };
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', end);
  element.addEventListener('pointercancel', end);
}

/** `from` with its `edge` moved, the opposite one standing, within `area` and no smaller than the panel can be. */
function drawnBy(edge: (typeof edges)[number], dx: number, dy: number, from: Rect, area: Rect): Rect {
  const right = from.left + from.width;
  const bottom = from.top + from.height;
  const next = { ...from };
  if (edge.includes('right')) {
    next.width = Math.max(leastBrushPanel.width, Math.min(area.left + area.width - margin, right + dx) - from.left);
  } else if (edge.includes('left')) {
    next.left = Math.min(right - leastBrushPanel.width, Math.max(area.left, from.left + dx));
    next.width = right - next.left;
  }

  if (edge.includes('bottom')) {
    next.height = Math.max(leastBrushPanel.height, Math.min(area.top + area.height - margin, bottom + dy) - from.top);
  } else if (edge.includes('top')) {
    next.top = Math.min(bottom - leastBrushPanel.height, Math.max(area.top, from.top + dy));
    next.height = bottom - next.top;
  }

  return next;
}

/** What the panel is drawn to size by; the corners lie over the ends of the edges. */
const edges = ['top', 'left', 'right', 'bottom', 'top left', 'top right', 'bottom left', 'bottom right'] as const;
const pageNames = { library: 'Brushes', settings: 'Brush settings', pen: 'Pen pressure' } as const;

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
        <HeaderSwitch
          label="Keep open"
          icon={props.open.kept ? 'lock' : 'unlock'}
          on={() => !!props.open.kept}
          onToggle={(kept) => props.onKeep(kept)}
        />
        <HeaderSwitch label="Search" icon="zoom" on={searching} onToggle={setSearching} />
        <HeaderSwitch label="Library commands" icon="more" on={managing} onToggle={setManaging} />
        <button type="button" aria-label="Close" onClick={() => props.onClose()}>
          <SketchIcon name="close" size={18} />
        </button>
      </header>
      <BrushShelf
        presets={presets.listed()}
        drawn={presets.drawn}
        recent={presets.recent()}
        favorites={{ ids: presets.favorites.ids(), toggle: presets.favorites.toggle }}
        preset={tools.preset()}
        resources={presets.resources}
        modified={presets.modified}
        disabled={!services.document.ready()}
        searching={searching()}
        managing={managing()}
        onChoose={(id) => {
          dispatch('brush.usePreset', { id }, { source: 'part' });
          // Called to the pen, it lies where the pen works, and would take the strokes the brush was chosen for.
          if (props.open.anchor?.width === 0 && !props.open.kept) {
            props.onClose();
          }
        }}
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
          onCancel={() => setNaming(false)}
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
            brush={view()}
            onChange={(text) => void editor.update(text)}
            hostRow={props.hostRow}
            startCategory={untrack(() => props.category.get())}
            onCategory={(id) => props.category.set(id)}
            pen={{
              status: penPressureStatus(session.host.pressureCalibration.calibration()?.curve),
              onOpen: () => props.onPage('pen')
            }}
          />
        )}
      </Show>
      <Footer
        onCancel={() => {
          void editor.revert(baseline());
          editor.stroke.restore();
          props.onClose();
        }}
        onDone={() => props.onClose()}
      />
    </>
  );
}

/**
 * The pen's pressure, which belongs to the device rather than to the brush: its curve over a pad that shows how the
 * brush answers to it, a dot on the curve following the pen there. Measuring puts the three calibration steps in the
 * curve's place and takes their strokes from the pad, drawn with the pen's raw pressure; the fitted curve becomes the
 * pen's. Edits apply at once; Cancel brings back the curve the page opened with.
 */
function PenPage(props: PageProps) {
  const { session } = untrack(() => props);
  const { pressureCalibration: calibration, penPressure } = session.host;
  const { library, brushTools: tools } = session.tools;
  const baseline = untrack(() => calibration.calibration()?.curve);
  const { images } = createPresetImages({ library }, () => tools.preset());
  const [pad, setPad] = createSignal<HTMLElement>();
  penPressure.watch(pad);

  return (
    <>
      <header class={styles.header} onPointerDown={(event) => props.grip(event)}>
        <button type="button" aria-label="Brush settings" title="Back to the brush" onClick={() => props.onPage('settings')}>
          <SketchIcon name="left" size={18} />
        </button>
        <h2>Pen pressure</h2>
      </header>
      <div class={styles.curve} data-pen-pane>
        <Show when={props.open.measuring} fallback={props.curve}>
          <div class={styles.measure} data-pen-measure>
            <PressureCalibration
              saved={undefined}
              surface={pad()}
              onSave={calibration.save}
              onReset={calibration.reset}
              onCancel={() => props.onMeasuring(false)}
              onMeasured={(curve) => {
                calibration.save(curve);
                props.onMeasuring(false);
              }}
            />
          </div>
        </Show>
      </div>
      <section ref={setPad} class={styles.pad} aria-label="Drawing pad">
        <DrawingPad
          brush={session.tools.current()}
          resources={[...images(), ...session.commands.brushStudio.resources()]}
          mapPressure={props.open.measuring ? undefined : calibration.mapPressure}
        />
      </section>
      <Footer
        onCancel={() => {
          const current = calibration.calibration()?.curve;
          if (baseline ? !samePressureCurve(baseline, current ?? identityPressureCurve) : current) {
            if (baseline) {
              calibration.save(baseline);
            } else {
              calibration.reset();
            }
          }

          props.onClose();
        }}
        onDone={() => props.onClose()}
      />
    </>
  );
}

function Footer(props: { onCancel: () => void; onDone: () => void }) {
  return (
    <footer class={styles.footer}>
      <button type="button" onClick={() => props.onCancel()}>
        Cancel
      </button>
      <button type="button" class={styles.done} onClick={() => props.onDone()}>
        Done
      </button>
    </footer>
  );
}

/** Names the brush saved as new, the suggested name selected. Escape ends the naming alone. */
function NewName(props: { name: string; onSave: (name: string) => Promise<void>; onCancel: () => void }) {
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
        ref={(field) =>
          queueMicrotask(() => {
            field.focus();
            field.select();
          })
        }
        name="name"
        aria-label="New brush name"
        value={untrack(() => props.name)}
        maxlength={80}
        autocomplete="off"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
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

/** The height of the settings' sample stroke in CSS pixels, as `.sample` in the stylesheet. */
const sampleHeight = referenceCell;
/** What the panel leaves free around it, in CSS pixels. */
const margin = 8;
