import type { PaintRuntimeCommand } from '../protocol';
import { documentOperations } from './documentOperations';

/** Interaction state is owned by the UI controller until a preview opens, and by its transaction in the runtime. */
export type ActiveModal = 'none' | 'transform' | 'localUndo' | 'selectionEdit' | 'stroke' | 'editPreview';

/** Module edit previews with their own editor-side controls. */
export type PreviewModal = Extract<ActiveModal, 'transform' | 'localUndo'>;

/** Operations declare how they participate in modal arbitration. */
export type ModalOperation = {
  readonly modal:
    | 'edit' | 'undo' | 'history' | 'safe' | 'view' | 'selection' | 'selection-outline' | 'replace' | 'sample'
    | 'transform-contact' | 'start-preview';
};

/** A host may proceed, refuse the request, or cancel the named preview in place of Undo. */
export type ModalEditDecision =
  | { action: 'allow'; cancelSelectionGesture?: true }
  | { action: 'refuse'; reason: string }
  | { action: 'cancel'; modal: 'localUndo' | 'transform'; reason: string };

/** Both hosts use the same admission rules. The UI may also have a pending selection edit or a tool gesture. */
export function modalEditPolicy({ modal }: ModalOperation, active: ReadonlySet<ActiveModal>): ModalEditDecision {
  if (modal === 'undo' && active.has('localUndo')) {
    return { action: 'cancel', modal: 'localUndo', reason: 'Local Undo canceled.' };
  }

  if (active.has('transform')) {
    if (modal === 'undo') {
      return { action: 'cancel', modal: 'transform', reason: 'Transform canceled.' };
    }

    if (modal !== 'safe' && modal !== 'view' && modal !== 'sample' && modal !== 'transform-contact' &&
        modal !== 'selection-outline') {
      return { action: 'refuse', reason: 'Apply or cancel the transform before making this edit.' };
    }
  }

  if (active.has('selectionEdit') && modal !== 'view' && modal !== 'selection' && modal !== 'selection-outline') {
    return { action: 'refuse', reason: 'Wait for the selection edit to finish.' };
  }

  if (active.has('stroke') && modal === 'start-preview') {
    return { action: 'refuse', reason: 'Lift the pen before starting a preview.' };
  }

  if (modal === 'transform-contact' && !active.has('transform')) {
    return { action: 'refuse', reason: 'There is no active transform.' };
  }

  return modal === 'replace' ? { action: 'allow', cancelSelectionGesture: true } : { action: 'allow' };
}

/** Whether a touch history gesture has an available action, including Undo that only closes a preview. */
export function canTapHistory(operation: ModalOperation, active: ReadonlySet<ActiveModal>, hasStep: boolean): boolean {
  const decision = modalEditPolicy(operation, active);
  return decision.action === 'cancel' || (decision.action === 'allow' && hasStep);
}

/** Admission for streams, control packets and commands used by direct runtime fixtures. */
export function commandModalOperation(type: RawCommandTag): ModalOperation {
  return { modal: commandModalIntents[type] };
}

type RawCommandTag = Exclude<PaintRuntimeCommand['type'], 'operation'>;

const commandModalIntents = {
  init: 'edit',
  dispose: 'edit',
  begin: 'edit',
  samples: 'edit',
  end: 'edit',
  'replace-stroke': 'edit',
  edit: 'edit',
  save: 'edit',
  checkpoint: 'edit',
  warm: 'edit',
  receipts: 'edit',
  'debug-probe': 'edit',
  'brush-command': 'edit',
  'brush-resources': 'edit',
  'pick-color': 'edit',
  'layers-at': 'edit',
  'blend-pictures': 'edit',
  'live-list': 'edit',
  'live-read': 'edit',
  'live-apply': 'edit',
  'pixel-view': 'edit',
  'watch-regions': 'edit',
  'layer-thumbnails': 'edit',
  'mask-overlay': documentOperations.maskOverlay.modal,
  'mask-paint': documentOperations.maskPaint.modal,
  undo: documentOperations.undo.modal,
  redo: documentOperations.redo.modal,
  view: 'view',
  'selection-view': 'view',
  debug: 'view',
  'live-tail': 'view',
  selection: documentOperations.selectionPixels.modal,
  'adaptive-quality': 'safe',
  diagnostics: 'safe',
  telemetry: 'safe',
  download: documentOperations.download.modal,
  png: documentOperations.png.modal,
  psd: documentOperations.psd.modal,
  cancel: documentOperations.cancelStroke.modal,
  import: documentOperations.import.modal,
  layer: documentOperations.layer.modal,
  'history-source': documentOperations.historySource.modal,
  blending: documentOperations.blending.modal,
  folder: documentOperations.folder.modal,
  feature: documentOperations.feature.modal,
  recover: 'replace'
} satisfies Record<RawCommandTag, ModalOperation['modal']>;

