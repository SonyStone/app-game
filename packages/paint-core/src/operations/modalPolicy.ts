import type { PaintRuntimeCommand } from '../protocol';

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

/** Temporary adapter for commands still outside the operation registry. */
export function commandModalOperation(type: PaintRuntimeCommand['type']): ModalOperation {
  return { modal: commandModalIntents[type] ?? 'edit' };
}

const commandModalIntents: Partial<Record<PaintRuntimeCommand['type'], ModalOperation['modal']>> = {
  undo: 'undo',
  redo: 'history',
  view: 'view',
  'selection-view': 'view',
  debug: 'view',
  'live-tail': 'view',
  selection: 'selection',
  'adaptive-quality': 'safe',
  diagnostics: 'safe',
  telemetry: 'safe',
  download: 'safe',
  png: 'safe',
  cancel: 'safe',
  import: 'replace',
  recover: 'replace'
};

/** Worker events that reach a preview boundary, including commands with no document mutation of their own. */
export type EditInterrupt =
  | 'begin' | 'end' | 'cancel' | 'replace-stroke' | 'stroke-failed' | 'brush-command'
  | 'undo' | 'redo' | 'layer' | 'layer-changed' | 'edit' | 'selection' | 'selection-outline' | 'live-apply' | 'stale-preview'
  | 'checkpoint' | 'save' | 'download' | 'png' | 'psd' | 'pick-color' | 'feature' | 'history-source' | 'blending'
  | 'replace-drawing' | 'gpu-loss' | 'recover' | 'dispose' | 'terminate';

/** Whether a worker boundary commits the current interaction, rolls it back, or refuses the incoming command. */
export type InterruptPolicy = 'commit' | 'rollback' | 'block';

/** Resolves worker preview boundaries. An admitted layer action can invalidate a preview only if the tree changes. */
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
  redo: { modal: 'history' },
  layer: { modal: 'edit' },
  edit: { modal: 'edit' },
  selection: { modal: 'selection' },
  'selection-outline': { modal: 'selection-outline' },
  'history-source': { modal: 'edit' },
  blending: { modal: 'edit' }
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
