import type { BrushResource } from '@app-game/abr-paint/resources';
import { editable } from '@app-game/paint-core/input';
import { identityPressureCurve, samePressureCurve } from '@app-game/paint-core/pressureCurve';
import { PressureCalibration } from '@app-game/pressure-calibration';
import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, Show, untrack } from 'solid-js';
import { BrushStrokePreview, BrushStudio, DrawingPad, previewPaper } from '../brush-editor';
import { newPresetName } from '../brush-library';
import { PenPressurePane, penPressureStatus } from '../pressure-calibration';
import styles from './BrushStudioDialog.module.css';
import type { BrushStudioSession, createBrushSettingsEditor } from './createBrushSettingsEditor';

/** Studio observations and commands, with a session-owned checkpoint for each baseline. */
type BrushStudioEditor = Pick<ReturnType<typeof createBrushSettingsEditor>, 'view' | 'editError' | 'resources'> & {
  checkpoint: () => string;
  update: (text: string) => Promise<boolean>;
  revert: (checkpoint: string) => void;
  saveAs: (name: string, checkpoint: string) => Promise<boolean>;
};

/**
 * The brush studio (`BrushStudio`) for the session's current brush, as a modal dialog over the whole page: mounting
 * it opens it. The rows show `editor`'s view of the brush's document and send its next text through `update`; an error of the editor or of loading the preset's images shows in a line over the studio. Under the
 * title, the session brush's stroke preview; beside the rows, a `DrawingPad` with the brush a stroke on the drawing
 * gets, its images and the session's pen pressure mapping.
 *
 * The sidebar's Pen group holds the pen's pressure curve, the session's `pressureCalibration`: edits apply to it at
 * once, so strokes on the pad and on the drawing follow them. Its page is the host's `penPane`, or `PenPressurePane`;
 * the pen's raw pressure on the pad shows on the graph and fills its histogram, as the pen draws, for as long as the
 * dialog is open (`session.penPressure`). With `startOnPen` the dialog opens on that page. While `measuring`, the
 * three calibration steps (`PressureCalibration`) run under the page's graph and take their strokes from the drawing
 * pad, which then draws with the pen's raw pressure; the graph's histogram fills with them, and at the end the fitted
 * curve becomes the pen's, appearing on the graph.
 *
 * "Save as new" saves the brush as edited as a new brush (`editor.saveAs`), offering the brush's name with the next
 * free number (`newPresetName`); the studio goes on with the new brush, and the brush it came from goes back to how it
 * was when Cancel would have returned to it. A failure shows in the error line and changes nothing.
 *
 * Cancel returns to the brush and its document as they were when the dialog mounted or, after that, when another
 * preset was chosen, as by "Save as new", or the preset was reset (`editor.checkpoint`), and
 * the pen's curve to what it was when the dialog mounted, and then calls `onClose`, as Done does, which keeps both. Escape closes it too, keeping the changes, unless a control inside used the key,
 * as a menu or a typed number does. While it is open the page behind it is inert, and no key or pointer event in it
 * reaches the page's listeners on the document or the window, so the drawing's shortcuts and gestures stay idle.
 *
 * While `away`, as while the host carries something out of the studio onto the page, the studio slides down and fades
 * out, taking no presses, and comes back as it was once `away` ends; it stays open throughout, keeping its state.
 */
