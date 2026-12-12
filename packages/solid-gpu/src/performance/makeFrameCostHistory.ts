/**
 * Keeps the costs of the latest `capacity` presented frames, oldest first. Every recorded frame counts, including
 * single on-demand frames; only frames drawn back to back also carry the interval that frame rate derives from.
 */
export function makeFrameCostHistory(capacity: number) {
  const samples: FrameCostSample[] = [];
  let previous: number | undefined;

  return {
    /** Recorded frames, oldest first. The array and its samples change as frames are recorded and GPU work settles. */
    samples: samples as readonly FrameCostSample[],

    /**
     * Records a presented frame with its main-thread cost and returns its sample, whose `gpuMs` the caller fills in once
     * the GPU finishes. A frame whose `delta` is zero, after idle, resume or an out-of-band redraw, has no interval.
     */
    record(frame: FrameStart, cpuMs: number) {
      const sample: FrameCostSample = {
        timestamp: frame.timestamp,
        cpuMs,
        intervalMs: frame.delta > 0 && previous !== undefined ? frame.timestamp - previous : undefined
      };

      previous = frame.timestamp;
      samples.push(sample);

      if (samples.length > capacity) {
        samples.shift();
      }

      return sample;
    },

    /** Forgets every recorded frame; the next frame has no interval. */
    reset() {
      samples.length = 0;
      previous = undefined;
    }
  };
}

/** When a frame started, as a frame loop reports it. */
export type FrameStart = {
  /** The frame's start on the `performance.now()` clock, in milliseconds. */
  timestamp: number;
  /** Time since the previous frame; zero when the loop paused before this frame. */
  delta: number;
};

/** One presented frame's cost. */
export type FrameCostSample = {
  /** The frame's start on the `performance.now()` clock, in milliseconds. */
  timestamp: number;
  /** Main-thread milliseconds from the frame's start until its commands were submitted. */
  cpuMs: number;
  /** Milliseconds from submission until the GPU finished the queue's work; undefined until then. */
  gpuMs?: number;
  /** Age of the oldest new input when the completed frame reached its caller. */
  oldestInputAgeMs?: number;
  /** Age of the newest fully processed input when its first completed frame reached the caller. */
  processedInputAgeMs?: number;
  /** Milliseconds since the previous frame when the loop ran without pausing in between. */
  intervalMs?: number;
};

/**
 * Summarizes a history: the latest frame's total cost, the cost range over the history, and the frame rate of the
 * trailing run of back-to-back frames, which is undefined when the latest frame followed idle.
 */
export function summarizeFrameCosts(samples: readonly FrameCostSample[]) {
  const costs = samples.map(frameCost);
  const run: number[] = [];

  for (let index = samples.length - 1; index >= 0 && run.length < fpsFrames; index--) {
    const interval = samples[index]!.intervalMs;

    if (interval === undefined) {
      break;
    }

    run.push(interval);
  }

  const meanInterval = run.reduce((total, interval) => total + interval, 0) / run.length;

  return {
    latestMs: costs.at(-1),
    minMs: costs.length > 0 ? Math.min(...costs) : undefined,
    maxMs: costs.length > 0 ? Math.max(...costs) : undefined,
    fps: run.length > 0 && meanInterval > 0 ? 1000 / meanInterval : undefined
  };
}

/** Total milliseconds of main-thread and known GPU work for a frame. */
export function frameCost(sample: FrameCostSample) {
  return sample.cpuMs + (sample.gpuMs ?? 0);
}

/** Frame rate averages at most this many trailing intervals, about half a second at 60 Hz. */
const fpsFrames = 30;
