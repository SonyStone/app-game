import type { Point } from '@app-game/paint-core/camera';
import { symmetryFeature } from '@app-game/paint-core/composition/symmetryFeature';
import type { PaintCommand } from '@app-game/paint-core/protocol';
import { defaultPaintSymmetry, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import { createSignal, latest, type Accessor } from 'solid-js';

/**
 * The UI half of the paint symmetry feature: guides and mirrored stroke copies, whose engine half is `symmetryFeature`
 * in the drawing engine's recipe. It resets to the symmetry of a document the engine loads. Must be created within
 * a Solid owner.
 */
export function createSymmetry(options: {
  /** Feature data of the loaded document; without symmetry data the current settings stay. */
  restored: Accessor<Readonly<Record<string, unknown>> | undefined>;
  /** Whether document commands are accepted. */
  canUpdate: Accessor<boolean>;
  send: (command: Extract<PaintCommand, { type: 'feature' }>) => void;
}) {
  const [symmetry, setSymmetry] = createSignal<PaintSymmetry>(
    (previous) => symmetryFeature.read(options.restored()) ?? previous ?? defaultPaintSymmetry()
  );
  let lastEnabledMode: Exclude<PaintSymmetry['mode'], 'off'> = 'vertical';

  return {
    symmetry,
    update,
    setMode,
    /** Enables the last active mode at the view center, or turns the current mode off. */
    toggle(viewCenter: Point): boolean {
      return setMode(latest(symmetry).mode === 'off' ? lastEnabledMode : 'off', viewCenter);
    }
  };

  /** Changes modes, centering on enable and adapting the segment count to Mandala's supported range. */
  function setMode(mode: PaintSymmetry['mode'], viewCenter: Point): boolean {
    const current = latest(symmetry);
    const center = current.mode === 'off' && mode !== 'off' ? viewCenter : current;
    return update({
      ...current,
      x: center.x,
      y: center.y,
      mode,
      segments: mode === 'mandala' ? Math.max(3, Math.min(10, current.segments)) : current.segments
    });
  }

  /**
   * Validates and saves settings with the document without creating an undo step. Returns false when document
   * commands are suspended, leaving the guide and last enabled mode alone.
   */
  function update(settings: PaintSymmetry): boolean {
    if (!latest(options.canUpdate)) {
      return false;
    }

    const command = symmetryFeature.command(settings);
    const enabledMode = command.command.mode === 'off' ? latest(symmetry).mode : command.command.mode;
    if (enabledMode !== 'off') {
      lastEnabledMode = enabledMode;
    }

    setSymmetry(command.command);
    options.send(command);
    return true;
  }
}
