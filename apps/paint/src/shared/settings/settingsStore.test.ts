// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  boardSettingsKey,
  createSettingsStore,
  jsonSetting,
  pinHintSeen,
  settingsKeys,
  settingsStorageName,
  settingsVersion,
  settingsVersionKey,
  workspaceBoardKey
} from './settingsStore';

const { prefs, workspace } = settingsKeys;
const shapeSchema = z.object({ enabled: z.boolean(), delay: z.number().int().positive() });
const quickShape = jsonSetting(
  prefs.quickShape,
  { enabled: true, delay: 500 },
  (value) => shapeSchema.safeParse(value).data
);
const open = () => createSettingsStore(() => localStorage);

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it('reads and writes typed settings and rejects malformed JSON and schema violations', () => {
  const store = open();
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);

  const value = { enabled: false, delay: 720 };
  expect(store.write(quickShape, value)).toBe(true);
  expect(open().read(quickShape)).toEqual(value);
  expect(localStorage.getItem(settingsStorageName(prefs.quickShape))).toBe(JSON.stringify(value));

  localStorage.setItem(settingsStorageName(prefs.quickShape), '{"enabled":false,"delay":-2}');
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);
  localStorage.setItem(settingsStorageName(prefs.quickShape), '{broken');
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);
});

const part = { id: 'undo', kind: 'action:undo', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } };
const board = JSON.stringify({
  version: 5,
  board: { panels: [{ id: 'tools', at: { x: 0.02, y: 0.14 }, parts: [part] }] },
  unknownEnvelopeField: 4
});
const kits = JSON.stringify({ version: 5, kits: [{ id: 'saved', name: 'Tools', parts: [part], owned: [] }] });

it.each([
  ['paint.colorWheel', prefs.colorWheel, '{"picker":"triangle"}'],
  ['paint.coolorus', prefs.coolorus, '{"hues":"rgb"}'],
  ['paint.colorPicker', prefs.colorPicker, '{"source":"layer","size":5}'],
  ['paint.recentColors', prefs.recentColors, ' ["#fff", "#a1b2c3", 5] '],
  ['paint.recentPresets', prefs.recentPresets, '["builtin:soft-round"]'],
  ['paint.fill', prefs.fill, '{"tolerance":2}'],
  ['paint.gradient', prefs.gradient, '{"kind":"radial","end":"background","reverse":true}'],
  ['paint.local-undo', prefs.localUndo, '{"mode":"tap","hardness":0.2}'],
  ['paint.palmRejection', prefs.palmRejection, '{"hoverless":true,"tolerance":-50}'],
  ['paint.penHover.seen', prefs.penHoverSeen, 'true'],
  ['paint.freshTab.auto', prefs.freshTabAuto, 'true'],
  ['paint.quickShape', prefs.quickShape, '{"enabled":false,"delay":900,"futureField":1}'],
  ['paint.penLatency', prefs.penLatency, '{"inkTrail":true}'],
  ['paint.faceMode', prefs.faceMode, 'gpu-canvas'],
  ['paint.viewOptions', prefs.viewOptions, '{"smoothPixels":true}'],
  ['paint.windows', prefs.windows, '{"pen":{"open":true,"position":{"x":8,"y":16}}}'],
  ['paint.live', prefs.live, '{"room":"room-one","key":"room-key"}'],
  ['paint.lego', workspace.board, board],
  ['paint.lego.workspaces', workspace.choice, '{"version":1,"active":"custom","recent":["procreate"]}'],
  ['paint.lego.kits', workspace.kits, kits],
  ['paint.lego.options', workspace.options, '{"cell":44}'],
  ['paint.lego.tile-look', workspace.tileLookTrial, '{"cellSize":36}'],
  ['paint.lego.hinted', workspace.editHintSeen, '1'],
  ['paint.lego.editBar', workspace.editBar, '{"x":0.3,"y":0.78}'],
  ['paint.lego.studioPinHinted', workspace.pinHintSeen, '1'],
  ['paint.lego.workspace.photoshop', workspaceBoardKey('photoshop'), board],
  ['paint.lego.workspace.procreate', workspaceBoardKey('procreate'), board],
  ['paint.lego.broken-1', 'workspace.board.broken-1', '{broken'],
  ['paint.lego.broken-1.broken-2', 'workspace.board.broken-1.broken-2', '{older'],
  ['paint.lego.kits.broken-2', 'workspace.kits.broken-2', '{kits'],
  ['paint.lego.workspace.future.broken-3', 'workspace.boards.future.broken-3', '{future']
] as const)('migrates %s to %s without changing payload bytes', (legacy, key, raw) => {
  localStorage.setItem(legacy, raw);
  localStorage.setItem('paint.pressureCalibration', '{"curve":[0,1]}');
  const store = open();

  // Even reading an unrelated setting first completes the whole key-layout migration.
  store.read(quickShape);
  expect(store.readRaw(key)).toBe(raw);
  const name = settingsStorageName(key);
  expect(name).toMatch(/^paint:/);
  expect(name).not.toBe(legacy);
  expect(localStorage.getItem(name)).toBe(raw);
  expect(localStorage.getItem(legacy)).toBeNull();
  expect(localStorage.getItem(settingsVersionKey)).toBe(String(settingsVersion));
  expect(localStorage.getItem('paint.pressureCalibration')).toBe('{"curve":[0,1]}');

  expect(open().readRaw(key)).toBe(raw);
  expect(open().snapshot()).toEqual({ [key]: raw });
});

