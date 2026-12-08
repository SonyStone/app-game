/** Paint's per-device preferences and workspace state occupy separate key namespaces. */
export type SettingsNamespace = 'prefs' | 'workspace';

/** A logical key owned by Paint's settings store. */
export type SettingsKey = `${SettingsNamespace}.${string}`;

const storagePrefix = 'paint:';

/** Version of the key layout. Feature payloads retain their own versions and encodings. */
export const settingsVersion = 1;
export const settingsVersionKey = `${storagePrefix}settings:version`;

/** Returns the physical storage name for a logical settings key. */
export function settingsStorageName<K extends SettingsKey>(key: K): `${typeof storagePrefix}${K}` {
  return `${storagePrefix}${key}`;
}

/** Static keys used by Paint features. */
export const settingsKeys = {
  prefs: {
    colorWheel: 'prefs.colorWheel',
    coolorus: 'prefs.coolorus',
    colorPicker: 'prefs.colorPicker',
    recentColors: 'prefs.recentColors',
    recentPresets: 'prefs.recentPresets',
    fill: 'prefs.fill',
    gradient: 'prefs.gradient',
    localUndo: 'prefs.localUndo',
    palmRejection: 'prefs.palmRejection',
    penHoverSeen: 'prefs.penHoverSeen',
    freshTabAuto: 'prefs.freshTabAuto',
    quickShape: 'prefs.quickShape',
    penLatency: 'prefs.penLatency',
    faceMode: 'prefs.faceMode',
    viewOptions: 'prefs.viewOptions',
    windows: 'prefs.windows',
    live: 'prefs.live'
  },
  workspace: {
    board: 'workspace.board',
    choice: 'workspace.choice',
    kits: 'workspace.kits',
    options: 'workspace.options',
    tileLookTrial: 'workspace.tileLookTrial',
    editHintSeen: 'workspace.editHintSeen',
    editBar: 'workspace.editBar',
    pinHintSeen: 'workspace.pinHintSeen'
  }
} as const satisfies { [N in SettingsNamespace]: Record<string, `${N}.${string}`> };

/** A typed entry's default and codec. A feature normalizer may accept partially valid records. */
export type Setting<T> = {
  readonly key: SettingsKey;
  readonly defaultValue: T;
  readonly decode: (raw: string) => T | undefined;
  readonly encode: (value: T) => string | undefined;
};

/** A JSON entry normalized with the feature's existing rules when read. */
export function jsonSetting<T>(
  key: SettingsKey,
  defaultValue: T,
  normalize: (parsed: unknown) => T | undefined
): Setting<T> {
  return { key, defaultValue, decode: (raw) => normalize(JSON.parse(raw)), encode: JSON.stringify };
}

/** A literal-text entry whose existing encoding must survive migration. */
export function textSetting<T>(
  key: SettingsKey,
  defaultValue: T,
  decode: Setting<T>['decode'],
  encode: Setting<T>['encode']
): Setting<T> {
  return { key, defaultValue, decode, encode };
}

/** Decodes a raw entry, applying its default to missing or rejected data. */
export function decodeSetting<T>(entry: Setting<T>, raw: string | null | undefined): T {
  if (raw != null) {
    try {
      const value = entry.decode(raw);
      if (value !== undefined) {
        return value;
      }
    } catch {
      // A corrupt payload gives the feature's default.
    }
  }

  return entry.defaultValue;
}

/** Store shared by Paint features. Browser storage is acquired lazily to tolerate blocked access and SSR. */
export const settingsStore = createSettingsStore(() => globalThis.localStorage);

