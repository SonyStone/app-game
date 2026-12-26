import type { PaintModules } from '../composition/contracts';
import type { Camera } from '../camera';
import type { PaintConnectionEvent, PaintRuntimeCommand } from '../protocol';
import type { TileData } from '../tilePixels';
import type { MutationPolicy } from './mutationPolicy';
import type { RuntimeState, SelectionState, StrokeState, ViewState } from './runtimeState';
import type { StrokeHooks } from './strokeService';
import type { createEditTransactions } from './transactions';
import type { ViewportHooks } from './viewportService';
import type { shownLayers } from './editService';

/** Normalized input at ingress or dispatch. Dispatch may carry a batch formed from several inputs. */
export type RuntimeInput = {
  generation: number;
  seq: number;
  command: PaintRuntimeCommand;
  /** A host has already validated this payload independently of the wire envelope. */
  validated: boolean;
};

/** State to restore while opening a runtime, before it accepts its first edit. */
export type RuntimeInitialState = {
  camera: Camera;
  controls?: {
    viewport: Pick<ViewState, 'pixelView' | 'maskOverlay' | 'maskPaint'>;
    selection: Pick<SelectionState, 'selection' | 'clipboard' | 'selectionPreview' | 'selectionAnimate'>;
    stroke: Pick<StrokeState, 'liveTail' | 'adaptiveQuality'> & {
      resources: Parameters<ReturnType<PaintModules['resources']>['put']>[0][];
    };
  };
  revisions?: Parameters<RuntimeState['document']['restoreRevisions']>[0];
  lastOpId?: number;
};

/** Live read views and command-scoped actions available to diagnostic middleware. */
export type MiddlewareHost = Pick<RuntimeState, 'post' | 'clock' | 'failure' | 'lifetime'> & {
  document: Readonly<Pick<RuntimeState['document'], 'nodes' | 'activeId' | 'activeTarget' | 'effectCoverage' | 'features' |
    'revision' | 'layerRevision' | 'linearBlending' | 'psdIdentity' | 'psdSource' | 'history' | 'node'>>;
  modules: Readonly<PaintModules>;
  frame: Readonly<Pick<RuntimeState['frame'], 'renderer' | 'lost' | 'redraw' | 'previousFrame'>>;
  view: Readonly<Pick<ViewState, 'canvas' | 'camera' | 'size' | 'dpr' | 'primaryAttached' | 'pixelView' | 'maskOverlay' | 'maskPaint'>>;
  save: Readonly<Pick<RuntimeState['save'], 'tileStore' | 'pendingSaves' | 'viewTimer' | 'saved'>>;
  stroke: Readonly<Pick<StrokeState, 'strokeSession' | 'liveTail' | 'adaptiveQuality'>> & Pick<StrokeState, 'latest'>;
  selection: Readonly<Pick<SelectionState, 'selection' | 'clipboard' | 'selectionPreview' | 'selectionAnimate' | 'editingSelection'>>;
  transactions: Readonly<Pick<ReturnType<typeof createEditTransactions>, 'active' | 'lastOpId' | 'whenReceiptsReady'>>;
  /** Waits for observer work triggered by earlier commands. */
  whenObserversIdle: () => Promise<unknown>;
  shownLayers: () => ReturnType<typeof shownLayers>;
  /** Draws a dirty frame while the probe holds the queue and waits for its fence. */
  flushFrame: () => Promise<void>;
  saveView: () => Promise<void>;
  /** Saves now, optionally invalidating the checkpoint after a probe arms an injected failure. */
  saveCheckpoint: (injectFailure?: () => void) => Promise<void>;
  publishStatus: () => void;
};

/** Wraps the kernel at admission, ordered dispatch and event publication. All hooks are optional. */
export type PaintRuntimeMiddleware = {
  /** Gives diagnostic middleware live read views and explicit actions once the kernel is assembled. */
  connect?: (host: MiddlewareHost) => void;
  /** Runs before controls apply or strokes batch. A fence can retain the continuation to resume admission later. */
  admit?: (input: RuntimeInput, next: () => void) => void;
  /** Runs in the command queue. Awaiting the continuation fences completion of that dispatch. */
  dispatch?: (input: RuntimeInput, next: (policy?: MutationPolicy) => void | Promise<void>) => void | Promise<void>;
  /** Transforms an event immediately before it is sent to the host. */
  publish?: (event: PaintConnectionEvent) => PaintConnectionEvent;
  /** Returns true when the host wants warnings about dropped input. */
  traceIngress?: () => boolean;
  /** Overrides the immediate/queued view decision for this input. */
  queueView?: (seq: number) => boolean;
  /** Subscribes to detailed edit milestones on the wire. */
  detailedMilestones?: () => boolean;
  /** Cancels out-of-queue work as soon as teardown is requested. */
  stop?: () => void;
  /** Runs after saving and before graceful teardown. */
  beforeClose?: () => Promise<void>;
  /** Releases extension-owned state before the document's resources are released. */
  dispose?: () => void;
  /** Supplies the IDs used by new document planes. */
  allocateId?: () => string;
  /** Decorates the per-runtime brush cache before any resources can be admitted. */
  wrapResources?: (resources: ReturnType<PaintModules['resources']>) => ReturnType<PaintModules['resources']>;
  /** Restores view, controls and counters during initialization. */
  initialState?: RuntimeInitialState;
  /** Allows a feature update to leave an active stroke open. */
  interruptOnFeature?: false;
  stroke?: StrokeHooks;
  viewport?: ViewportHooks;
  /** Observes background writes that may outlive their initiating queue task. */
  onWriteStarted?: (pending: Promise<void>) => void;
  prepareReceipt?: Parameters<typeof createEditTransactions>[0]['prepareReceipt'];
  /** Tile versions pinned by in-flight middleware work. */
  pinnedTiles?: () => Iterable<TileData>;
};
