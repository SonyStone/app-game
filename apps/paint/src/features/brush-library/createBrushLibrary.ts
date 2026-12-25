import type { BrushResource } from '@app-game/abr-paint/resources';
import { brushSchema, parseDocument } from '@app-game/paint-core/paintbrush/document';
import { err, ok, type Result } from 'neverthrow';
import { createTransactionalStore } from '../../shared/createTransactionalStore';
import { brushError, type PaintError } from '../../shared/errors';
import { syncAbrPreset } from './abrHost';
import { builtInPresets, type BrushPreset } from './brushPresets';
import type { BrushStorage, StoredPreset } from './createBrushStorage';
import { roundFamily, writeSettings } from './documentSettings';
import { legacySampledId, readNativePreset, restoreSampledProjection } from './nativeDocument';
import { linearCoveragePrefix, paintSampledCoverage } from './sampledCoverage';

/**
 * The brush library: built-in presets followed by the user's presets in creation order. Stored presets load lazily:
 * `load` reads one preset, `loadAll` the list, and only legacy conversions read images. `resources` reads a preset's images when it
 * is used, keeping recently used images in memory within `imageBudget`. Changes apply at once and are written to
 * `storage` in the background; images not yet written stay in memory regardless of the budget.
 *
 * Loading a legacy preset converts it once before publishing it. Sampled and prepared ABR presets read their coverage during conversion.
 * A failed sampled conversion keeps the original settings and images and exposes the reason selection failed.
 * Must be created within a Solid owner.
 */
