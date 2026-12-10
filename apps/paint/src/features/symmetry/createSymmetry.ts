import type { Point } from '@app-game/paint-core/camera';
import { symmetryFeature } from '@app-game/paint-core/composition/symmetryFeature';
import { defaultPaintSymmetry, type PaintSymmetry } from '@app-game/paint-core/symmetry';
import type { Accessor } from 'solid-js';
import { createDocumentFeatureValue, type SendFeature } from '../../shared/createDocumentFeatureValue';

/**
 * The UI half of the paint symmetry feature: guides and mirrored stroke copies, whose engine half is `symmetryFeature`
 * in the drawing engine's recipe. It resets to the symmetry of a document the engine loads. Must be created within
 * a Solid owner.
 */
export function createSymmetry(options: {
  /** Current document features; older documents without symmetry use the default settings. */
  features: Accessor<Readonly<Record<string, unknown>> | undefined>;
  /** Whether document commands are accepted. */
  canUpdate: Accessor<boolean>;
  send: SendFeature;
}) {
  const { value: symmetry, write } = createDocumentFeatureValue(
    options.features, symmetryFeature, defaultPaintSymmetry()
  );
  let lastEnabledMode: Exclude<PaintSymmetry['mode'], 'off'> = 'vertical';

  return {
    symmetry,
    update,
    setMode,
    /** Enables the remembered mode at the view center, or remembers the current mode and turns it off. */
    toggle(viewCenter: Point, send?: typeof options.send): boolean {
      const mode = symmetry().mode;
      if (mode !== 'off' && options.canUpdate()) {
        lastEnabledMode = mode;
      }

      return setMode(mode === 'off' ? lastEnabledMode : 'off', viewCenter, send);
    }
  };

  /** Changes modes, recenters when currently off, and remembers accepted non-off selections. */
  function setMode(mode: PaintSymmetry['mode'], viewCenter: Point, send?: typeof options.send): boolean {
    const current = symmetry();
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
    if (!options.canUpdate()) {
      return false;
    }

    write(settings, send);
    return true;
  }
}
