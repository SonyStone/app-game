import type { BrushResource } from '@app-game/abr-paint/resources';
import { abortedError } from '@app-game/solid-gpu/errors';
import { err, ok, type Result } from 'neverthrow';
import { getOwner, isDisposed } from 'solid-js';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import type { BrushPreset } from './brushPresets';

/**
 * Keeps the images of chosen presets resident in the drawing engine. A preset with images becomes active only after
 * they have been read and the engine has acknowledged all of them; a failed read or upload keeps the previous brush.
 * `restore` uploads the images of the presets in use to a replacement engine before input resumes; other presets'
 * images are not read. A preset in use whose images cannot be read is reported through `onUnavailable` and skipped,
 * so that missing brush images never keep the engine paused.
 *
 * The upload of a chosen preset is an asynchronous result: it selects its preset only while it is still the latest choice
 * for its slot, so a preset chosen at once (one without images) while another one's images upload stays chosen; an
 * upload overtaken so ends aborted whether it succeeded or failed. What else its selection changes, the active tool for
 * one, is `select`'s to merge with what was written while the images uploaded: see `dispatch`.
 *
 * Must be created within a Solid owner; uploads finishing after disposal or after a later choice for their slot resolve
 * as aborted.
 */
export function createPresetUploads<Slot extends string, Dispatched = never>(options: {
  /** Reads a preset's images; see `BrushLibrary.resources`. */
  resources: (preset: BrushPreset) => Promise<Result<BrushResource[], PaintError>>;
  /** Makes all of a preset's images resident in the engine at once; see `PaintEngine.putResources`. */
  upload: (resources: readonly BrushResource[]) => Promise<Result<void, PaintError>>;
  /** Whether the brush may change now: the engine is ready and no stroke, selection edit or brush command runs. */
  canChange: () => boolean;
  /**
   * Marks a choice whose images upload as dispatched now, for `select` to merge its result against what was written
   * since, as the brush tools' `writes.dispatch` does. Default: no mark.
   */
  dispatch?: () => Dispatched;
  /**
   * Activates a preset whose resources are resident: at once, or, with `dispatched`, the mark `dispatch` gave its
   * choice, once its images uploaded.
   */
  select: (id: string, slot: Slot, dispatched?: Dispatched) => void;
  /** Presets in use by any tool, after `loaded` resolves. */
  inUse: () => readonly BrushPreset[];
  /** A preset in use could not be restored because its images are missing; its tools should stop using it. */
  onUnavailable: (preset: BrushPreset, error: PaintError) => void;
  /** Resolves when the presets in use are known: the library and the stored tool state have loaded. */
  loaded: Promise<unknown>;
}) {
  const owner = getOwner();
  const uploads = createTransactionalStore({ working: false }, { shallow: true });
  /** Counts the choices made; each slot's latest choice is the one whose upload may still select its preset. */
  let choices = 0;
  const latestChoice = new Map<Slot, number>();
  let settled = false;
  void options.loaded.then(() => {
    settled = true;
  });

  return {
    /** A preset's images are being read or uploaded. */
    busy: () => uploads.state.working,
    /**
     * Like `busy`, including uploads started earlier in the current event, for synchronous guards; inside tracking scopes
     * it subscribes and returns the published state, as `busy` does (see `TransactionalStore.read`).
     */
    isBusy: () => uploads.read((s) => s.working),
    choose,
    /**
     * Uploads the images of the presets in use to a replacement engine. Returns `undefined` when the presets in use are
     * known and have no images, so a new engine becomes ready immediately.
     */
    restore(): Promise<Result<void, PaintError>> | undefined {
      if (settled && options.inUse().every((preset) => !preset.unavailable && preset.resourceIds.length === 0)) {
        return undefined;
      }

      return options.loaded.then(async () => {
        const resources = await resourcesInUse();
        if (resources.length === 0) {
          return ok();
        }

        const uploaded = await options.upload(resources);
        return uploaded.mapErr((error) => brushError('restore', error.message, error));
      });
    }
  };

  /**
   * Uploads a preset's resources, if any, and then makes `slot` use it, unless another preset was chosen for `slot`
   * meanwhile (`aborted`, even when the upload failed). Returns a retryable `busy` error, changing nothing, while another upload, stroke, selection
   * edit or brush command is running.
   */
  async function choose(preset: BrushPreset, slot: Slot): Promise<Result<void, PaintError>> {
    if (preset.unavailable) {
      return err(brushError('invalid-preset', preset.unavailable));
    }
    if (preset.resourceIds.length === 0) {
      latestChoice.set(slot, ++choices);
      options.select(preset.id, slot);
      return ok();
    }

    if (!options.canChange() || !startWorking()) {
      return err(engineError('busy', 'Wait for Paint to finish the current operation.'));
    }

    const choice = ++choices;
    latestChoice.set(slot, choice);
    const dispatched = options.dispatch?.();
    const resources = await options.resources(preset);
    const uploaded = resources.isOk() ? await options.upload(resources.value) : err(resources.error);
    if (isDisposed(owner!)) {
      return err(abortedError());
    }

    uploads.transact((draft) => {
      draft.working = false;
    });
    // Overtaken first: a later choice for the slot makes this one's outcome, a failure included, nobody's business.
    if (latestChoice.get(slot) !== choice) {
      return err(abortedError());
    }

    if (uploaded.isErr()) {
      return uploaded;
    }

    if (options.dispatch) {
      options.select(preset.id, slot, dispatched);
    } else {
      options.select(preset.id, slot);
    }

    return ok();
  }

  /** Marks an upload as running unless one already runs, this event's included; returns whether it did. */
  function startWorking() {
    return uploads.transact((draft) => {
      if (draft.working) {
        return false;
      }

      draft.working = true;
      return true;
    });
  }

  /** Images of the presets in use that can be read, each once. */
  async function resourcesInUse(): Promise<BrushResource[]> {
    const resources = new Map<string, BrushResource>();
    for (const preset of options.inUse()) {
      const read = await options.resources(preset);
      if (read.isErr()) {
        options.onUnavailable(preset, read.error);
        continue;
      }

      read.value.forEach((resource) => resources.set(resource.id, resource));
    }

    return [...resources.values()];
  }
}
