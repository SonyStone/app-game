import { rendererToolState } from '@app-game/abr-paint/gpu/toolState';
import type { Sample } from '../brush';
import type { ObserverCommand, PaintRuntimeCommand } from '../protocol';
import type { PaintConnectionEvent } from './event';

/** Checks the transport controls before any command can reach the scheduler. */
export function validInput(
  value: Record<string, unknown>,
  hasObserver: (type: ObserverCommand['type']) => boolean
): value is Record<string, unknown> & PaintRuntimeCommand {
  const { type } = value;
  if (type === 'samples') {
    return Array.isArray(value.samples) && optional(value.predicted, Array.isArray);
  }

  switch (type) {
    case 'init':
      return validCanvas(value.canvas) && validSize(value.size) && positive(value.dpr) &&
        optional(value.storageName, string) && optional(value.diagnostics, bool) && optional(value.telemetry, bool) &&
        optional(value.debugBridge, bool) && optional(value.takeOver, bool) && optional(value.storageWaitMs, nonnegative) &&
        optional(value.tools, (tools) => rendererToolState.safeParse(tools).success) && optional(value.historySource, historySource);
    case 'dispose': return optional(value.handoff, bool);
    case 'checkpoint': return optional(value.includeTools, bool);
    case 'end': case 'cancel': case 'undo': case 'redo': case 'save': case 'recover': case 'warm':
      return true;
    case 'debug': case 'diagnostics': case 'live-tail': case 'adaptive-quality': case 'mask-overlay':
      return bool(value.enabled);
    case 'telemetry': return bool(value.enabled) && optional(value.renderGraph, bool);
    case 'receipts': return bool(value.hash);
    case 'blending': return bool(value.linear);
    case 'pixel-view': return bool(value.smooth) && bool(value.grid);
    case 'mask-paint': return value.paint === 'reveal' || value.paint === 'hide';
    case 'view': return validCamera(value.camera) && validSize(value.size) && positive(value.dpr);
    case 'watch-regions': return record(value.regions) && Object.values(value.regions).every(rect);
    case 'selection-view': return bool(value.animate) && optional(value.preview, selectionPreview);
    case 'begin':
      return validBrush(value.brush) && Array.isArray(value.samples) && optional(value.zoom, positive) && optional(value.seed, uint32) &&
        optional(value.lod, counter) &&
        optional(value.modifiers, (modifiers) => record(modifiers) && bool(modifiers.altKey));
    case 'replace-stroke': return Array.isArray(value.samples);
    case 'brush-resources':
      return id(value.requestId) && (value.action === 'stats' || (value.action === 'delete' && id(value.id)) ||
        (value.action === 'put' && brushResource(value.resource)));
    case 'brush-command': return id(value.requestId) && validBrush(value.brush);
    case 'feature': return id(value.feature);
    case 'edit': return id(value.edit) && optional(value.requestId, id) && optional(value.previewOpId, positiveInteger);
    case 'history-source': return counter(value.id);
    case 'pick-color': return id(value.requestId) && point(value.point) && optional(value.sample, colorSample);
    case 'debug-probe': return id(value.requestId) && debugProbe(value.probe);
    case 'layer': return layerAction(value.action);
    case 'selection':
      return oneOf(value.action, ['copy', 'cut', 'paste', 'delete', 'move', 'new-layer']) &&
        id(value.layerId) && counter(value.revision) && optional(value.offset, point);
    case 'download': return optional(value.requestId, id);
    case 'png': case 'psd':
      return optional(value.requestId, id) && optional(value.region, rect) && optional(value.name, string);
    case 'import':
      return optional(value.requestId, id) && (value.file === undefined ? string(value.text) : value.file instanceof Blob && value.text === undefined);
    case 'folder':
      return value.action === 'access' || value.action === 'unlink' ||
        ((value.action === 'open' || value.action === 'save') && record(value.directory) &&
          value.directory.kind === 'directory' && typeof value.directory.getDirectoryHandle === 'function');
    case 'live-list': return id(value.requestId) && rect(value.region) && counter(value.limit);
    case 'live-read': return id(value.requestId) && list(value.versions, id);
    case 'live-apply': return liveState(value.state);
    case 'layer-thumbnails': return hasObserver(type) && optional(value.size, positive);
    default: return false;
  }
}

