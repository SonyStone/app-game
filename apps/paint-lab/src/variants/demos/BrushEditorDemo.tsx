import { NavigationPuck } from '@app-game/navigation-puck';
import { createEventListener } from '@solid-primitives/event-listener';
import { createMemo, createSignal, For, Show, untrack } from 'solid-js';
import type { PaintVariantProps } from '..';
import { AbrViewerDialog } from '@app-game/paint/features/abr';
import { BrushLibraryPanel, BrushStudioDialog, SessionStrokePreview } from '@app-game/paint/features/brush';
import { BrushEditor } from '@app-game/paint/features/brush-editor';
import { loadAbrConversion } from '@app-game/paint/features/brush-library';
import {
  createPaintSession,
  PaintEditor,
  PaintStage,
  SessionNotices,
  StageGuides,
  StageOverlays,
  type PaintSession
} from '@app-game/paint/features/session';
import { brushError } from '@app-game/paint/shared/errors';
import { pressHandlers } from '@app-game/paint/shared/ui/pressHandlers';
import { SketchIcon } from '@app-game/paint/shared/ui/SketchIcon';
import styles from './BrushEditorDemo.module.css';
import { createDemoStart } from './createDemoStart';

/**
 * Demo of the brush editor: the drawing on the left and the editor in a panel on the right, wired to the session's
 * brush with the real stroke preview, so a setting can be changed and drawn with at once. The panel's width can be
 * dragged at its edge or set to the editor's three layouts. Done folds the panel away. Cancel changes returns to the
 * brush as it was when the panel was opened or, after that, when a preset was last chosen.
 *
 * Brush studio, in the top bar, opens the full-screen editor (`BrushStudio`) for the same brush over the whole demo,
 * with a drawing pad (`DrawingPad`) on a scratch document of its own, so the panel and the studio can be compared.
 * Its Cancel returns to the brush as it was when the studio opened, and closes it.
 *
 * Brushes opens the preset library and ABR viewer. The demo includes a generated grain tip beside the round presets.
 *
 * The navigation puck, opened by a pen's side button or a stray button state while the pen hovers, covers the window
 * with a layer that closes it on the next press. The panel and the controls over the drawing lie above that layer, and
 * the studio is a modal dialog over everything; a press on any of them closes the puck and still reaches the control
 * under it.
 */
