import { restoreFeatureData } from '../composition/documentFeature';
import { emptySelection } from '../selectionMask';
import { snapshotDocument, type restoreDocument } from '../storage';
import { reset } from './editService';
import { dirtyDocumentLayers } from './receiptDocument';
import type { RuntimeState } from './runtimeState';
import { changeSelection } from './selectionService';
import { markUnsaved, requireStore, scheduleSave } from './storageService';
import type { EditTransaction } from './transactions';
import { scheduleDraw, status, syncBlending } from './viewportService';

/** Publishes captured document state, schedules render and persistence, then wakes derived observers. */
export function publishCommit(runtime: RuntimeState) {
  markUnsaved(runtime);
  runtime.document.persist(requireStore(runtime).capture);
  status(runtime);
  scheduleSave(runtime);
  scheduleDraw(runtime);
  for (const observer of runtime.observers.values()) {
    observer.changed();
  }
}

/** Installs a fully staged drawing and publishes its commit before preparing renderer-derived data. */
export async function replaceDrawing(runtime: RuntimeState, next: ReturnType<typeof restoreDocument>, op: EditTransaction) {
  const { document, frame, post, transactions, view } = runtime;
  await transactions.interrupt('replace-drawing');
  changeSelection(runtime, emptySelection);
  const before = document.nodes;
  replaceDocument(runtime, next);
  op.complete('committed', dirtyDocumentLayers(before, document.nodes, [], true));
  syncBlending(runtime);
  view.camera = next.camera;
  reset(runtime);
  publishCommit(runtime);
  frame.renderer?.reset();
  await frame.renderer?.prepareOverview(document.layers);
  post({ type: 'restored', camera: view.camera, features: reportedFeatures(runtime) });
}

/** Restores hierarchical document state from a loaded drawing. */
export function replaceDocument({ document, modules }: RuntimeState, next: ReturnType<typeof restoreDocument>) {
  document.replace(next.nodes, next.activeId, next.linearBlending, next.psdIdentity, next.maskTarget,
    restoreFeatureData(modules.features, next.features));
}

/** Captures the current drawing and camera for persistence, export or replay. */
export function snapshot({ document, view }: RuntimeState) {
  return snapshotDocument(
    document.nodes, document.activeId, view.camera, document.features, document.linearBlending(),
    document.psdIdentity(), document.activeTarget.type === 'mask'
  );
}

/** Projects the registered document feature values into a state event. */
export function reportedFeatures({ document, modules }: RuntimeState) {
  return Object.fromEntries(modules.features.map(({ id }) => [id, document.features[id]]));
}
