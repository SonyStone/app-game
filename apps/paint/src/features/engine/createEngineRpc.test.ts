// @vitest-environment jsdom
import { err, ok, type Result } from 'neverthrow';
import { createRoot, flush } from 'solid-js';
import { afterEach, expect, it, vi } from 'vitest';
import { brushError, engineError, type PaintError } from '../../shared/errors';
import { createEngineRpc } from './createEngineRpc';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.useRealTimers();
});

it('correlates replies by request id and ignores unrelated or repeated replies', async () => {
  const { rpc, posted, post } = setup();
  const first = rpc.request('command', post);
  expect(rpc.isBusy('command')).toBe(true);
  rpc.receive('unrelated', { ok: true, value: 'other' });
  rpc.receive(posted[0]!, { ok: false, error: 'Unsupported' });
  rpc.receive(posted[0]!, { ok: true, value: 'late duplicate' });
  expect(await first).toEqual(err(brushError('command', 'Unsupported')));
  expect(rpc.isBusy('command')).toBe(false);

  const second = rpc.request('command', post);
  rpc.receive(posted[1]!, { ok: true, value: 'done' });
  expect(await second).toEqual(ok('done'));
});

it('ignores a reply for an unknown request id without disturbing outstanding calls', async () => {
  const { rpc, posted, post } = setup();
  rpc.receive('missing-before-any-request', { ok: true, value: 'ghost' });
  expect(rpc.pendingCount()).toBe(0);

  const pending = rpc.request('export', post);
  rpc.receive('unknown-id', { ok: false, error: 'Ignored' });
  expect(rpc.pendingCount()).toBe(1);
  expect(rpc.isBusy('export')).toBe(true);

  rpc.receive(posted[0]!, { ok: true, value: 42 });
  expect(await pending).toEqual(ok(42));
  expect(rpc.pendingCount()).toBe(0);
});

it('reports transport failures without leaving the request outstanding', async () => {
  const { rpc } = setup();
  const failure = engineError('stopped', 'Cannot clone command');
  expect(await rpc.request('command', () => err(failure))).toEqual(err(failure));
  expect(rpc.isBusy('command')).toBe(false);
  expect(rpc.pendingCount()).toBe(0);
});

it('frees the caller on timeout, delivers a late reply to a same-key retry and runs onReply once', async () => {
  vi.useFakeTimers();
  const { rpc, posted, post } = setup();
  const onReply = vi.fn();
  const first = rpc.request('resources', post, { key: 'tip', onReply });
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await first)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'timeout' });
  expect(rpc.isBusy('resources')).toBe(false);

  const retry = rpc.request('resources', post, { key: 'tip', onReply });
  expect(posted).toHaveLength(1);
  rpc.receive(posted[0]!, { ok: true, value: 'uploaded' });
  expect(await retry).toEqual(ok('uploaded'));
  expect(onReply).toHaveBeenCalledExactlyOnceWith('uploaded');
});

it('applies a per-call timeout override without changing the default timeout', async () => {
  vi.useFakeTimers();
  const { rpc, posted, post } = setup();
  const slow = rpc.request('import', post, { timeoutMs: 5_000 });
  const normal = rpc.request('command', post);

  await vi.advanceTimersByTimeAsync(1_000);
  expect((await normal)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'timeout' });
  expect(rpc.isBusy('command')).toBe(false);
  expect(rpc.isBusy('import')).toBe(true);

  await vi.advanceTimersByTimeAsync(3_999);
  expect(rpc.isBusy('import')).toBe(true);

  rpc.receive(posted[0]!, { ok: true, value: undefined });
  expect(await slow).toEqual(ok(undefined));
  expect(rpc.isBusy('import')).toBe(false);
});