export function BrushEditorDemo(props: PaintVariantProps) {
  const session = createPaintSession({ storageName: 'paint-demo-brush-editor' });
  const { camera } = session.canvas;
  const { engine, ready } = session.document;
  const { brushTools: tools, current: brush, library, uploads, presets, colorPicker } = session.tools;
  createDemoStart(session, {});
  void addGrainSample(session).catch((cause) => {
    session.host.setError(brushError('invalid-preset', 'Could not load the grain sample: ' + String(cause), cause));
  });
  const [studioOpen, setStudioOpen] = createSignal(false);
  // Escape and the Android back gesture close the studio, keeping its changes.
  session.commands.createShortcuts({
    closePanel() {
      if (studioOpen()) {
        setStudioOpen(false);
        return true;
      }

      return false;
    }
  });
  const [open, setOpen] = createSignal(true);
  const [width, setWidth] = createSignal<number>(widths[0]!.width);
  const resize = pressHandlers({
    move: (press) => setWidth((current) => clampWidth(current - press.delta.x))
  });
  // The preset's id alone: the tool state it is read from changes with every edit, which must keep the baseline.
  const preset = createMemo(() => tools.preset());
  const editor = session.commands.brushStudio;
  const studioSession = { tools, brush, library, pressureCalibration: session.host.pressureCalibration, penPressure: session.host.penPressure };
  const { view, editError, update: updateEditor } = editor;
  // What Cancel changes returns to: the brush when the panel opens and whenever another preset is chosen.
  const baseline = createMemo(() => {
    open();
    tools.selection();
    return untrack(editor.checkpoint);
  });
  const [brushesOpen, setBrushesOpen] = createSignal(false);
  const [abrMounted, setAbrMounted] = createSignal(false);
  const [abrOpen, setAbrOpen] = createSignal(false);
  const [controls, setControls] = createSignal<HTMLElement>();
  const [panel, setPanel] = createSignal<HTMLElement>();
  const [studio, setStudio] = createSignal<HTMLElement>();
  createEventListener(
    () => [controls(), panel(), studio()].filter((element) => element !== undefined),
    'pointerdown',
    () => {
      if (camera.navigation.center()) {
        camera.navigation.close();
      }
    },
    { capture: true }
  );

  return (
    <PaintEditor session={session} class={styles.demo} style={{ '--panel-width': `${open() ? width() : 0}px` }}>
      <PaintStage session={session} class={styles.stage}>
        <StageGuides session={session} />
        <StageOverlays session={session} />
        <Show when={camera.navigation.center()}>
          <NavigationPuck navigation={camera.navigation} focusTarget={() => session.host.canvas()!} />
        </Show>
      </PaintStage>
      <div ref={setControls} class={styles.ui}>
        <SessionNotices session={session} />
        <div class={styles.bar}>
          <Show when={props.experimentsHref}>
            {(href) => (
              <a href={href()} aria-label="Back to experiments" title="Back to experiments">
                <SketchIcon name="home" size={18} />
              </a>
            )}
          </Show>
          <button aria-label="Undo" disabled={!engine.state().canUndo || !ready()} onClick={session.commands.undo}>
            <SketchIcon name="undo" size={18} />
          </button>
          <button aria-label="Redo" disabled={!engine.state().canRedo || !ready()} onClick={session.commands.redo}>
            <SketchIcon name="redo" size={18} />
          </button>
          <button
            class={styles.reopen}
            aria-expanded={brushesOpen() ? 'true' : 'false'}
            onClick={() => {
              if (!brushesOpen()) {
                void library.loadAll();
              }

              setBrushesOpen(!brushesOpen());
            }}
          >
            <SketchIcon name="book" size={18} />
            Brushes
          </button>
          <Show when={!open()}>
            <button class={styles.reopen} onClick={() => setOpen(true)}>
              <SketchIcon name="brush" size={18} />
              Edit brush
            </button>
          </Show>
          <button class={styles.reopen} onClick={() => setStudioOpen(true)}>
            <SketchIcon name="sliders" size={18} />
            Brush studio
          </button>
        </div>
        <Show when={brushesOpen()}>
          <div class={styles.brushes} role="region" aria-label="Brushes">
            <BrushLibraryPanel
              presets={library.presets()}
              preset={tools.preset()}
              changed={(id) => tools.changes(id) !== undefined}
              brush={brush()}
              disabled={!ready() || uploads.busy()}
              onChange={(patch) => session.commands.operators.dispatch('brush.update', patch)}
              onSelect={(id) => void session.tools.choosePreset(id)}
              onReset={(id) => session.commands.operators.dispatch('brush.managePreset', { action: 'reset', id })}
              onSave={() => session.commands.operators.dispatch('brush.managePreset', { action: 'save' })}
              onSaveAs={(name, groups) => session.commands.operators.dispatch('brush.managePreset', { action: 'save-as', name, groups })}
              onRename={(id, name) => session.commands.operators.dispatch('brush.managePreset', { action: 'rename', id, name })}
              onDelete={(id) => session.commands.operators.dispatch('brush.managePreset', { action: 'delete', id })}
              sharedSize={tools.sharedSize()}
              onSharedSizeChange={(shared) => session.commands.operators.dispatch('brush.managePreset', { action: 'shared-size', shared })}
              onOpenAbr={() => {
                setAbrMounted(true);
                setAbrOpen(true);
              }}
              eraser={
                tools.tool() === 'eraser'
                  ? { mode: tools.eraserMode(), canClear: tools.canClear(), onModeChange: (mode) => session.commands.operators.dispatch('tool.setEraserMode', { mode }) }
                  : undefined
              }
            />
          </div>
        </Show>
      </div>
      <Show when={open()}>
        <aside ref={setPanel} class={styles.panel} aria-label="Brush editor panel">
          <div
            class={styles.handle}
            role="separator"
            aria-orientation="vertical"
            aria-label="Panel width"
            {...resize}
          />
          <div class={styles.widths} role="group" aria-label="Panel width">
            <For each={widths}>
              {(preset) => (
                <button
                  aria-pressed={width() === preset.width ? 'true' : 'false'}
                  onClick={() => setWidth(preset.width)}
                >
                  {preset.label}
                </button>
              )}
            </For>
          </div>
          <Show when={editError()}>{(message) => <p role="alert">{message()}</p>}</Show>
          <div class={styles.editor}>
            <Show when={view()}>
              {(current) => (
                <BrushEditor
                  brush={current()}
                  changed={editor.changedSince(baseline())}
                  onRevert={() => editor.revert(baseline())}
                  name={library.find(preset())?.name}
                  onChange={(text) => void updateEditor(text)}
                  onDone={() => setOpen(false)}
                  preview={<SessionStrokePreview session={studioSession} editor={editor} height={84} />}
                />
              )}
            </Show>
          </div>
        </aside>
      </Show>
      <Show when={studioOpen()}>
        <BrushStudioDialog ref={setStudio} session={studioSession} editor={editor} onClose={() => setStudioOpen(false)} />
      </Show>
      <Show when={abrMounted()}>
        <AbrViewerDialog
          open={abrOpen()}
          close={() => setAbrOpen(false)}
          mixing={brush().mixing}
          onMixingChange={(mixing) => session.commands.operators.dispatch('brush.update', { mixing })}
          onUseBrush={(asset) => {
            session.commands.operators.dispatch('mixer.cancelPick');
            session.commands.operators.dispatch('color.cancelPicker');
            return presets.useBrush(asset);
          }}
        />
      </Show>
    </PaintEditor>
  );
}