it('migrates an explicit board and its backups when the caller first identifies its old key', () => {
  localStorage.setItem('paint.custom.palette', board);
  localStorage.setItem('paint.custom.palette.broken-23', '{broken');
  const store = open();
  store.read(quickShape);

  const key = boardSettingsKey('paint.custom.palette');
  expect(store.readRaw(key)).toBe(board);
  expect(store.readRaw(`${key}.broken-23`)).toBe('{broken');
  expect(localStorage.getItem(settingsStorageName(key))).toBe(board);
  expect(localStorage.getItem(settingsStorageName(`${key}.broken-23`))).toBe('{broken');
  expect(localStorage.getItem('paint.custom.palette')).toBeNull();
  expect(localStorage.getItem('paint.custom.palette.broken-23')).toBeNull();
});

it('keeps physical settings and their backups separate from explicit legacy board names', () => {
  const name = settingsStorageName(workspace.board);
  const backup = settingsStorageName('workspace.board.broken-23');
  localStorage.setItem(name, board);
  localStorage.setItem(backup, '{broken');
  const store = open();
  const named = boardSettingsKey(name);

  expect(store.readRaw(named)).toBeNull();
  expect(store.readRaw(`${named}.broken-23`)).toBeNull();
  expect(store.remove(named)).toBe(true);
  expect(store.remove(`${named}.broken-23`)).toBe(true);
  expect(localStorage.getItem(name)).toBe(board);
  expect(localStorage.getItem(backup)).toBe('{broken');
});

it('adopts the legacy value at first migration and keeps the displaced namespaced value recoverable', () => {
  vi.spyOn(Date, 'now').mockReturnValue(10);
  localStorage.setItem('paint.lego', board);
  localStorage.setItem(settingsStorageName(workspace.board), '');
  const store = open();
  expect(store.readRaw(workspace.board)).toBe(board);
  expect(localStorage.getItem('paint.lego')).toBeNull();
  expect(open().snapshot()).toEqual({
    [workspace.board]: board,
    'workspace.legacyConflicts.workspace.board:10': ''
  });
  expect(localStorage.getItem(settingsVersionKey)).toBe(String(settingsVersion));
});

it('copies a legacy write that lands between migration copying and cleanup', () => {
  const legacy = 'paint.lego';
  const name = settingsStorageName(workspace.board);
  const newer = '{"version":5,"board":{"panels":[]}}';
  localStorage.setItem(legacy, board);
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    setItem.call(this, key, value);
    if (key === name && value === board) {
      setItem.call(this, legacy, newer);
    }
  });

  expect(open().readRaw(workspace.board)).toBe(newer);
  expect(localStorage.getItem(name)).toBe(newer);
  expect(localStorage.getItem(legacy)).toBeNull();
});

