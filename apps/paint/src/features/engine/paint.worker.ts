import { isWorkerShutdown } from '@app-game/solid-gpu/worker/workerProtocol';
import { createStudioRuntime } from './studioRuntime';

/**
 * Runs the Studio engine with the OffscreenCanvas supplied by `init`. The runtime closes the worker after saving
 * on `dispose`. On `workerShutdown` it releases GPU and storage resources within the transport's grace period.
 */
const runtime = createStudioRuntime(
  (event) => self.postMessage(event),
  () => self.close(),
  undefined,
  { postEnvelope: (event) => self.postMessage(event) }
);

self.onmessage = ({ data }: MessageEvent<unknown>) => {
  if (isWorkerShutdown(data)) {
    runtime.terminate();
    return;
  }

  runtime.receive(data);
};