/** Creates a store with a session overlay for writes and removals the device refuses. */
export function createSettingsStore(getStorage: () => Storage | undefined) {
  const pending = new Map<SettingsKey, string | null>();
  const openedBoards = new Set<SettingsKey>();
  let attempted = false;
  let migrated = false;

  return {
    /** Reads a typed setting. Missing, unreadable and rejected values give the declared default. */
    read<T>(entry: Setting<T>): T {
      return decodeSetting(entry, readRaw(entry.key));
    },
    /** Remembers a setting for this session. Returns whether it was written to the device. */
    write<T>(entry: Setting<T>, value: NoInfer<T>): boolean {
      try {
        const raw = entry.encode(value);
        return raw !== undefined && writeRaw(entry.key, raw);
      } catch {
        return false;
      }
    },
    readRaw,
    writeRaw,
    remove,
    backupRaw,
    /** Clears Paint entries in one namespace or both. The version marker and other applications' keys are retained. */
    reset(namespace?: SettingsNamespace): boolean {
      const storage = prepare();
      const names = storageNames(storage);
      const keys = collectKeys(names);
      // A failed migration can still expose legacy values through reads. Clear those settings too.
      if (!migrated) {
        for (const name of names ?? legacyKeys.keys()) {
          const key = namespacedKeyOf(name);
          if (key) {
            keys.add(key);
          }
        }
      }
      for (const key of openedBoards) {
        keys.add(key);
      }

      let saved = names !== undefined;
      for (const key of keys) {
        if (namespace === undefined || key.startsWith(`${namespace}.`)) {
          saved = remove(key) && saved;
        }
      }

      return saved;
    },
    /** Returns present entries as raw stored strings, including session-only changes and opaque records. */
    snapshot(): Partial<Record<SettingsKey, string>> {
      const storage = prepare();
      const snapshot: Partial<Record<SettingsKey, string>> = {};
      for (const key of collectKeys(storageNames(storage))) {
        const value = readRaw(key);
        if (value != null) {
          snapshot[key] = value;
        }
      }

      return snapshot;
    }
  };

  /** Reads a payload verbatim for a feature that handles its own envelopes or corruption. */
  function readRaw(key: SettingsKey): string | null | undefined {
    const storage = prepare(key);
    const override = pending.get(key);
    if (override !== undefined) {
      return override;
    }

    try {
      const raw = storage?.getItem(settingsStorageName(key));
      const legacy = legacyKeyOf(key);
      if (raw === null && legacy && (!migrated || key.startsWith(namedBoardsPrefix))) {
        return storage?.getItem(legacy);
      }

      return raw;
    } catch {
      return undefined;
    }
  }

  /** Stores a feature-encoded payload and retains it in memory if storage refuses the write. */
  function writeRaw(key: SettingsKey, raw: string): boolean {
    const storage = prepare(key);
    try {
      if (storage) {
        storage.setItem(settingsStorageName(key), raw);
        pending.delete(key);
        return true;
      }
    } catch {
      // Retain the write for this session below.
    }

    pending.set(key, raw);
    return false;
  }

  /** Forgets a setting, including any legacy copy left after a failed migration. */
  function remove(key: SettingsKey): boolean {
    const storage = prepare(key);
    try {
      if (storage) {
        const legacy = legacyKeyOf(key);
        if (legacy && storage.getItem(legacy) !== null) {
          storage.removeItem(legacy);
        }

        storage.removeItem(settingsStorageName(key));
        pending.delete(key);
        return true;
      }
    } catch {
      // Retain the removal for this session below.
    }

    pending.set(key, null);
    return false;
  }

  /** Keeps one durable copy of each unreadable board or kit payload. */
  function backupRaw(key: SettingsKey, raw: string): string | undefined {
    const storage = prepare(key);
    const prefix = settingsStorageName(`${key}.broken-`);
    try {
      const names = storageNames(storage);
      if (!storage || !names) {
        return undefined;
      }

      for (const existing of names) {
        if (existing.startsWith(prefix) && storage.getItem(existing) === raw) {
          return existing;
        }
      }

      const base = `${prefix}${Date.now()}`;
      let name: string = base;
      for (let suffix = 1; storage.getItem(name) !== null; suffix += 1) {
        name = `${base}-${suffix}`;
      }

      storage.setItem(name, raw);
      return name;
    } catch {
      return undefined;
    }
  }

  function prepare(key?: SettingsKey): Storage | undefined {
    let storage: Storage | undefined;
    try {
      storage = getStorage();
    } catch {
      return undefined;
    }

    if (storage && !attempted) {
      attempted = true;
      migrated = migrate(storage);
    }

    // An arbitrary createBoard key was never registered under a legacy prefix. Its caller identifies it on first use.
    if (storage && key?.startsWith(namedBoardsPrefix) && !key.includes('.broken-') && !openedBoards.has(key)) {
      openedBoards.add(key);
      const legacy = legacyKeyOf(key);
      if (legacy) {
        copyLegacy(storage, legacy, key);
        for (const name of storageNames(storage) ?? []) {
          if (name.startsWith(`${legacy}.broken-`)) {
            copyLegacy(storage, name, `${key}${name.slice(legacy.length)}`);
          }
        }
      }
    }

    return storage;
  }

  function collectKeys(names: string[] | undefined): Set<SettingsKey> {
    const keys = new Set(pending.keys());
    for (const name of names ?? []) {
      if (!name.startsWith(storagePrefix)) {
        continue;
      }

      const key = name.slice(storagePrefix.length);
      if (isSettingsKey(key)) {
        keys.add(key);
      }
    }

    return keys;
  }
}

