import { documentOperations, operationFailed, type OperationOutcome } from '@app-game/paint-core/operations/document';
import type { LayerAction } from '@app-game/paint-core/operations/layers';
import type { PaintSymmetry } from '@app-game/paint-core/symmetry';
import { createMemo, latest } from 'solid-js';
import { maxBrushSize } from '@app-game/paint/features/brush';
import type { PaintSession } from '@app-game/paint/features/session';
import type { PaletteContext } from './catalog';
import { describeIntent, type CommandContext, type Intent } from './commands';
import { clamp, formatSize } from '@app-game/paint/shared/numbers';

/** What running a command did, in a few words for the toast; `ok` is false when it could not run. */
export type Outcome = {
  ok: boolean;
  message: string;
  /** Correlated settlements in execution order, including each step of a repeated Undo. */
  operations?: readonly OperationOutcome[];
};

/**
 * Runs palette intents on the drawing session. Each intent checks what it needs first (a selection for Copy, a layer
 * below for Merge Down, a Mixer Brush for its commands) and otherwise reports why it did not run. Commands that
 * change the layers wait for the engine to report the change before the next intent of the same command runs, so
 * `new layer, multiply` blends the new layer. Variant-level actions (file pickers, the ABR importer, help, the
 * interface hand, colors to remember) come from `ui`. Must be created within a Solid owner.
 */