it('adopts a legacy write after migration until this session writes that setting', () => {
  const legacy = 'paint.quickShape';
  const store = open();
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);
  localStorage.setItem(legacy, '{"enabled":false,"delay":300}');
  expect(store.read(quickShape)).toEqual({ enabled: false, delay: 300 });
  expect(localStorage.getItem(legacy)).toBeNull();

  expect(store.write(quickShape, { enabled: true, delay: 400 })).toBe(true);
  localStorage.setItem(legacy, '{"enabled":false,"delay":200}');
  expect(store.read(quickShape)).toEqual({ enabled: true, delay: 400 });
  expect(localStorage.getItem(legacy)).toBe('{"enabled":false,"delay":200}');
});

it('preserves a future version marker', () => {
  localStorage.setItem(settingsVersionKey, String(settingsVersion + 1));
  localStorage.setItem('paint.quickShape', '{"enabled":false,"delay":300}');
  expect(open().read(quickShape)).toEqual(quickShape.defaultValue);
  expect(localStorage.getItem(settingsVersionKey)).toBe(String(settingsVersion + 1));
});

it('retains legacy bytes if migration hits quota and retries in a fresh session', () => {
  localStorage.setItem('paint.lego', board);
  localStorage.setItem('paint.quickShape', '{"enabled":false,"delay":900}');
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });

  const store = open();
  expect(store.readRaw(workspace.board)).toBe(board);
  expect(store.read(quickShape)).toEqual({ enabled: false, delay: 900 });
  expect(localStorage.getItem('paint.lego')).toBe(board);
  expect(localStorage.getItem(settingsStorageName(workspace.board))).toBeNull();
  expect(localStorage.getItem(settingsVersionKey)).toBeNull();
  expect(store.write(quickShape, { enabled: true, delay: 850 })).toBe(false);
  expect(store.read(quickShape)).toEqual({ enabled: true, delay: 850 });

  set.mockRestore();
  expect(open().readRaw(workspace.board)).toBe(board);
  expect(localStorage.getItem('paint.lego')).toBeNull();
  expect(localStorage.getItem(settingsVersionKey)).toBe(String(settingsVersion));
});

it('retries failed legacy cleanup', () => {
  localStorage.setItem('paint.lego', board);
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  const store = open();
  expect(store.readRaw(workspace.board)).toBe(board);
  expect(localStorage.getItem('paint.lego')).toBe(board);
  expect(localStorage.getItem(settingsVersionKey)).toBeNull();
  remove.mockRestore();
  expect(open().readRaw(workspace.board)).toBe(board);
  expect(localStorage.getItem('paint.lego')).toBeNull();
  expect(localStorage.getItem(settingsVersionKey)).toBe(String(settingsVersion));
});

it('keeps a session write authoritative while legacy cleanup is blocked and preserves it across a conflict', () => {
  const legacy = 'paint.lego';
  const current = '{"version":5,"board":{"panels":[]}}';
  vi.spyOn(Date, 'now').mockReturnValue(10);
  localStorage.setItem(legacy, board);
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  const store = open();
  expect(store.writeRaw(workspace.board, current)).toBe(true);
  expect(store.readRaw(workspace.board)).toBe(current);
  expect(localStorage.getItem(legacy)).toBe(board);

  remove.mockRestore();
  expect(open().snapshot()).toEqual({
    [workspace.board]: board,
    'workspace.legacyConflicts.workspace.board:10': current
  });
  expect(localStorage.getItem(legacy)).toBeNull();
});

it('falls back on denied access and remembers session-only writes and removals', () => {
  const store = createSettingsStore(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);
  expect(store.readRaw(workspace.board)).toBeUndefined();
  expect(store.write(pinHintSeen, true)).toBe(false);
  expect(store.read(pinHintSeen)).toBe(true);
  expect(store.snapshot()).toEqual({ [workspace.pinHintSeen]: '1' });
  expect(store.remove(pinHintSeen.key)).toBe(false);
  expect(store.read(pinHintSeen)).toBe(false);
  expect(store.snapshot()).toEqual({});
});

it('falls back when individual storage reads throw', () => {
  localStorage.setItem(settingsStorageName(prefs.quickShape), '{"enabled":false,"delay":900}');
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });

  const store = open();
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);
  expect(store.readRaw(workspace.board)).toBeUndefined();
});

