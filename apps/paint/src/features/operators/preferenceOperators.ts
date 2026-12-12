import { z } from 'zod';
import type { createDeveloperSettings } from '../developer';
import type { createPressureCalibration } from '../pressure-calibration';
import { propertyOperations } from '../properties';
import type { createViewOptions } from '../view-options';
import { defineLocalOperator, type AnyOperator } from './defineOperator';

/** Dependencies of the preference commands, shared by editor and catalogue hosts. */
export type PreferenceOperatorContext = {
  /** The full screen toggle's button (`createFullscreenToggle` in the session) and whether it belongs in the UI. */
  fullscreen: { shown: boolean; props: { readonly disabled: boolean; onClick: () => void } };
  /** The session's floating windows (`createSessionWindows`). */
  windows: Record<'open' | 'close' | 'toggle', (id: z.infer<typeof sessionWindowSchema>) => void>;
  pressureCalibration: Pick<ReturnType<typeof createPressureCalibration>, 'calibration' | 'save' | 'reset'>;
  developer: ReturnType<typeof createDeveloperSettings>;
  viewOptions: Pick<ReturnType<typeof createViewOptions>, 'update'>;
};

/** Session floating window identifiers accepted by `window.*` operators. */
export const sessionWindowSchema = z.enum(['palette', 'pen', 'pressure', 'local-undo']);

/** Developer face rendering modes accepted by `developer.setFaceMode`. */
export const faceModeSchema = z.enum(['dom', 'gpu-canvas', 'gpu-overlay']);

/** Defines the preference commands in registry order. */
export function createPreferenceOperators(): readonly AnyOperator<PreferenceOperatorContext>[] {
  const localOperator = defineLocalOperator<PreferenceOperatorContext>();

  return [
    // Windows
    localOperator({
      id: 'window.toggle',
      label: 'Toggle window',
      category: 'window',
      description: 'Opens or closes a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.toggle(id)
    }),
    localOperator({
      id: 'window.open',
      label: 'Open window',
      category: 'window',
      description: 'Opens a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.open(id)
    }),
    localOperator({
      id: 'window.close',
      label: 'Close window',
      category: 'window',
      description: 'Closes a floating session window.',
      params: z.object({ id: sessionWindowSchema }),
      run: (s, { id }) => s.windows.close(id)
    }),

    // View
    localOperator({
      id: 'view.configure',
      label: 'Configure pixel display',
      description: 'Sets pixel smoothing or the pixel grid for the canvas view.',
      scope: 'view',
      params: z.object({ smoothPixels: z.boolean(), pixelGrid: z.boolean() }).partial(),
      run: (s, patch) => s.viewOptions.update(patch)
    }),
    localOperator({
      id: 'view.toggleFullscreen',
      scope: 'view',
      modal: 'view',
      label: 'Full screen',
      category: 'view',
      description: 'Enters or exits browser full-screen mode.',
      when: (s) => s.fullscreen.shown && !s.fullscreen.props.disabled,
      run: (s) => s.fullscreen.props.onClick()
    }),

    // Pen
    localOperator({
      ...propertyOperations.pressureCurve,
      run: (s, { curve }) => s.pressureCalibration.save(curve)
    }),
    localOperator({
      id: 'pen.resetCurve',
      label: 'Reset pen pressure curve',
      category: 'pen',
      description: 'Resets the device’s pen pressure curve to linear (uncalibrated).',
      when: (s) => !!s.pressureCalibration.calibration(),
      run: (s) => s.pressureCalibration.reset()
    }),

    // Developer
    localOperator({
      id: 'developer.toggleDebug',
      scope: 'view',
      modal: 'view',
      label: 'Toggle wireframe debug',
      category: 'developer',
      description: 'Toggles the canvas tile/page wireframe and palm rejection debug overlay.',
      run: (s) => { s.developer.setDebug(!s.developer.debug()); }
    }),
    localOperator({
      id: 'developer.toggleLiveTail',
      scope: 'view',
      modal: 'view',
      label: 'Toggle live tail',
      category: 'developer',
      description: 'Toggles the disposable stroke tail preview between the last sample and the pen.',
      run: (s) => { s.developer.setLiveTail(!s.developer.liveTail()); }
    }),
    localOperator({
      id: 'developer.toggleAdaptiveQuality',
      scope: 'view',
      modal: 'view',
      label: 'Toggle adaptive quality',
      category: 'developer',
      description: 'Toggles adaptive brush level-of-detail rendering.',
      run: (s) => { s.developer.setAdaptiveQuality(!s.developer.adaptiveQuality()); }
    }),
    localOperator({
      id: 'developer.togglePenCursor',
      scope: 'view',
      modal: 'view',
      label: 'Toggle pen cursor',
      category: 'developer',
      description: 'Toggles keeping the pen cursor visible while drawing.',
      run: (s) => { s.developer.setShowPenCursor(!s.developer.showPenCursor()); }
    }),
    localOperator({
      id: 'developer.togglePredictStrokes',
      scope: 'view',
      modal: 'view',
      label: 'Toggle stroke prediction',
      category: 'developer',
      description: 'Toggles drawing predicted pen samples ahead of the stroke.',
      run: (s) => s.developer.setPredictStrokes(!s.developer.predictStrokes())
    }),
    localOperator({
      id: 'developer.toggleInkTrail',
      scope: 'view',
      modal: 'view',
      label: 'Toggle ink trail',
      category: 'developer',
      description: 'Toggles the browser compositor ink trail between engine frames.',
      run: (s) => s.developer.setInkTrail(!s.developer.inkTrail())
    }),
    localOperator({
      id: 'developer.toggleWarmGpu',
      scope: 'view',
      modal: 'view',
      label: 'Toggle GPU hover warm-up',
      category: 'developer',
      description: 'Toggles keeping the GPU clock warm while the pen hovers.',
      run: (s) => s.developer.setWarmGpu(!s.developer.warmGpu())
    }),
    localOperator({
      id: 'developer.togglePerformanceMonitor',
      scope: 'view',
      modal: 'view',
      label: 'Toggle performance monitor',
      category: 'developer',
      description: 'Toggles the frame-cost monitor overlay.',
      run: (s) => { s.developer.setPerformanceMonitor(!s.developer.performanceMonitor()); }
    }),
    localOperator({
      id: 'developer.setFaceMode',
      label: 'Set LEGO face mode',
      category: 'developer',
      description: 'Selects how LEGO part faces render (`dom`, `gpu-canvas`, or `gpu-overlay`).',
      params: z.object({ mode: faceModeSchema }),
      run: (s, { mode }) => s.developer.setFaceMode(mode)
    })
  ];
}