export function createCommandRunner(options: {
  session: PaintSession;
  /** The parser's view of the drawing, for naming layers in messages. */
  context: () => CommandContext;
  ui: {
    /** Opens the file picker to open a drawing or to insert an image; must run from a user gesture. */
    pickFile: (purpose: 'open' | 'insert') => void;
    openAbr: () => void;
    showHelp: () => void;
    setHand: (hand: 'left' | 'right') => void;
    rememberColor: (hex: string) => void;
    /** The playground page to return to, when there is one. */
    playground?: string;
  };
}) {
  const { session, ui } = options;
  const { brushTools: tools, mixer } = session.tools;
  const { engine, symmetry, viewOptions } = session.document;
  const { selection, camera } = session.canvas;
  const { operators } = session.commands;
  const dispatch = (id: string, params?: unknown) => operators.dispatch(id, params, { source: 'lab' });

  return {
    /** Runs `intents` in order and returns what each did. */
    async run(intents: readonly Intent[]): Promise<Outcome[]> {
      const outcomes: Outcome[] = [];
      for (const intent of intents) {
        const outcome = runOne(intent);
        outcomes.push(outcome instanceof Promise ? await outcome : outcome);
      }

      return outcomes;
    }
  };

  function runOne(intent: Intent): Outcome | Promise<Outcome> {
    const done = (message = describeIntent(intent, options.context())): Outcome => ({ ok: true, message });
    const refuse = (message: string): Outcome => ({ ok: false, message });

    switch (intent.type) {
      case 'tool': {
        if ((intent.tool === 'fill' || intent.tool === 'gradient') && !latest(selection.selected)) {
          return refuse(`Select an area first: the ${intent.tool} works inside a selection.`);
        }

        return intent.tool === 'local-undo'
          ? runOperation('localUndo.choose', undefined, done, refuse)
          : runOperation('tool.choose', { tool: intent.tool }, done, refuse);
      }
      case 'selection-tool': {
        const selection = runOperation('selection.setTool', { tool: intent.tool }, done, refuse);
        const chooseLasso = (first: Outcome) => {
          if (!first.ok) {
            return first;
          }

          const tool = runOperation('tool.choose', { tool: 'lasso' }, done, refuse);
          const combine = (second: Outcome) => ({
            ...second,
            operations: [...first.operations ?? [], ...second.operations ?? []]
          });
          return tool instanceof Promise ? tool.then(combine) : combine(tool);
        };
        return selection instanceof Promise ? selection.then(chooseLasso) : chooseLasso(selection);
      }
      case 'transform': {
        const active = latest(session.canvas.transform.active);
        return runOperation('transform.toggle', undefined,
          () => done(active ? 'Transform applied' : 'Transform · Enter applies, Escape cancels'), refuse);
      }
      case 'preset':
        return runOperation('brush.usePreset', { id: intent.id }, () => done(`Brush ${intent.name}`), refuse);
      case 'size': {
        const brush = latest(tools.brush);
        const size = clamp(intent.px, 1, maxBrushSize(brush));
        return runOperation('brush.update', { size }, () => done(`Brush ${formatSize(size)} px`), refuse);
      }
      case 'scale-size': {
        const brush = latest(tools.brush);
        const size = clamp(brush.size * intent.factor, 1, maxBrushSize(brush));
        return runOperation('brush.update', { size }, () => done(`Brush ${formatSize(size)} px`), refuse);
      }
      case 'brush-value':
        return runOperation('brush.update', { [intent.key]: intent.value }, done, refuse);
      case 'color':
        return runOperation('color.set', { color: intent.hex }, () => {
          ui.rememberColor(intent.hex);
          return done();
        }, refuse);
      case 'colors':
        return intent.action === 'pick'
          ? runOperation('color.armPicker', undefined, () => done('Touch the canvas to pick a color'), refuse)
          : runOperation(intent.action === 'swap' ? 'color.swap' : 'color.reset', undefined, done, refuse);
      case 'layer':
        return runLayer(intent, done, refuse);
      case 'layer-flag': {
        const layer = layerAt(intent.layer);
        if (!layer) {
          return refuse(missingLayer(intent.layer));
        }

        if (intent.flag === 'clipping' && engine.state().layers[0]?.id === layer.id) {
          return refuse('The bottom layer cannot clip to a layer below it.');
        }

        const value = intent.value ?? !layer[intent.flag];
        return runLayerAction({ type: 'update', id: layer.id, patch: { [intent.flag]: value } },
          () => done(describeIntent({ ...intent, value }, options.context())), refuse);
      }
      case 'layer-opacity': {
        const layer = layerAt(intent.layer);
        if (!layer) {
          return refuse(missingLayer(intent.layer));
        }

        return runLayerAction({ type: 'update', id: layer.id, patch: { opacity: intent.value } }, done, refuse);
      }
      case 'layer-blend':
      case 'layer-rename': {
        const layer = layerAt(intent.layer);
        if (!layer) {
          return refuse(missingLayer(intent.layer));
        }

        const patch = intent.type === 'layer-blend' ? { blend: intent.blend } : { name: intent.name };
        return runLayerAction({ type: 'update', id: layer.id, patch }, done, refuse);
      }
      case 'selection':
        return runSelection(intent.action, done, refuse);
      case 'feather':
        if (!latest(selection.selected)) {
          return refuse('Nothing is selected.');
        }

        return runOperation('selection.feather', { radius: intent.px }, done, refuse);
      case 'zoom':
        return runOperation('camera.zoomBy', { factor: intent.percent / 100 / camera.current().zoom }, done, refuse);
      case 'zoom-by': {
        const percent = Math.round(clamp(camera.current().zoom * intent.factor, 0.05, 32) * 100);
        return runOperation('camera.zoomBy', { factor: intent.factor }, () => done(`Zoom ${percent}%`), refuse);
      }
      case 'rotate': {
        const view = camera.current();
        const angle = intent.relative ? view.angle + toRadians(intent.degrees) : toRadians(intent.degrees);
        return runOperation('camera.navigate', { ...view, angle },
          () => done(intent.relative ? `Rotated to ${Math.round(toDegrees(angle))}°` : undefined), refuse);
      }
      case 'view':
        return runView(intent.action, done, refuse);
      case 'window': {
        if (intent.window !== 'palette') {
          return runOperation('window.open', { id: intent.window }, done, refuse);
        }

        const opening = !session.host.windows.isOpen('palette');
        return runOperation('window.toggle', { id: 'palette' },
          () => done(opening ? 'Mixing palette' : 'Mixing palette closed'), refuse);
      }
      case 'symmetry':
        return runSymmetry(intent.mode, intent.segments, done, refuse);
      case 'quickshape': {
        if (intent.delay !== undefined) {
          return runOperation('quickShape.configure', { enabled: true, delay: intent.delay }, done, refuse);
        }

        const enabled = intent.enabled ?? !latest(session.tools.quickShape.settings).enabled;
        return runOperation('quickShape.configure', { enabled },
          () => done(enabled ? 'QuickShape on · hold the pen at the end of a stroke' : 'QuickShape off'), refuse);
      }
      case 'history': {
        return runHistory(intent.action, intent.count, done, refuse);
      }
      case 'file':
        if (intent.action === 'open' || intent.action === 'insert') {
          ui.pickFile(intent.action);
        } else if (intent.action === 'abr') {
          ui.openAbr();
        } else {
          return runOperation(documentOperations[intent.action].id, undefined, done, refuse);
        }

        return done();
      case 'mixer':
        if (!latest(mixer.available)) {
          return refuse('Choose a Mixer Brush preset first.');
        }

        if (intent.action === 'pick') {
          return runOperation('mixer.pick', undefined, () => done('Touch the canvas to load paint'), refuse);
        }

        return runOperation('mixer.command', { action: intent.action }, done, refuse);
      case 'app':
        if (intent.action === 'help') {
          ui.showHelp();
        } else if (intent.action === 'playground') {
          if (!ui.playground) {
            return refuse('There is no playground to return to.');
          }

          location.href = ui.playground;
        } else {
          ui.setHand(intent.action === 'hand-left' ? 'left' : 'right');
        }

        return done();
    }
  }

  function runLayer(
    intent: Extract<Intent, { type: 'layer' }>,
    done: (message?: string) => Outcome,
    refuse: (message: string) => Outcome
  ): Outcome | Promise<Outcome> {
    if (intent.action === 'add') {
      return runLayerAction({ type: 'add' }, done, refuse);
    }

    const layer = layerAt(intent.layer);
    if (!layer) {
      return refuse(missingLayer(intent.layer));
    }

    const { layers } = engine.state();
    const index = layers.findIndex((candidate) => candidate.id === layer.id);
    switch (intent.action) {
      case 'select':
        return runLayerAction({ type: 'select', id: layer.id }, () => done(`Layer ${layer.name}`), refuse);
      case 'delete':
        if (layers.length < 2) {
          return refuse('The last layer cannot be deleted.');
        }

        return runLayerAction({ type: 'delete', id: layer.id }, done, refuse);
      case 'duplicate':
        return runLayerAction({ type: 'duplicate', id: layer.id }, done, refuse);
      case 'merge-down': {
        const below = layers[index - 1];
        if (!below || !layer.visible || !below.visible) {
          return refuse(below ? 'Both layers must be visible to merge.' : 'There is no layer below to merge into.');
        }

        return runLayerAction({ type: 'merge-down', id: layer.id }, done, refuse);
      }
      case 'up':
      case 'down': {
        const top = index === layers.length - 1;
        if ((intent.action === 'up' && top) || (intent.action === 'down' && index === 0)) {
          return refuse(`${layer.name} is already at the ${intent.action === 'up' ? 'top' : 'bottom'}.`);
        }

        const direction = intent.action === 'up' ? 1 : -1;
        return runLayerAction({ type: 'move', id: layer.id, direction }, done, refuse);
      }
    }
  }

  /** Waits for the layer operation so a stale target or an engine rejection reaches the palette. */
  function runLayerAction(
    action: LayerAction, done: (message?: string) => Outcome, refuse: (message: string) => Outcome
  ) {
    return runOperation(documentOperations.layer.id, action, done, refuse);
  }

  /** Preserves synchronous execution for commands that need the current browser gesture. */
  function runOperation(
    id: string, params: unknown, done: (message?: string) => Outcome, refuse: (message: string) => Outcome
  ): Outcome | Promise<Outcome> {
    const result = dispatch(id, params);
    return result instanceof Promise ? result.then(describe) : describe(result);

    function describe(outcome: OperationOutcome): Outcome {
      if (operationFailed(outcome)) {
        return { ...refuse(outcome.reason), operations: [outcome] };
      }

      const reason = outcome.status === 'committed' ? undefined
        : outcome.status === 'accepted' ? `Unconfirmed: ${outcome.reason}` : outcome.reason;
      return { ...done(reason), operations: [outcome] };
    }
  }

  function runSelection(
    action: Extract<Intent, { type: 'selection' }>['action'],
    done: (message?: string) => Outcome,
    refuse: (message: string) => Outcome
  ): Outcome | Promise<Outcome> {
    switch (action) {
      case 'all':
        return runOperation('selection.selectAll', undefined, done, refuse);
      case 'none':
        return runOperation('selection.deselect', undefined, done, refuse);
      case 'invert':
        return runOperation('selection.invert', undefined, done, refuse);
      case 'paste':
        if (!latest(selection.hasClipboard)) {
          return refuse('Nothing has been copied.');
        }

        return runOperation(documentOperations.selectionPixels.id, { action }, done, refuse);
      default:
        if (!latest(selection.selected)) {
          return refuse('Nothing is selected.');
        }

        return action === 'fill'
          ? runOperation('selection.fill', undefined, done, refuse)
          : runOperation(documentOperations.selectionPixels.id, { action }, done, refuse);
    }
  }

  function runView(
    action: Extract<Intent, { type: 'view' }>['action'],
    done: (message?: string) => Outcome,
    refuse: (message: string) => Outcome
  ): Outcome | Promise<Outcome> {
    switch (action) {
      case 'reset':
        return runOperation('camera.reset', undefined, done, refuse);
      case 'mirror': {
        const mirrored = !camera.current().mirrored;
        return runOperation('camera.toggleMirror', undefined, () => done(mirrored ? 'View mirrored' : 'View not mirrored'), refuse);
      }
      case 'fullscreen':
        if (!session.host.fullscreen.shown) {
          return refuse('Paint always runs full screen in the app.');
        }

        if (!document.fullscreenEnabled) {
          return refuse('Full screen is unavailable in this browser.');
        }

        return runOperation('view.toggleFullscreen', undefined,
          () => done(latest(session.host.fullscreen.isActive) ? 'Full screen off' : 'Full screen'), refuse);
      case 'pixel-grid': {
        const pixelGrid = !viewOptions.settings().pixelGrid;
        return runOperation('view.configure', { pixelGrid }, () => done(pixelGrid ? 'Pixel grid on' : 'Pixel grid off'), refuse);
      }
    }
  }

  function runSymmetry(
    mode: PaintSymmetry['mode'],
    segments: number | undefined,
    done: (message?: string) => Outcome,
    refuse: (message: string) => Outcome
  ): Outcome | Promise<Outcome> {
    const current = latest(symmetry.symmetry);
    // A guide turned on starts at the center of the view.
    const center = current.mode === 'off' ? { x: camera.current().x, y: camera.current().y } : {};
    if (!session.document.canUpdateSymmetry()) {
      return refuse('Symmetry can change once the drawing is ready.');
    }

    return runOperation('symmetry.configure', { ...current, ...center, mode, ...(segments === undefined ? {} : { segments }) },
      () => mode !== 'off' && !latest(session.tools.supportsSymmetry)
        ? done(`${describeIntent({ type: 'symmetry', mode, segments }, options.context())} · not for this brush`)
        : done(), refuse);
  }

  /** Stops at the first operation that did not commit a history step. */
  async function runHistory(
    action: 'undo' | 'redo', count: number, done: (message?: string) => Outcome, refuse: (message: string) => Outcome
  ) {
    const operations: OperationOutcome[] = [];
    for (let step = 0; step < count; step++) {
      const outcome = await dispatch(documentOperations[action].id);
      operations.push(outcome);
      if (outcome.status === 'committed') {
        continue;
      }

      if (outcome.status === 'rolled-back' && outcome.canceledModal) {
        return { ...done(outcome.reason), operations };
      }

      if (outcome.status === 'accepted') {
        return { ...done(`${documentOperations[action].label} unconfirmed: ${outcome.reason}`), operations };
      }

      if (outcome.status === 'noop' && step > 0) {
        return { ...done(`${action === 'undo' ? 'Undid' : 'Redid'} ${step} ${step === 1 ? 'step' : 'steps'}. ${outcome.reason}`), operations };
      }

      return { ...refuse(outcome.reason), operations };
    }

    return { ...done(), operations };
  }

  /** The layer with number `index` from 1 at the bottom, or the active layer. */
  function layerAt(index: number | undefined) {
    const state = latest(engine.state);
    return index === undefined ? state.layers.find((layer) => layer.id === state.activeId) : state.layers[index - 1];
  }
}