export function createBrushLibrary(options: {
  /** Persists user presets; omitted, presets last until the page closes. */
  storage?: Pick<BrushStorage, 'readPreset' | 'readPresets' | 'readResources' | 'putPreset' | 'deletePreset'> &
    Partial<Pick<BrushStorage, 'putPresets' | 'deletePresets'>>;
  /** Bytes of stored images kept in memory after use. Default 64 MiB. */
  imageBudget?: number;
  onError?: (error: PaintError) => void;
}) {
  // Several commands in one event, such as import and select, must see each other's presets: commands read the
  // staged list, tracking scopes the published one.
  const library = createTransactionalStore<{ known: Readonly<Record<string, StoredPreset>> }>(
    { known: Object.create(null) },
    { shallow: true }
  );
  /** Loaded user presets by id: staged ones for commands, published ones in tracking scopes. */
  const known = () => library.read((s) => s.known);
  /** Presets deleted in this session, so that late reads do not bring them back. */
  const removed = new Set<string>();
  const images = createImageCache(options.imageBudget ?? 64 * 1024 * 1024);
  // Retain legacy image references when a migrated preset is subsequently renamed or saved.
  const sampledOriginals = new Map<string, Pick<BrushPreset, 'settings' | 'resourceIds'>>();
  const migrations = new Map<string, Promise<void>>();
  let importQueue: Promise<unknown> = Promise.resolve();
  let listing: Promise<void> | undefined;
  /** What `presets` answers for the staged and the published presets: every change makes another object of them. */
  const lists = new WeakMap<ReturnType<typeof known>, readonly BrushPreset[]>();

  return {
    /** Built-in presets, then the user's presets loaded so far, in creation order; see `loadAll`. */
    presets(): readonly BrushPreset[] {
      const loaded = known();
      let list = lists.get(loaded);
      if (!list) {
        const user = Object.values(loaded).sort((left, right) => left.created - right.created);
        list = [...builtInPresets, ...user.map(withoutCreated)];
        lists.set(loaded, list);
      }

      return list;
    },
    find,
    /** Loads one preset without its images; `undefined` when it does not exist or was deleted. */
    async load(id: string): Promise<BrushPreset | undefined> {
      const found = find(id);
      if (found || removed.has(id) || !options.storage) {
        return found;
      }

      const stored = await options.storage.readPreset(id);
      if (stored && !removed.has(id) && !Object.hasOwn(known(), id)) {
        await loadStored(stored);
      }

      return find(id);
    },
    loadAll,
    /**
     * The images of `preset`, from memory or storage. Fails with a `storage` error when an image is missing, for
     * example after the browser cleared site data.
     */
    resources,
    /** All coverage referenced by the editable document, including disabled sampler roles. */
    assets: (preset: BrushPreset) => resources(preset, preset.assetIds ?? []),
    add,
    /**
     * Adds a user preset as `add` does, but publishes it only once storage has written it with its images, so a refused
     * write leaves the library as it was. Fails with a `storage` error then; storage reports the cause itself.
     */
    async addStored(
      preset: Omit<BrushPreset, 'id' | 'builtIn'>,
      resources: readonly BrushResource[] = []
    ): Promise<Result<BrushPreset, PaintError>> {
      const added = newPreset(preset);
      if (options.storage && !(await options.storage.putPreset(added, resources))) {
        return err(brushError('storage', `“${preset.name}” could not be saved on this device.`));
      }

      for (const image of resources) {
        images.put(image, !!options.storage);
      }

      images.trim();
      remember(added);
      return ok(withoutCreated(added));
    },
    /** Publishes a complete validated batch only after its IndexedDB transaction commits. */
    async addImported(batch: readonly { preset: BrushPreset; resources: readonly BrushResource[] }[]) {
      await loadAll();
      const presets: StoredPreset[] = [];
      const ids = new Set(Object.keys(known()));
      const resources = new Map<string, BrushResource>();
      let created = Math.max(Date.now(), ...Object.values(known()).map((p) => p.created + 1));
      for (const item of batch) {
        const input = item.preset;
        const copy = input.id.startsWith('builtin:') || ids.has(input.id) || Object.hasOwn(Object.prototype, input.id);
        const preset = preparePreset({
          ...input,
          id: copy ? crypto.randomUUID() : input.id,
          derivedFrom: copy ? input.id : input.derivedFrom,
          created: created++
        });
        presets.push(preset);
        ids.add(preset.id);
        for (const image of item.resources) {
          resources.set(image.id, image);
        }
      }
      if (options.storage && !(await options.storage.putPresets?.(presets, [...resources.values()]))) {
        throw new Error('Imported brushes could not be saved');
      }
      for (const image of resources.values()) {
        images.put(image, !!options.storage);
      }
      images.trim();
      for (const preset of presets) {
        removed.delete(preset.id);
      }
      remember(...presets);
    },
    /**
     * Adds an imported preset with its images, replacing the earlier import of the same `source` in place, so that
     * importing an edited brush again does not duplicate it. Reads the preset list to find that import.
     */
    async importPreset(
      preset: Omit<BrushPreset, 'id' | 'builtIn' | 'resourceIds'> & { source: string; resourceIds?: readonly string[] },
      resources: readonly BrushResource[]
    ): Promise<BrushPreset> {
      // A second conversion of the same source must see the first committed entry.
      const pending = importQueue.then(importOne);
      importQueue = pending.catch(() => undefined);
      return pending;

      async function importOne() {
        await loadAll();
        const resourceIds = preset.resourceIds ?? resources.map(({ id }) => id);
        const existing = Object.values(known()).find((candidate) => candidate.source === preset.source);
        const imported = preparePreset({
          ...preset,
          resourceIds,
          id: existing?.id ?? crypto.randomUUID(),
          created: existing?.created ?? Math.max(Date.now(), ...Object.values(known()).map((p) => p.created + 1))
        });
        if (!preset.abrDocument) {
          store(imported, resources);
          return withoutCreated(imported);
        }
        if (options.storage && !(await options.storage.putPreset(imported, resources))) {
          throw new Error('Imported brush could not be saved');
        }
        for (const image of resources) {
          images.put(image, !!options.storage);
        }
        images.trim();
        sampledOriginals.delete(imported.id);
        if (!removed.has(imported.id)) {
          remember(imported);
        }
        return withoutCreated(imported);
      }
    },
    /** Renames a loaded user preset or replaces its settings; built-in presets and unknown ids are ignored. */
    update(
      id: string,
      patch: Partial<Pick<BrushPreset, 'name' | 'settings' | 'abrDocument' | 'resourceIds'>>,
      resources: readonly BrushResource[] = []
    ) {
      const existing = knownPreset(id);
      if (existing) {
        store(preparePreset({ ...existing, ...patch }, !!patch.settings), resources);
      }
    },
    /** Deletes a user preset; built-in presets are ignored. Its images are deleted when no other preset uses them. */
    remove(id: string) {
      if (builtInPresets.some((preset) => preset.id === id)) {
        return;
      }

      removed.add(id);
      sampledOriginals.delete(id);
      options.storage?.deletePreset(id);
      const taken = library.transact((draft) => {
        const existing = ownPreset(draft.known, id);
        if (existing) {
          const next = withoutKnown(draft.known, id);
          draft.known = next;
          return { existing, next };
        }
      });
      if (taken && !options.storage) {
        const used = new Set(Object.values(taken.next).flatMap((p) => [...p.resourceIds, ...(p.assetIds ?? [])]));
        for (const key of [...taken.existing.resourceIds, ...(taken.existing.assetIds ?? [])]) {
          if (!used.has(key)) {
            images.forget(key);
          }
        }
      }
    },
    /** Deletes many user presets in one batch, ignoring built-in presets, and frees unreferenced images. */
    removeMany(ids: readonly string[]) {
      const builtIns = new Set(builtInPresets.map((preset) => preset.id));
      const removable = ids.filter((id) => !builtIns.has(id));
      if (removable.length === 0) {
        return;
      }

      for (const id of removable) {
        removed.add(id);
        sampledOriginals.delete(id);
      }

      if (options.storage?.deletePresets) {
        options.storage.deletePresets(removable);
      } else {
        for (const id of removable) {
          options.storage?.deletePreset(id);
        }
      }

      const taken = library.transact((draft) => {
        const next: Record<string, StoredPreset> = Object.assign(Object.create(null), draft.known);
        const discarded: StoredPreset[] = [];
        for (const id of removable) {
          const existing = ownPreset(next, id);
          if (existing) {
            discarded.push(existing);
            delete next[id];
          }
        }

        if (discarded.length === 0) {
          return undefined;
        }

        draft.known = next;
        return { discarded, next };
      });
      if (taken && !options.storage) {
        const used = new Set(Object.values(taken.next).flatMap((p) => [...p.resourceIds, ...(p.assetIds ?? [])]));
        for (const preset of taken.discarded) {
          for (const key of [...preset.resourceIds, ...(preset.assetIds ?? [])]) {
            if (!used.has(key)) {
              images.forget(key);
            }
          }
        }
      }
    }
  };

  async function resources(
    preset: BrushPreset,
    ids = preset.resourceIds
  ): Promise<Result<BrushResource[], PaintError>> {
    if (preset.unavailable) {
      return err(brushError('invalid-preset', preset.unavailable));
    }
    // Held here as well: while the missing images are read, loading another brush may evict the ones at hand.
    const found = new Map<string, BrushResource>();
    for (const id of ids) {
      const image = images.get(id);
      if (image) {
        found.set(id, image);
      }
    }

    const hold = (image: BrushResource) => {
      images.put(image, true);
      found.set(image.id, image);
    };
    const missing = ids.filter((id) => !found.has(id));
    const stored = missing.length > 0 ? await options.storage?.readResources(missing) : [];
    stored?.forEach(hold);
    if (!stored && missing.some((id) => id.startsWith(linearCoveragePrefix))) {
      // Older projections stored only the source. Derive the working mask on its first upload.
      const sources = missing.map((id) =>
        id.startsWith(linearCoveragePrefix) ? id.slice(linearCoveragePrefix.length) : id
      );
      const originals = await options.storage?.readResources(sources);
      originals?.forEach((source, index) => {
        hold(missing[index] === source.id ? source : paintSampledCoverage(source));
      });
    }
    const resident = ids.flatMap((id) => found.get(id) ?? []);
    images.trim();
    return resident.length === ids.length
      ? ok(resident)
      : err(brushError('storage', `The images of “${preset.name}” are missing. Import the brush again.`));
  }

  /** A built-in or loaded preset, including presets added earlier in the current event. */
  function find(id: string): BrushPreset | undefined {
    const preset = builtInPresets.find((candidate) => candidate.id === id) ?? knownPreset(id);
    return preset && withoutCreated(preset);
  }

  /**
   * Adds a user preset and returns it with its new id. `resources` are new images among `preset.resourceIds`; images
   * of other presets are referenced by id only.
   */
  function add(preset: Omit<BrushPreset, 'id' | 'builtIn'>, resources: readonly BrushResource[] = []): BrushPreset {
    const added = newPreset(preset);
    store(added, resources);
    return withoutCreated(added);
  }

  /** `preset` prepared for storage with a new id, created after every preset known so far. */
  function newPreset(preset: Omit<BrushPreset, 'id' | 'builtIn'>): StoredPreset {
    const latest = Math.max(0, ...Object.values(known()).map(({ created }) => created));
    // Strictly increasing, so presets created within one millisecond keep their order.
    return preparePreset({ ...preset, id: crypto.randomUUID(), created: Math.max(Date.now(), latest + 1) }, true);
  }

  /** Reads every stored preset, without images, once; later calls share the first read. */
  function loadAll(): Promise<void> {
    listing ??= (async () => {
      const wanted = ({ id }: StoredPreset) => !removed.has(id) && !Object.hasOwn(known(), id);
      const stored = ((await options.storage?.readPresets()) ?? []).filter(wanted);
      // Everything that lists brushes follows each change of the library: a thousand presets must come as one.
      const ready = new Map(stored.map((record) => [record, readStored(record)]));
      remember(...[...ready.values()].filter((preset) => preset !== undefined));
      for (const [record, preset] of ready) {
        if (!preset && wanted(record)) {
          await convertStored(record);
        }
      }
    })();
    return listing;
  }

  function preparePreset<T extends BrushPreset>(preset: T, saveHost = false): T {
    if (!isNative(preset)) {
      // A round brush's document keeps Paint's settings in its own sections, where its round renderer reads them.
      const round = saveHost && preset.abrDocument && roundFamily(parseDocument(preset.abrDocument, brushSchema));
      const synced = syncAbrPreset(preset, saveHost && !round);
      const next = round ? { ...synced, abrDocument: writeSettings(synced.abrDocument!, preset.settings) } : synced;
      if (next.nativeDocument) {
        const copy = { ...next };
        delete copy.nativeDocument;
        return copy;
      }
      return next;
    }
    try {
      return readNativePreset(preset);
    } catch (cause) {
      reportConversion(preset, cause);
      const fallback = { ...preset };
      delete fallback.nativeDocument;
      return fallback;
    }
  }

  function reportConversion(preset: BrushPreset, cause: unknown) {
    options.onError?.(brushError('invalid-preset', 'Could not convert “' + preset.name + '”: ' + String(cause), cause));
  }

  async function loadStored(record: StoredPreset) {
    const preset = readStored(record);
    if (preset) {
      remember(preset);
    } else {
      await convertStored(record);
    }
  }

  /** The preset a stored `record` holds, or `undefined` for a legacy one that `convertStored` has to convert first. */
  function readStored(record: StoredPreset): StoredPreset | undefined {
    if (record.sampledDocument || record.abrDocument) {
      const preset = materializeSampled(record);
      try {
        return restoreSampledProjection(preset);
      } catch (cause) {
        reportConversion(preset, cause);
        return { ...preset, unavailable: String(cause) };
      }
    }

    if (record.nativeDocument) {
      try {
        return readNativePreset(record, record.nativeDocument);
      } catch (cause) {
        reportConversion(record, cause);
        const fallback = { ...record };
        delete fallback.nativeDocument;
        if (fallback.settings.engine?.id === legacySampledId) {
          fallback.unavailable = String(cause);
        }

        return fallback;
      }
    }

    const legacy =
      record.abrSource ||
      isNative(record) ||
      record.settings.engine?.id === 'abr' ||
      record.settings.engine?.id === legacySampledId;
    return legacy ? undefined : record;
  }

  /** Converts a legacy `record` once, writes it back and publishes it. */
  async function convertStored(record: StoredPreset) {
    const pending = migrations.get(record.id);
    if (pending) {
      return pending;
    }

    const converting = migrate(record);
    migrations.set(record.id, converting);
    try {
      await converting;
    } finally {
      migrations.delete(record.id);
    }
  }

  async function migrate(record: StoredPreset) {
    try {
      let converted: StoredPreset;
      let resources: readonly BrushResource[] = [];
      if (record.abrSource) {
        const { convertAbr } = await import('./abrPresetDocument');
        const item = await convertAbr(record.abrSource, record.settings);
        resources = item.resources;
        converted = syncAbrPreset(
          {
            ...record,
            ...item.preset,
            name: record.name,
            settings: { ...record.settings, engine: item.preset.settings.engine }
          },
          true
        );
      } else if (record.settings.engine?.id === 'abr') {
        const { convertStoredAbr } = await import('./abrPresetDocument');
        const images = await options.storage!.readResources(record.resourceIds);
        const item = await convertStoredAbr(record, images ?? []);
        converted = item.preset;
        resources = item.resources;
      } else if (record.settings.engine?.id === legacySampledId) {
        const { convertSampled } = await import('./abrPresetDocument');
        const images = await options.storage!.readResources(record.resourceIds);
        const item = await convertSampled(record, images ?? []);
        converted = { ...record, sampledDocument: item.preset };
        delete converted.unavailable;
        resources = item.resources;
      } else {
        converted = readNativePreset(record);
      }
      if (removed.has(record.id) || Object.hasOwn(known(), record.id)) {
        return;
      }
      // Keep the original round settings in storage for older readers, even for sparse presets.
      const stored = converted.nativeDocument ? { ...converted, settings: record.settings } : converted;
      if (await options.storage!.putPreset(stored, resources, record)) {
        record = materializeSampled(converted);
      } else {
        const latest = await options.storage!.readPreset(record.id);
        if (!latest) {
          return;
        }
        record = materializeSampled(latest);
        if (!record.abrDocument && !record.nativeDocument) {
          throw new Error('Conversion could not be saved');
        }
      }
    } catch (cause) {
      reportConversion(record, cause);
      if (record.settings.engine?.id === legacySampledId) {
        record = { ...record, unavailable: String(cause) };
      }
    }
    if (!removed.has(record.id) && !Object.hasOwn(known(), record.id)) {
      remember(record);
    }
  }

  function materializeSampled(record: StoredPreset): StoredPreset {
    const { sampledDocument, ...original } = record;
    if (!sampledDocument) {
      return original;
    }
    sampledOriginals.set(record.id, { settings: record.settings, resourceIds: record.resourceIds });
    return { ...original, ...sampledDocument };
  }

  function remember(...presets: readonly StoredPreset[]) {
    setKnown((current) => Object.assign(Object.create(null), current, ...presets.map((p) => ({ [p.id]: p }))));
  }

  /** Replaces the loaded presets with what `next` makes of the staged ones. */
  function setKnown(next: (current: Readonly<Record<string, StoredPreset>>) => Readonly<Record<string, StoredPreset>>) {
    library.transact((draft) => {
      draft.known = next(draft.known);
    });
  }

  /** The loaded user preset `id`, staged ones included; `undefined` for ids it does not hold, `__proto__` among them. */
  function knownPreset(id: string): StoredPreset | undefined {
    return ownPreset(known(), id);
  }

  /** Remembers a preset and writes it with its new images, which stay in memory until the write commits. */
  function store(preset: StoredPreset, resources: readonly BrushResource[] = []) {
    remember(preset);
    resources.forEach((resource) => images.put(resource, false));
    const original = sampledOriginals.get(preset.id);
    const { abrDocument, settings, resourceIds, assetIds } = preset;
    const record =
      original && abrDocument
        ? {
            ...preset,
            ...original,
            abrDocument: undefined,
            sampledDocument: { abrDocument, settings, resourceIds, assetIds }
          }
        : preset;
    void options.storage?.putPreset(record, resources).then((written) => {
      if (written) {
        images.release(resources.map(({ id }) => id));
      }
    });
  }
}