const workspaceBoardsPrefix = 'workspace.boards.';
const legacyBoardsPrefix = 'paint.lego.workspace.';
const namedBoardsPrefix = 'workspace.namedBoards.';

/** The board key for a built-in workspace. Its legacy family is discovered during migration. */
export function workspaceBoardKey(id: string): SettingsKey {
  return `${workspaceBoardsPrefix}${id}`;
}

/** Resolves the default board and preserves the identity of boards created with an explicit key. */
export function boardSettingsKey(key: string): SettingsKey {
  if (key === 'paint.lego' || key === settingsKeys.workspace.board) {
    return settingsKeys.workspace.board;
  }

  if (key.startsWith(legacyBoardsPrefix)) {
    return workspaceBoardKey(key.slice(legacyBoardsPrefix.length));
  }

  if (key.startsWith(workspaceBoardsPrefix) || key.startsWith(namedBoardsPrefix)) {
    return key as SettingsKey;
  }

  return `${namedBoardsPrefix}${encodeURIComponent(key).replaceAll('.', '%2E')}`;
}

const { prefs, workspace } = settingsKeys;
const legacyKeys = new Map<string, SettingsKey>([
  ['paint.colorWheel', prefs.colorWheel],
  ['paint.coolorus', prefs.coolorus],
  ['paint.colorPicker', prefs.colorPicker],
  ['paint.recentColors', prefs.recentColors],
  ['paint.recentPresets', prefs.recentPresets],
  ['paint.fill', prefs.fill],
  ['paint.gradient', prefs.gradient],
  ['paint.local-undo', prefs.localUndo],
  ['paint.palmRejection', prefs.palmRejection],
  ['paint.penHover.seen', prefs.penHoverSeen],
  ['paint.freshTab.auto', prefs.freshTabAuto],
  ['paint.quickShape', prefs.quickShape],
  ['paint.penLatency', prefs.penLatency],
  ['paint.faceMode', prefs.faceMode],
  ['paint.viewOptions', prefs.viewOptions],
  ['paint.windows', prefs.windows],
  ['paint.live', prefs.live],
  ['paint.lego', workspace.board],
  ['paint.lego.workspaces', workspace.choice],
  ['paint.lego.kits', workspace.kits],
  ['paint.lego.options', workspace.options],
  ['paint.lego.tile-look', workspace.tileLookTrial],
  ['paint.lego.hinted', workspace.editHintSeen],
  ['paint.lego.editBar', workspace.editBar],
  ['paint.lego.studioPinHinted', workspace.pinHintSeen]
]);
const legacyByKey = new Map<SettingsKey, string>([...legacyKeys].map(([legacy, key]) => [key, legacy]));

