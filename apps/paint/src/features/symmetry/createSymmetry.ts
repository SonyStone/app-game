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
    /** Enables the remembered mode at the view center, or remembers the current mode and turns it off. */
    toggle(viewCenter: Point, send?: typeof options.send): boolean {
      const mode = latest(symmetry).mode;
      if (mode !== 'off' && latest(options.canUpdate)) {
        lastEnabledMode = mode;
      }

      return setMode(mode === 'off' ? lastEnabledMode : 'off', viewCenter, send);
    }
  };

  /** Changes modes, recenters when currently off, and remembers accepted non-off selections. */
  function setMode(mode: PaintSymmetry['mode'], viewCenter: Point, send?: typeof options.send): boolean {
    const current = latest(symmetry);
    const center = current.mode === 'off' ? viewCenter : current;
    const accepted = update({
      ...current,
      x: center.x,
      y: center.y,
      mode,
      segments: mode === 'mandala' ? Math.max(3, Math.min(10, current.segments)) : current.segments
    }, send);

    if (accepted && mode !== 'off') {
      lastEnabledMode = mode;
    }

    return accepted;
  }

  /**
   * Validates and saves settings with the document without creating an undo step. Returns false when document
   * commands are suspended. Only mode selection and toggling change the remembered mode.
   */
  function update(settings: PaintSymmetry, send = options.send): boolean {
    if (!latest(options.canUpdate)) {
      return false;
    }

    const command = symmetryFeature.command(settings);
    setSymmetry(command.command);
    send(command);
    return true;
  }
}
