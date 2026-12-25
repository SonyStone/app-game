import type { CanvasTargetValue } from '../composition/contracts';
import type { Camera } from '../camera';
import type { RuntimeClock } from './context';
import type { RuntimeInput } from './middleware';

/** Work accepted by the kernel. Timer messages carry the identity needed to check whether they are still due. */
export type PhaseWork =
  | { kind: 'command'; batch: RuntimeInput }
  | { kind: 'stroke-idle'; generation: number; previousTime: number }
  | { kind: 'gpu-loss' }
  | { kind: 'target'; id: string; target: CanvasTargetValue | undefined }
  | { kind: 'redraw' | 'warm-frame' }
  | { kind: 'autosave' }
  | { kind: 'effects' }
  | { kind: 'save-view'; timer: ReturnType<RuntimeClock['setTimeout']> }
  | { kind: 'shutdown' };

/** Clock work that can run while the queue waits. It cannot mutate the document or submit a frame. */
export type ClockWork =
  | { kind: 'selection-frame' | 'collect' }
  | { kind: 'folder-progress'; poll: FolderPoll; done: boolean };

/** Identifies the active folder write's polling clock. */
export type FolderPoll = { timer?: ReturnType<RuntimeClock['setTimeout']> };

/** Effects emitted together at a command's publication boundary, before it can reply or suspend again. */
export type PhaseEffects = {
  /** Pin committed pixels before publishing state or allowing another input to inspect them. */
  captureCommit?: true;
  /** The next presentation should update the mask overlay. Set separately from status for Add Mask. */
  maskOverlay?: boolean;
  camera?: Camera;
  blendingChanged?: true;
  frameDirty?: true;
  saveDue?: true;
  viewChanged?: true;
  statusChanged?: true;
  observersChanged?: true;
};

/** Requests a frame fence inside the current command. Each reason identifies a latency or readback boundary. */
export type InlineFrame = 'stroke-progress' | 'stroke-packet' | 'stroke-idle' | 'preview-acceptance' | 'exact-export';