it('tracks busy, isBusy and pendingCount independently per kind', async () => {
  const { rpc, posted, post } = setup();
  expect(rpc.busy('command')).toBe(false);
  expect(rpc.busy('export')).toBe(false);

  const command = rpc.request('command', post);
  expect(rpc.isBusy('command')).toBe(true);
  expect(rpc.isBusy('export')).toBe(false);
  flush();
  expect(rpc.busy('command')).toBe(true);
  expect(rpc.busy('export')).toBe(false);
  expect(rpc.pendingCount()).toBe(1);
  expect(rpc.pendingCount('command')).toBe(1);
  expect(rpc.pendingCount('export')).toBe(0);

  const exported = rpc.request('export', post);
  expect(rpc.isBusy('export')).toBe(true);
  flush();
  expect(rpc.busy('export')).toBe(true);
  expect(rpc.pendingCount()).toBe(2);
  expect(rpc.pendingCount('export')).toBe(1);

  rpc.receive(posted[0]!, { ok: true, value: 'ok' });
  expect(await command).toEqual(ok('ok'));
  flush();
  expect(rpc.busy('command')).toBe(false);
  expect(rpc.busy('export')).toBe(true);
  expect(rpc.pendingCount('command')).toBe(0);
  expect(rpc.pendingCount('export')).toBe(1);

  rpc.receive(posted[1]!, { ok: false, error: 'Disk full' });
  expect(await exported).toEqual(err(engineError('failed', 'Disk full')));
  flush();
  expect(rpc.busy('export')).toBe(false);
  expect(rpc.pendingCount()).toBe(0);
});

it('keeps a kind busy across two requests started in one event before Solid flushes', async () => {
  const { rpc, posted, post } = setup();
  const first = rpc.request('command', post);
  const second = rpc.request('command', post);
  expect(rpc.isBusy('command')).toBe(true);
  rpc.receive(posted[0]!, { ok: true, value: 'first' });
  await first;
  expect(rpc.isBusy('command')).toBe(true);
  rpc.receive(posted[1]!, { ok: true, value: 'second' });
  await second;
  expect(rpc.isBusy('command')).toBe(false);
});

it('forgets an unshared probe when its caller aborts or times out', async () => {
  vi.useFakeTimers();
  const { rpc, posted, post } = setup();
  const controller = new AbortController();
  const abandoned = rpc.request('command', post, { signal: controller.signal });
  expect(rpc.pendingCount()).toBe(1);
  controller.abort();
  expect((await abandoned)._unsafeUnwrapErr()).toMatchObject({ kind: 'aborted' });
  expect(rpc.pendingCount()).toBe(0);

  const slow = rpc.request('command', post, { signal: new AbortController().signal });
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await slow)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'timeout' });
  expect(rpc.pendingCount()).toBe(0);

  const retry = rpc.request('command', post, { signal: new AbortController().signal });
  rpc.receive(posted[0]!, { ok: true, value: 'late' });
  rpc.receive(posted[1]!, { ok: true, value: 'late' });
  expect(rpc.pendingCount()).toBe(1);
  rpc.receive(posted[2]!, { ok: true, value: 'retry' });
  expect(await retry).toEqual(ok('retry'));
});

it('settles outstanding requests of every kind on one disconnect and on disposal', async () => {
  const { rpc, posted, post } = setup();
  const command = rpc.request('command', post);
  const uploaded = rpc.request('resources', post, { key: 'tip' });
  const exported = rpc.request('export', post);
  expect(rpc.pendingCount()).toBe(3);

  rpc.disconnect();
  expect(rpc.pendingCount()).toBe(0);
  expect((await command)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'disconnected' });
  expect((await uploaded)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'disconnected' });
  expect((await exported)._unsafeUnwrapErr()).toMatchObject({ kind: 'engine', code: 'disconnected' });
  rpc.receive(posted[0]!, { ok: true, value: 'too late' });
  rpc.receive(posted[1]!, { ok: true, value: 'too late' });
  rpc.receive(posted[2]!, { ok: true, value: 99 });

  const disposedCommand = rpc.request('command', post);
  const disposedExport = rpc.request('export', post);
  dispose?.();
  dispose = undefined;
  expect((await disposedCommand)._unsafeUnwrapErr()).toMatchObject({ kind: 'aborted' });
  expect((await disposedExport)._unsafeUnwrapErr()).toMatchObject({ kind: 'aborted' });
});

function setup() {
  const posted: string[] = [];
  const rpc = createRoot((stop) => {
    dispose = stop;
    return createEngineRpc<{ command: string; resources: string; export: number; import: void }>({
      timeoutMs: 1_000,
      failures: {
        command: (message) => brushError('command', message),
        resources: (message) => brushError('upload', message)
      }
    });
  });
  const post = (requestId: string): Result<void, PaintError> => {
    posted.push(requestId);
    return ok();
  };
  return { rpc, posted, post };
}
