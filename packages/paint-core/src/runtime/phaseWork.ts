import type { CanvasTargetValue } from '../composition/contracts';
import type { RuntimeClock } from './context';
import type { RuntimeInput } from './middleware';

/** An admitted command and its original correlation, even when its samples absorb later packets. */
export type CommandBatch = RuntimeInput;

/** Work accepted by the kernel. Timer messages carry the identity needed to check whether they are still due. */
export type PhaseWork = SerialWork | InlineWork;

/** Work that must take its turn behind the previous command. */
export type SerialWork =
  | { kind: 'command'; batch: CommandBatch }
  | { kind: 'stroke-idle'; generation: number; previousTime: number }
  | { kind: 'gpu-loss' }
  | { kind: 'target'; id: string; target: CanvasTargetValue | undefined }
  | { kind: 'redraw' | 'warm-frame' }
  | { kind: 'autosave' }
  | { kind: 'save-view'; timer: ReturnType<RuntimeClock['setTimeout']> }
  | { kind: 'shutdown' };

/** Clock work that can run while the queue waits. It cannot mutate the document or submit a frame. */
type InlineWork =
  | { kind: 'selection-frame' | 'collect' }
  | { kind: 'folder-progress'; poll: FolderPoll; done: boolean };

/** Identifies the active folder write's polling clock. */
export type FolderPoll = { timer?: ReturnType<RuntimeClock['setTimeout']> };