function namespacedKeyOf(legacy: string): SettingsKey | undefined {
  if (legacy.startsWith(legacyBoardsPrefix)) {
    return workspaceBoardKey(legacy.slice(legacyBoardsPrefix.length));
  }

  if (legacy.startsWith('paint.lego.broken-')) {
    return `${workspace.board}${legacy.slice('paint.lego'.length)}`;
  }

  if (legacy.startsWith('paint.lego.kits.broken-')) {
    return `${workspace.kits}${legacy.slice('paint.lego.kits'.length)}`;
  }

  return legacyKeys.get(legacy);
}

function legacyKeyOf(key: SettingsKey): string | undefined {
  if (key.startsWith(workspaceBoardsPrefix)) {
    return `${legacyBoardsPrefix}${key.slice(workspaceBoardsPrefix.length)}`;
  }

  if (key.startsWith(namedBoardsPrefix)) {
    const suffix = key.slice(namedBoardsPrefix.length);
    const backup = suffix.indexOf('.broken-');
    const name = backup === -1 ? suffix : suffix.slice(0, backup);
    let legacy: string;
    try {
      legacy = decodeURIComponent(name);
    } catch {
      return undefined;
    }

    // Explicit board names must never claim another setting or a package-owned key.
    if (
      legacy.startsWith(storagePrefix) ||
      isSettingsKey(legacy) ||
      namespacedKeyOf(legacy) ||
      legacy === 'paint.pressureCalibration'
    ) {
      return undefined;
    }

    return backup === -1 ? legacy : `${legacy}${suffix.slice(backup)}`;
  }

  const backup = key.match(/^(workspace\.(?:board|kits))(\.broken-.*)$/);
  if (backup) {
    const [, base, suffix] = backup;
    return `${legacyByKey.get(base as SettingsKey)}${suffix}`;
  }

  return legacyByKey.get(key);
}

function isSettingsKey(key: string): key is SettingsKey {
  return key.startsWith('prefs.') || key.startsWith('workspace.');
}

function migrate(storage: Storage): boolean {
  try {
    const version = Number(storage.getItem(settingsVersionKey));
    if (version >= settingsVersion) {
      return true;
    }

    const names = storageNames(storage);
    if (!names) {
      return false;
    }

    let saved = true;
    for (const legacy of names) {
      const key = namespacedKeyOf(legacy);
      if (key) {
        saved = copyLegacy(storage, legacy, key) && saved;
      }
    }

    if (saved) {
      storage.setItem(settingsVersionKey, String(settingsVersion));
    }

    return saved;
  } catch {
    return false;
  }
}

/** A failed copy or cleanup leaves the legacy value available and the migration retryable on reload. */
function copyLegacy(storage: Storage, legacy: string, key: SettingsKey): boolean {
  try {
    const raw = storage.getItem(legacy);
    if (raw === null) {
      return true;
    }

    const name = settingsStorageName(key);
    const current = storage.getItem(name);
    if (current === null) {
      storage.setItem(name, raw);
    } else if (current !== raw) {
      // The namespaced value is authoritative. Keep the distinct legacy bytes recoverable.
      return true;
    }

    storage.removeItem(legacy);
    return true;
  } catch {
    return false;
  }
}

function storageNames(storage: Storage | undefined): string[] | undefined {
  try {
    return storage ? Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '') : undefined;
  } catch {
    return undefined;
  }
}

/** The Studio's pin hint has been retired on this device. */
export const pinHintSeen = textSetting(
  workspace.pinHintSeen,
  false,
  (raw) => raw === '1',
  (seen) => (seen ? '1' : '0')
);