/** The brush library of one editor; see {@link createBrushLibrary}. */
export type BrushLibrary = ReturnType<typeof createBrushLibrary>;

function withoutCreated(preset: BrushPreset & { created?: number }): BrushPreset {
  const copy = { ...preset };
  delete copy.created;
  return copy;
}

/**
 * Images in least-recently-used order. Evictable images are stored and can be read again; the others stay until
 * `release` marks them evictable.
 */
function createImageCache(budget: number) {
  const entries = new Map<string, { resource: BrushResource; evictable: boolean }>();

  return { forget: (id: string) => entries.delete(id), has: (id: string) => entries.has(id), get, put, release, trim };

  /** The image with `id`, marking it as the most recently used. */
  function get(id: string): BrushResource | undefined {
    const entry = entries.get(id);
    if (entry) {
      entries.delete(id);
      entries.set(id, entry);
    }

    return entry?.resource;
  }

  /** Adds an image as the most recently used; an image waiting to be written stays unevictable. */
  function put(resource: BrushResource, evictable: boolean) {
    const waiting = entries.get(resource.id)?.evictable === false;
    entries.delete(resource.id);
    entries.set(resource.id, { resource, evictable: evictable && !waiting });
  }

  /** Marks images as stored, so that `trim` may evict them. */
  function release(ids: readonly string[]) {
    for (const id of ids) {
      const entry = entries.get(id);
      if (entry) {
        entry.evictable = true;
      }
    }

    trim();
  }

  /** Evicts the least recently used stored images beyond the budget. */
  function trim() {
    let bytes = 0;
    for (const { resource } of entries.values()) {
      bytes += resource.pixels.byteLength;
    }

    for (const [id, entry] of entries) {
      if (bytes <= budget) {
        return;
      }

      if (entry.evictable) {
        entries.delete(id);
        bytes -= entry.resource.pixels.byteLength;
      }
    }
  }
}

function isNative(preset: BrushPreset) {
  return (
    !preset.abrSource &&
    !preset.abrDocument &&
    (!preset.settings.engine || ['round', 'ribbon'].includes(preset.settings.engine.id))
  );
}

/** The preset `id` among `known`; `undefined` for ids it does not hold, `__proto__` among them. */
function ownPreset(known: Readonly<Record<string, StoredPreset>>, id: string): StoredPreset | undefined {
  return Object.hasOwn(known, id) ? known[id] : undefined;
}

/** `known` without the preset `id`, as a new record without a prototype. */
function withoutKnown(known: Readonly<Record<string, StoredPreset>>, id: string): Record<string, StoredPreset> {
  const next = Object.assign(Object.create(null), known) as Record<string, StoredPreset>;
  delete next[id];
  return next;
}