/** Checks channel routing fields before replies or events enter the editor. */
export function validOutput(value: unknown): value is PaintConnectionEvent {
  if (!record(value)) {
    return false;
  }

  switch (value.type) {
    case 'ready': case 'disposed': return true;
    case 'error': return string(value.message) && bool(value.recoverable) && optional(value.background, bool) && optional(value.code, string);
    case 'storage-lock': return value.state === 'busy' || value.state === 'lost';
    case 'restored': return validCamera(value.camera) && optional(value.features, record);
    case 'state':
      return record(value.document) && counter(value.document.revision) && validCamera(value.camera) &&
        bool(value.saved) && (value.saveState === 'saved' || value.saveState === 'unsaved' || value.saveState === 'saving') &&
        optional(value.transaction, (transaction) => record(transaction) && positiveInteger(transaction.opId) && operationKind(transaction.kind));
    case 'telemetry': return nonnegative(value.gpuBytes) && counter(value.residentTiles) && nonnegative(value.renderMs);
    case 'frame':
      return nonnegative(value.renderMs) && nonnegative(value.queueWaitMs) && optional(value.processedInputTime, finite) &&
        optional(value.oldestInputTime, finite) && optional(value.receivedInputTime, finite);
    case 'selection': return record(value.selection) && bool(value.hasClipboard);
    case 'layer-thumbnails': return rect(value.frame) && list(value.layerIds, id) && Array.isArray(value.thumbnails);
    case 'receipt':
      if ('lifecycle' in value) {
        return value.receipt === undefined && milestone(value.lifecycle);
      }
      return record(value.receipt) && positiveInteger(value.receipt.opId) && counter(value.receipt.revision) &&
        operationKind(value.receipt.kind) && oneOf(value.receipt.status, ['committed', 'rolled-back', 'rejected']) &&
        optional(value.receipt.requestId, id) && optional(value.receipt.documentHash, string) &&
        optional(value.receipt.reason, string) && list(value.receipt.dirtyLayers, id);
    case 'checkpointed':
      return optional(value.tools, (tools) => rendererToolState.safeParse(tools).success) && optional(value.historySource, historySource);
    case 'download': return value.blob instanceof Blob && string(value.name) && optional(value.requestId, id);
    case 'debug-progress':
      return id(value.requestId) && oneOf(value.phase, ['draw', 'overview', 'observers', 'gpu', 'checkpoint']);
    case 'edited':
      return id(value.requestId) && result(value.result) && optional(value.previewOpId, positiveInteger);
    case 'brush-resources': case 'brush-command': case 'imported': case 'picked-color':
    case 'debug-probed': case 'live-listed': case 'live-tiles':
      return id(value.requestId) && result(value.result);
    case 'ingress-warning':
      return positiveInteger(value.seq) && positiveInteger(value.generation) &&
        (value.reason === 'invalid-samples'
          ? positiveInteger(value.discarded)
          : oneOf(value.reason, ['second-init', 'wrong-generation', 'out-of-order', 'wrong-format']));
    default: return false;
  }
}

/** Removes bad points without losing contact or clear-prediction packets. Valid arrays keep their identity. */
export function filterPaintSamples(command: PaintRuntimeCommand, discarded: (count: number) => void): PaintRuntimeCommand {
  if (command.type !== 'begin' && command.type !== 'samples' && command.type !== 'replace-stroke') {
    return command;
  }

  const samples = filterSamples(command.samples);
  const predicted = command.type === 'samples' && command.predicted ? filterSamples(command.predicted) : undefined;
  const count = command.samples.length - samples.length +
    (command.type === 'samples' ? (command.predicted?.length ?? 0) - (predicted?.length ?? 0) : 0);
  if (!count) {
    return command;
  }

  discarded(count);
  return command.type === 'samples' ? { ...command, samples, predicted } : { ...command, samples };
}

function filterSamples(samples: Sample[]) {
  let valid: Sample[] | undefined;
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    if (!validSample(sample)) {
      valid ??= samples.slice(0, index);
    } else {
      valid?.push(sample);
    }
  }

  return valid ?? samples;
}