/** Panel widths that show the editor's wide, medium and narrow layouts. */
const widths = [
  { label: 'Wide', width: 640 },
  { label: 'Medium', width: 480 },
  { label: 'Narrow', width: 340 }
] as const;

/** Keeps a dragged panel width between the narrow layout and most of the window. */
function clampWidth(width: number) {
  return Math.round(Math.max(280, Math.min(window.innerWidth - 120, width)));
}

/**
 * Adds the sampled grain preset to the demo's library unless an earlier visit added it: a grainy disc stamped
 * closely, which shows the tip settings in the editor.
 */
async function addGrainSample({ tools: { library }, commands: { operators } }: PaintSession) {
  const source = 'demo:textured-grain';
  await library.loadAll();
  if (library.presets().some((preset) => preset.source === source)) {
    return;
  }

  const tip = grainTip(96);
  const name = 'Grain (sampled tip)';
  const { prepareSampledPreset } = await loadAbrConversion();
  const sample = await prepareSampledPreset(
    {
      id: source,
      name,
      resourceIds: [tip.id],
      settings: { tool: 'brush', size: 48, spacing: 0.15 }
    },
    tip
  );
  const result = await operators.dispatch('brush.importPreset', {
    preset: { ...sample.preset, name, source }, resources: sample.resources
  });
  if (result.status !== 'committed') {
    throw new Error(result.reason);
  }
}

/** A `size`-pixel grayscale disc that fades towards its edge and is broken up by fixed noise. */
function grainTip(size: number) {
  const pixels = new Uint8Array(size * size);
  let seed = 7;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const grain = seed / 2 ** 32;
      const coverage = Math.max(0, 1 - distance) ** 0.6 * (grain > 0.45 ? 1 : grain);
      pixels[y * size + x] = Math.round(coverage * 255);
    }
  }

  return { id: 'demo:grain-tip', width: size, height: size, format: 'r8unorm' as const, pixels };
}