export function BrushStudioDialog(props: {
  session: BrushStudioSession;
  editor: BrushStudioEditor;
  /** The host's rows for number settings; see `BrushStudio`. */
  hostRow?: Parameters<typeof BrushStudio>[0]['hostRow'];
  /** A line of the host's under each category's title; see `BrushStudio`. */
  paneHint?: JSX.Element;
  /** The host's page for the pen's pressure curve, in place of `PenPressurePane`. */
  penPane?: JSX.Element;
  /** Whether the dialog opens on the pen's page; read once, when mounted. */
  startOnPen?: boolean;
  /** The category the studio opens on and the report of each one opened; see `BrushStudio`. */
  startCategory?: string;
  onCategory?: (id: string) => void;
  /**
   * Whether the pen's page runs the calibration steps; the dialog keeps this itself without it. A host whose own page
   * starts measuring passes it with `onMeasuring`.
   */
  measuring?: boolean;
  /** Receives whether to measure: true from the page's Measure, false when the steps end or are cancelled. */
  onMeasuring?: (measuring: boolean) => void;
  /** Whether the studio is out of the way, showing the page under it; false by default. */
  away?: boolean;
  /** Called by Done, by Cancel once it has restored the baseline, and by Escape; the caller then unmounts the dialog. */
  onClose: () => void;
  /** Added to the dialog's class, so a host can map its theme to the editor's colors (`--surface`, `--ink`, ...). */
  class?: string;
  /** Receives the dialog element, as for a host that listens to presses on it. */
  ref?: (element: HTMLDialogElement) => void;
}) {
  const { session, editor } = props;
  const { brush, library, tools, pressureCalibration, penPressure } = session;
  /** The pen's curve when the dialog opened, which Cancel restores. */
  const penBaseline = untrack(() => pressureCalibration.calibration()?.curve);
  const [ownMeasuring, setOwnMeasuring] = createSignal(false);
  const measuring = () => props.measuring ?? ownMeasuring();
  const setMeasuring = (on: boolean) => (props.onMeasuring ?? setOwnMeasuring)(on);
  const [padSurface, setPadSurface] = createSignal<HTMLElement>();
  penPressure.watch(padSurface);
  const preset = createMemo(() => tools.preset());
  /**
   * What the studio edits, as its title: the preset's name, or while the eraser erases with the brush, the eraser
   * and the brush preset it uses, whose settings the edits change.
   */
  const title = createMemo(() => {
    const name = library.find(preset())?.name;
    return tools.slot() === 'eraser' && tools.erasesWithBrush() ? `Eraser · uses ${name ?? 'the brush'}` : name;
  });
  // The new brush's suggested name must not repeat the name of a user brush not yet listed.
  void library.loadAll();
  const newName = createMemo(() =>
    newPresetName(
      library.find(preset())?.name ?? 'Brush',
      library.presets().map(({ name }) => name)
    )
  );
  // Taken when the dialog opens and again whenever the selection changes (another preset chosen, or this one chosen
  // again or reset); edits of the brush keep it.
  const baseline = createMemo(() => {
    tools.selection();
    return untrack(editor.checkpoint);
  });
  const { images, error: imagesError } = createPresetImages(session, preset);
  const padResources = createMemo(() => [...images(), ...editor.resources()]);
  const error = () => editor.editError() || imagesError();
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  createEffect(dialog, (element) => {
    if (element && !element.open) {
      // Focusable, so a press on a bare part of the studio keeps the focus, and with it the keys, in the dialog.
      element.tabIndex = -1;
      showModal(element);
    }
  });

  return (
    <dialog
      ref={(element) => {
        setDialog(element);
        props.ref?.(element);
      }}
      class={[styles.dialog, props.class]}
      data-away={props.away ? '' : undefined}
      aria-label="Brush studio"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      onKeyDown={(event) => {
        // Escape that cancels a typed number stays in its field.
        if (event.key === 'Escape' && editable(event.target)) {
          event.preventDefault();
        }

        event.stopPropagation();
      }}
      onKeyUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerMove={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onPointerCancel={(event) => event.stopPropagation()}
    >
      <Show when={error()}>
        {(message) => (
          <p class={styles.error} role="alert">
            {message()}
          </p>
        )}
      </Show>
      {/* A brush without a document, as one imported by an older version: say so rather than show nothing. */}
      <Show when={!editor.view()}>
        <div class={styles.unavailable} role="status">
          <p>
            “{library.find(preset())?.name ?? 'This brush'}” was saved by an older version of Paint and has no settings
            to edit yet. It still draws as before. Import it again from its brush file to edit it.
          </p>
          <button type="button" onClick={() => props.onClose()}>
            Done
          </button>
        </div>
      </Show>
      <Show when={editor.view()}>
        {(view) => (
          <BrushStudio
            brush={view()}
            name={title()}
            hostRow={props.hostRow}
            paneHint={props.paneHint}
            onChange={(text) => void editor.update(text)}
            onDone={() => props.onClose()}
            onCancel={() => {
              editor.revert(baseline());
              restorePen();
            }}
            onSaveAs={(name) => editor.saveAs(name, baseline())}
            newName={newName()}
            preview={<SessionStrokePreview session={session} editor={editor} height={96} />}
            penStatus={penPressureStatus(pressureCalibration.calibration()?.curve)}
            startOnPen={props.startOnPen}
            startCategory={props.startCategory}
            onCategory={props.onCategory}
            penPane={
              <>
                {props.penPane ?? (
                  <PenPressurePane
                    curve={pressureCalibration.curve()}
                    measured={penPressure.measured()}
                    marker={penPressure.marker()}
                    calibrated={!!pressureCalibration.calibration()}
                    onChange={pressureCalibration.save}
                    onMeasure={() => setMeasuring(true)}
                    onReset={pressureCalibration.reset}
                  />
                )}
                <Show when={measuring()}>
                  <div class={styles.measure} data-pen-measure>
                    <PressureCalibration
                      saved={undefined}
                      surface={padSurface()}
                      histogram={false}
                      onSave={pressureCalibration.save}
                      onReset={pressureCalibration.reset}
                      onCancel={() => setMeasuring(false)}
                      onMeasured={(curve) => {
                        // The pad's strokes are already in the graph's histogram (`penPressure` watches the pad).
                        pressureCalibration.save(curve);
                        setMeasuring(false);
                      }}
                    />
                  </div>
                </Show>
              </>
            }
            pad={
              <div ref={setPadSurface} class={styles.padSurface}>
                <DrawingPad
                  brush={brush()}
                  resources={padResources()}
                  mapPressure={measuring() ? undefined : pressureCalibration.mapPressure}
                />
              </div>
            }
          />
        )}
      </Show>
    </dialog>
  );

  /** Puts the pen's curve back as it was when the dialog opened: that curve, or none. */
  function restorePen() {
    const current = pressureCalibration.calibration()?.curve;
    if (!penBaseline) {
      if (current) {
        pressureCalibration.reset();
      }

      return;
    }

    if (!samePressureCurve(penBaseline, current ?? identityPressureCurve)) {
      pressureCalibration.save(penBaseline);
    }
  }
}

/**
 * The stroke preview of a brush editor for the session's current brush, `height` CSS pixels high, on white paper as
 * a new drawing's, or dark paper for a color too light to show on white (`previewPaper`): Paint's stroke with the
 * chosen preset's saved images and the images of `editor`'s latest ABR edit, its pressures through the pen's
 * pressure curve, so editing the curve changes the sample too.
 */
export function SessionStrokePreview(props: {
  session: Pick<BrushStudioSession, 'brush' | 'pressureCalibration' | 'library' | 'tools'>;
  editor: Pick<BrushStudioEditor, 'resources'>;
  height: number;
}) {
  const { session, editor } = props;

  return (
    <BrushStrokePreview
      brush={session.brush()}
      background={previewPaper(session.brush().color)}
      pressureCurve={session.pressureCalibration.calibration()?.curve}
      height={props.height}
      resources={async () => {
        const preset = session.library.find(session.tools.preset());
        if (!preset) {
          return [];
        }

        const result = await session.library.resources(preset);
        if (result.isErr()) {
          throw result.error;
        }

        return [...result.value, ...untrack(editor.resources)];
      }}
    />
  );
}

/**
 * The saved images of the chosen preset (`preset`), loaded under the caller's owner and again whenever another preset
 * is chosen; empty until they arrive. A late answer for a preset no longer chosen is dropped. `error` tells why the
 * latest load failed, or is empty.
 */
function createPresetImages(session: Pick<BrushStudioSession, 'library'>, preset: () => string) {
  const [loaded, setLoaded] = createSignal<{ preset: string; resources: readonly BrushResource[] }>();
  const [error, setError] = createSignal('');
  createEffect(preset, (id) => {
    const chosen = session.library.find(id);
    if (!chosen) {
      return;
    }

    let current = true;
    void session.library.resources(chosen).then((result) => {
      if (!current) {
        return;
      }

      result.match(
        (resources) => {
          setError('');
          setLoaded({ preset: chosen.id, resources });
        },
        (failure) => setError(failure.message)
      );
    });
    return () => {
      current = false;
    };
  });

  return {
    images: (): readonly BrushResource[] => {
      const images = loaded();
      return images?.preset === preset() ? images.resources : [];
    },
    error
  };
}

/** Opens `element` as a modal dialog, or merely open where the environment has no modal dialogs, as jsdom. */
function showModal(element: HTMLDialogElement) {
  if (typeof element.showModal === 'function') {
    element.showModal();
  } else {
    element.setAttribute('open', '');
  }
}