function validSample(sample: unknown) {
  if (!record(sample)) {
    return false;
  }

  const { x, y, pressure, time, pointerType, tiltX, tiltY, rotation, tangentialPressure } = sample;
  return finite(x) && finite(y) && finite(pressure) && finite(time) &&
    optional(pointerType, string) && optional(tiltX, finite) && optional(tiltY, finite) &&
    optional(rotation, finite) && optional(tangentialPressure, finite);
}

function validBrush(value: unknown) {
  if (!record(value) || !record(value.stroke)) {
    return false;
  }
  const { stroke, engine } = value;
  return string(value.color) && optional(value.backgroundColor, string) && positive(value.size) &&
    finite(value.hardness) && finite(value.flow) && finite(value.opacity) && positive(value.spacing) &&
    bool(value.pressureSize) && bool(value.pressureFlow) && (value.tool === 'brush' || value.tool === 'eraser') &&
    (value.mixing === 'classic' || value.mixing === 'linear') &&
    oneOf(stroke.mode, ['none', 'studio', 'normal', 'smooth', 'stabilizer']) &&
    finite(stroke.normal) && finite(stroke.smooth) && finite(stroke.stabilizer) && bool(stroke.catchUp) &&
    (engine === undefined || (record(engine) && id(engine.id)));
}

function brushResource(value: unknown) {
  return record(value) && id(value.id) && positiveInteger(value.width) && positiveInteger(value.height) &&
    value.format === 'r8unorm' && value.pixels instanceof Uint8Array;
}

function validCanvas(value: unknown) {
  return (typeof OffscreenCanvas !== 'undefined' && value instanceof OffscreenCanvas) ||
    (typeof HTMLCanvasElement !== 'undefined' && value instanceof HTMLCanvasElement);
}

function validSize(value: unknown) {
  return record(value) && nonnegative(value.width) && nonnegative(value.height);
}

function validCamera(value: unknown) {
  return record(value) && finite(value.x) && finite(value.y) && positive(value.zoom) &&
    finite(value.angle) && bool(value.mirrored);
}

function point(value: unknown) {
  return record(value) && finite(value.x) && finite(value.y);
}

function rect(value: unknown) {
  return record(value) && finite(value.left) && finite(value.top) && nonnegative(value.width) && nonnegative(value.height);
}

function colorSample(value: unknown) {
  return record(value) && (value.source === 'view' || value.source === 'layer') &&
    (value.size === 1 || value.size === 3 || value.size === 5) && bool(value.exact) && optional(value.loupe, positive);
}

function selectionPreview(value: unknown) {
  return record(value) && (value.kind === 'hidden' || (value.kind === 'offset' && point(value.offset)) ||
    (value.kind === 'shape' && oneOf(value.mode, ['replace', 'add', 'subtract', 'intersect']) && list(value.points, point)));
}

function debugProbe(value: unknown) {
  if (!record(value)) {
    return false;
  }
  const pixelRect = (input: unknown) => record(input) && Number.isSafeInteger(input.x) && Number.isSafeInteger(input.y) &&
    counter(input.width) && counter(input.height);
  switch (value.kind) {
    case 'settle': return bool(value.persisted);
    case 'start-intents': return optional(value.history, bool) && optional(value.seed, uint32);
    case 'stop-intents': case 'export-intents': return true;
    case 'replay-intents': return record(value.tape) && optional(value.presented, pixelRect) && optional(value.document, bool);
    case 'document-hash': case 'layer-tile-hashes': return true;
    case 'inject-fault': return oneOf(value.fault, ['device-lost', 'renderer-error', 'storage-error']);
    case 'inspect-pixel': return Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y);
    case 'presented-pixels': case 'composed-pixels': return optional(value.rect, pixelRect);
    case 'layer-pixels':
      return id(value.layerId) && (value.target === 'mask' || value.target === 'pixels') && optional(value.rect, pixelRect);
    default: return false;
  }
}