/**
 * The drawing as the parser and the palette see it, from `session`: the presets, the layers bottom first with their
 * details, the active layer and whether the Mixer Brush is in use. `playground` tells whether there is a playground
 * page to return to. Must be created within a Solid owner.
 */
export function createPaletteContext(session: PaintSession, playground: boolean) {
  const { engine } = session.document;
  const { library, mixer } = session.tools;
  return createMemo((): PaletteContext => {
    const { layers, activeId } = engine.state();
    return {
      presets: library.presets().map(({ id, name }) => ({ id, name })),
      layers: layers.map(({ name }) => ({ name })),
      layerDetails: layers.map(({ visible, opacity, blend }) => ({ visible, opacity, blend })),
      activeLayer: layers.findIndex((layer) => layer.id === activeId) + 1,
      mixer: mixer.available(),
      playground
    };
  });
}

/**
 * One line for what a command did: the first failure, or what every intent did; a spoken command starts with what was
 * `heard`.
 */
export function summarize(outcomes: readonly Outcome[], heard?: string): Outcome {
  const failed = outcomes.find((outcome) => !outcome.ok);
  const message = (failed ? [failed] : outcomes).map((outcome) => outcome.message).join(' · ');
  return { ok: !failed, message: heard ? `“${heard}” → ${message}` : message };
}

function missingLayer(index: number | undefined) {
  return index === undefined ? 'There is no active layer.' : `There is no layer ${index}.`;
}

function toRadians(degrees: number) {
  return (degrees * Math.PI) / 180;
}

function toDegrees(radians: number) {
  const degrees = ((((radians * 180) / Math.PI + 180) % 360) + 360) % 360;
  return degrees - 180;
}