/** Worker events that reach a preview boundary, including commands with no document mutation of their own. */
export type EditInterrupt =
  | 'begin' | 'end' | 'cancel' | 'replace-stroke' | 'redraw-stroke' | 'stroke-failed' | 'brush-command'
  | 'undo' | 'redo' | 'layer' | 'layer-changed' | 'edit' | 'selection' | 'selection-outline' | 'live-apply' | 'stale-preview'
  | 'checkpoint' | 'save' | 'download' | 'png' | 'psd' | 'pick-color' | 'feature' | 'history-source' | 'blending'
  | 'replace-drawing' | 'gpu-loss' | 'recover' | 'dispose' | 'terminate';

/** Whether a worker boundary commits the current interaction, rolls it back, or refuses the incoming command. */
export type InterruptPolicy = 'commit' | 'rollback' | 'block';

/**
 * Resolves transaction effects separately from admission. Boundaries include runtime events such as GPU loss, and
 * one admitted operation can hit multiple boundaries. A layer action can finish a stroke before editing the tree
 * and roll back a preview only after the tree changes.
 */
export function interruptionPolicy(
  active: ActiveModal, reason: EditInterrupt, fallback: InterruptPolicy
): InterruptPolicy | undefined {
  if (active === 'none') {
    return undefined;
  }

  if (boundaryRefusal(active, reason)) {
    return 'block';
  }

  if (active === 'transform' && reason === 'selection-outline') {
    return undefined;
  }

  const rule = interruptions[reason];
  const effect = active === 'stroke' ? rule.stroke : rule.preview;
  return effect === 'default' ? fallback : effect;
}

/** Matches user-input boundaries to the same admission rule used before posting their commands. */
export function boundaryRefusal(active: ActiveModal, reason: EditInterrupt): string | undefined {
  const operation = boundaryOperations[reason];
  if (operation) {
    const decision = modalEditPolicy(operation, new Set([active]));
    if (decision.action === 'refuse') {
      return decision.reason;
    }
  }
}

const boundaryOperations: Partial<Record<EditInterrupt, ModalOperation>> = {
  begin: { modal: 'edit' },
  redo: documentOperations.redo,
  layer: documentOperations.layer,
  edit: { modal: 'edit' },
  selection: documentOperations.selectionPixels,
  'selection-outline': { modal: 'selection-outline' },
  'history-source': documentOperations.historySource,
  blending: documentOperations.blending
};

type InterruptionRule = Readonly<Record<'stroke' | 'preview', InterruptPolicy | 'default' | undefined>>;
const ordinary: InterruptionRule = { stroke: 'default', preview: 'default' };
const read: InterruptionRule = { stroke: 'default', preview: undefined };
const abortStroke: InterruptionRule = { stroke: 'rollback', preview: undefined };
const abortAll: InterruptionRule = { stroke: 'rollback', preview: 'rollback' };
const history: InterruptionRule = { stroke: 'rollback', preview: 'default' };
const invalidated: InterruptionRule = { stroke: undefined, preview: 'rollback' };

const interruptions = {
  begin: ordinary,
  end: read,
  cancel: abortStroke,
  'replace-stroke': abortStroke,
  'redraw-stroke': ordinary,
  'stroke-failed': abortStroke,
  'brush-command': { stroke: 'block', preview: undefined },
  undo: history,
  redo: history,
  layer: read,
  'layer-changed': invalidated,
  edit: ordinary,
  selection: ordinary,
  'selection-outline': ordinary,
  'live-apply': ordinary,
  'stale-preview': invalidated,
  checkpoint: read,
  save: read,
  download: read,
  png: read,
  psd: read,
  'pick-color': read,
  feature: read,
  'history-source': ordinary,
  blending: ordinary,
  'replace-drawing': abortAll,
  'gpu-loss': abortStroke,
  recover: abortStroke,
  dispose: ordinary,
  terminate: abortAll
} satisfies Record<EditInterrupt, InterruptionRule>;