function layerAction(value: unknown) {
  if (!record(value)) {
    return false;
  }
  const place = (input: unknown) => record(input) && (input.parentId === null || id(input.parentId)) &&
    optional(input.anchorId, id) && (input.side === 'above' || input.side === 'below');
  switch (value.type) {
    case 'add': case 'add-group': return optional(value.place, place);
    case 'group': return list(value.ids, id);
    case 'delete': return value.ids === undefined ? id(value.id) : list(value.ids, id);
    case 'select': return id(value.id) && optional(value.target, (target) => target === 'pixels' || target === 'mask');
    case 'duplicate': case 'merge-down': case 'ungroup': case 'add-mask': case 'delete-mask': case 'apply-mask':
      return id(value.id);
    case 'relocate': return id(value.id) && place(value) && optional(value.clipping, bool);
    case 'move': return id(value.id) && (value.direction === -1 || value.direction === 1);
    case 'reorder': return id(value.id) && Number.isSafeInteger(value.index);
    case 'update-mask': return id(value.id) && record(value.patch) && patchKeys(value.patch, maskPatchFields);
    case 'update': return id(value.id) && record(value.patch) && patchKeys(value.patch, layerPatchFields);
    default: return false;
  }
}

const maskPatchFields = { enabled: bool, linked: bool, inverted: bool };
const layerPatchFields = {
  name: string, visible: bool, opacity: finite, alphaLock: bool, clipping: bool,
  blend: (value: unknown) => oneOf(value, ['normal', 'multiply', 'screen', 'overlay', 'pass-through'])
};

function patchKeys(value: Record<string, unknown>, fields: Record<string, (value: unknown) => boolean>) {
  return Object.keys(value).every((key) => Object.hasOwn(fields, key) && optional(value[key], fields[key]!));
}

function historySource(value: unknown) {
  return record(value) && counter(value.id) && string(value.label) &&
    list(value.layers, (layer) => record(layer) && id(layer.id) && layer.tiles instanceof Map);
}

function liveState(value: unknown) {
  return record(value) && id(value.activeId) && bool(value.linearBlending) &&
    list(value.layers, (layer) => record(layer) && id(layer.id) && string(layer.name) && bool(layer.visible) && finite(layer.opacity)) &&
    list(value.tiles, (tile) => record(tile) && id(tile.layerId) && string(tile.key) &&
      (tile.bytes === null || tile.bytes instanceof Uint8Array));
}

function operationKind(value: unknown) {
  return oneOf(value, ['stroke', 'edit', 'selection', 'layer', 'import', 'live', 'history']);
}

function milestone(value: unknown) {
  if (!record(value) || !positiveInteger(value.generation) || !positiveInteger(value.opId) ||
    !operationKind(value.kind) || !counter(value.revision) ||
    !(value.requestId === undefined ? positiveInteger(value.ingressSeq) : id(value.requestId) && value.ingressSeq === undefined)) {
    return false;
  }
  switch (value.milestone) {
    case 'accepted': return bool(value.preview);
    case 'committed': return true;
    case 'rejected': case 'rolled-back': return optional(value.reason, string);
    case 'hashed': return string(value.documentHash);
    case 'presented': return counter(value.rendererEpoch);
    case 'presentation-skipped':
      return counter(value.rendererEpoch) && oneOf(value.reason, ['no-primary', 'device-lost', 'failed', 'closed']);
    case 'durable': return counter(value.saveVersion) && counter(value.savedRevision);
    case 'durability-skipped':
      return counter(value.saveVersion) && counter(value.savedRevision) && oneOf(value.reason, ['memory', 'failed', 'closed', 'lease-lost']);
    default: return false;
  }
}

function result(value: unknown) {
  return record(value) && (value.ok === true ? 'value' in value : value.ok === false && string(value.error));
}

/** Checks for the data objects used in control payloads. */
export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Sequence numbers and generations start at one. */
export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function uint32(value: unknown) { return counter(value) && value <= 0xffff_ffff; }

function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function nonnegative(value: unknown) { return finite(value) && value >= 0; }
function positive(value: unknown) { return finite(value) && value > 0; }
function string(value: unknown): value is string { return typeof value === 'string'; }
function bool(value: unknown): value is boolean { return typeof value === 'boolean'; }
function id(value: unknown): value is string { return typeof value === 'string' && value.length > 0; }
function oneOf(value: unknown, choices: readonly string[]) { return string(value) && choices.includes(value); }
function optional(value: unknown, check: (value: unknown) => boolean) { return value === undefined || check(value); }
function list(value: unknown, check: (value: unknown) => boolean) {
  if (!Array.isArray(value)) {
    return false;
  }
  for (const entry of value) {
    if (!check(entry)) {
      return false;
    }
  }
  return true;
}