it('snapshots and resets one namespace or all entries while preserving unrelated storage', () => {
  localStorage.setItem('paint.lego.workspace.procreate', board);
  localStorage.setItem('paint.lego.broken-2', '{broken');
  localStorage.setItem('paint.pressureCalibration', 'curve');
  localStorage.setItem('other-app', 'kept');
  const store = open();
  store.write(pinHintSeen, true);
  store.write(quickShape, { enabled: false, delay: 600 });

  expect(store.snapshot()).toEqual({
    [workspaceBoardKey('procreate')]: board,
    'workspace.board.broken-2': '{broken',
    [workspace.pinHintSeen]: '1',
    [prefs.quickShape]: '{"enabled":false,"delay":600}'
  });
  expect(store.reset('prefs')).toBe(true);
  expect(store.read(quickShape)).toEqual(quickShape.defaultValue);
  expect(store.read(pinHintSeen)).toBe(true);
  expect(store.reset()).toBe(true);
  expect(open().snapshot()).toEqual({});
  expect(localStorage.getItem('paint.pressureCalibration')).toBe('curve');
  expect(localStorage.getItem('other-app')).toBe('kept');
  expect(localStorage.getItem(settingsVersionKey)).toBe(String(settingsVersion));
});

it('ignores foreign keys that match logical settings keys when reading, snapshotting, resetting or backing up', () => {
  localStorage.setItem('workspace.board', 'foreign board');
  localStorage.setItem('prefs.windows', 'foreign windows');
  localStorage.setItem('workspace.board.broken-10', '{broken');
  vi.spyOn(Date, 'now').mockReturnValue(10);
  const store = open();

  expect(store.readRaw(workspace.board)).toBeNull();
  expect(store.readRaw(prefs.windows)).toBeNull();
  expect(store.snapshot()).toEqual({});
  expect(store.backupRaw(workspace.board, '{broken')).toBe(settingsStorageName('workspace.board.broken-10'));
  expect(store.snapshot()).toEqual({ 'workspace.board.broken-10': '{broken' });
  expect(store.reset('workspace')).toBe(true);
  expect(store.reset()).toBe(true);
  expect(store.snapshot()).toEqual({});
  expect(localStorage.getItem('workspace.board')).toBe('foreign board');
  expect(localStorage.getItem('prefs.windows')).toBe('foreign windows');
  expect(localStorage.getItem('workspace.board.broken-10')).toBe('{broken');
});

it('leaves both copies readable when namespaced removal fails', () => {
  const legacy = 'paint.lego';
  const name = settingsStorageName(workspace.board);
  const store = open();
  expect(store.writeRaw(workspace.board, board)).toBe(true);
  localStorage.setItem(legacy, 'from an open old tab');
  const removeItem = Storage.prototype.removeItem;
  const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key) {
    if (key === name) {
      throw new DOMException('denied', 'SecurityError');
    }

    removeItem.call(this, key);
  });

  expect(store.remove(workspace.board)).toBe(false);
  expect(localStorage.getItem(name)).toBe(board);
  expect(localStorage.getItem(legacy)).toBe('from an open old tab');
  expect(store.readRaw(workspace.board)).toBe(board);

  remove.mockRestore();
  expect(store.remove(workspace.board)).toBe(true);
  expect(open().readRaw(workspace.board)).toBeNull();
});

it('leaves legacy data readable when reset fails', () => {
  localStorage.setItem('paint.lego', board);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError');
  });
  const store = open();
  expect(store.readRaw(workspace.board)).toBe(board);
  expect(store.reset('workspace')).toBe(false);
  expect(store.readRaw(workspace.board)).toBe(board);
  expect(localStorage.getItem('paint.lego')).toBe(board);
});

it('snapshots mapped legacy values and known explicit boards when storage is full', () => {
  const named = boardSettingsKey('paint.custom.palette');
  localStorage.setItem('paint.quickShape', '{"enabled":false,"delay":900}');
  localStorage.setItem('paint.lego.workspace.procreate', board);
  localStorage.setItem('paint.custom.palette', board);
  localStorage.setItem('paint.custom.palette.broken-23', '{broken');
  localStorage.setItem('paint.pressureCalibration', 'curve');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });

  const store = open();
  expect(store.readRaw(named)).toBe(board);
  expect(store.snapshot()).toEqual({
    [prefs.quickShape]: '{"enabled":false,"delay":900}',
    [workspaceBoardKey('procreate')]: board,
    [named]: board,
    [`${named}.broken-23`]: '{broken'
  });
});
