import { restoreFeatureData } from '../composition/documentFeature';
import { snapshotDocument, type restoreDocument } from '../storage';
import type { RuntimeState } from './runtimeState';

/** Publishes a settled edit, capturing its tiles unless the caller already pinned them. */
export function publishCommit({ emit }: Pick<RuntimeState, 'emit'>, captured = false) {
  emit({ captureCommit: captured ? undefined : true, statusChanged: true, frameDirty: true, saveDue: true, observersChanged: true });
}

/** Restores hierarchical document state from a loaded drawing. */
export function replaceDocument({ document, modules }: Pick<RuntimeState, 'document' | 'modules'>, next: ReturnType<typeof restoreDocument>) {
  document.replace(next.nodes, next.activeId, next.linearBlending, next.psdIdentity, next.maskTarget,
    restoreFeatureData(modules.features, next.features), next.psdSource);
}

/** Captures the current drawing and camera for persistence, export or replay. */
export function snapshot({ document, view }: {
  document: Pick<RuntimeState['document'], 'nodes' | 'activeId' | 'features' | 'linearBlending' | 'psdIdentity' | 'activeTarget' | 'psdSource'>;
  view: Pick<RuntimeState['view'], 'camera'>;
}) {
  return snapshotDocument(
    document.nodes, document.activeId, view.camera, document.features, document.linearBlending(),
    document.psdIdentity(), document.activeTarget.type === 'mask', document.psdSource
  );
}

/** Projects the registered document feature values into a state event. */
export function reportedFeatures({ document, modules }: Pick<RuntimeState, 'document' | 'modules'>) {
  return Object.fromEntries(modules.features.map(({ id }) => [id, document.features[id]]));
}
