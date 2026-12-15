import { gpuError, type GpuError } from '@app-game/solid-gpu/errors';
import type { GpuRoot } from '@app-game/solid-gpu/gpu/createGpuRoot';
import { err, ok } from 'neverthrow';
import tgpu from 'typegpu';

/**
 * The page's one GPU device and TypeGPU root, requested on the first call and shared by every demo, so a gallery of
 * GPU previews costs one device. It lives as long as the page. A lost device aborts the root's `signal`, and the next
 * call requests a new one. Rejects without WebGPU or an adapter.
 */
export function sharedGpu(): Promise<GpuRoot> {
  current ??= requestRoot().catch((error: unknown) => {
    current = undefined;
    throw error;
  });
  return current;
}

let current: Promise<GpuRoot> | undefined;

async function requestRoot(): Promise<GpuRoot> {
  if (!globalThis.navigator?.gpu) {
    throw new Error('WebGPU is unavailable in this browser');
  }

  const root = await tgpu.init();
  const abort = new AbortController();
  let failure: GpuError | undefined;

  void root.device.lost.then((info) => {
    failure = gpuError('lost', info.message || 'WebGPU device lost', info);
    abort.abort();
    current = undefined;
  });

  return {
    root,
    device: root.device,
    signal: abort.signal,
    checkActive: () => (failure ? err(failure) : ok())
  };
}
