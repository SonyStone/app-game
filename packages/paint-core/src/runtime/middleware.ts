import type { PaintModules } from '../composition/contracts';
import type { Camera } from '../camera';
import type { PaintConnectionEvent, PaintRuntimeCommand } from '../protocol';
import type { TileData } from '../tilePixels';
import type { MutationPolicy } from './mutationPolicy';
import type { RuntimeState, SelectionState, StrokeState, ViewState } from './runtimeState';
import type { StrokeHooks } from './strokeService';
import type { createEditTransactions } from './transactions';
import type { ViewportHooks } from './viewportService';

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

/** Wraps the kernel at admission, ordered dispatch and event publication. All hooks are optional. */
export type PaintRuntimeMiddleware = {
  connect?: (runtime: RuntimeState) => void;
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
