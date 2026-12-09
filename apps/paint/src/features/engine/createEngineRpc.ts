import { abortedError } from '@app-game/solid-gpu/errors';
import { err, ok, type Result } from 'neverthrow';
import { getOwner, onCleanup, runWithOwner } from 'solid-js';
import { createImmediateSignal } from '../../shared/createImmediateSignal';
import { engineError, type PaintError } from '../../shared/errors';

/**
 * Correlates engine replies with the requests that caused them, by `requestId`, across all request kinds in `Replies`.
 * Must be created within a Solid owner; disposal settles every outstanding request as aborted.
 *
 * Each caller waits at most `timeoutMs` (or a per-call override). A timeout frees the caller and its kind's `busy`,
 * which lets the user retry, but the request stays outstanding: the engine processes commands in order, so its reply
 * may still arrive. A late successful reply still runs the request's `onReply`, and a retry of the same kind and `key`
 * joins the outstanding request instead of posting a duplicate. `disconnect()` settles every outstanding request of
 * every kind when the engine is replaced.
 */
export function createEngineRpc<Replies extends Record<string, unknown>>(options: {
  /** Default longest time one caller waits for a reply; individual calls may override it. */
  timeoutMs: number;
  /** Per-kind converters from an engine error message to a typed failure; defaults to `engineError('failed', message)`. */
  failures?: Partial<Record<keyof Replies & string, (message: string) => PaintError>>;
}) {
  type Kind = keyof Replies & string;

  const owner = getOwner();
  const waiting = new Map<Kind, ReturnType<typeof createImmediateSignal<number>>>();
  const outstanding = new Map<string, Outstanding<Kind>>();
  onCleanup(() => disconnect(abortedError()));

  return {
    /** Whether a caller of `kind` is waiting for a reply. */
    busy: (kind: Kind) => counter(kind)[0]() > 0,
    /** Like `busy`, including requests of `kind` started earlier in the current event; for synchronous guards. */
    isBusy: (kind: Kind) => counter(kind)[2]() > 0,
    pendingCount,
    request,
    receive,
    receivePreview,
    disconnect
  };

  /**
   * Posts a request of `kind` and resolves its reply, a timeout or a disconnection; never rejects. `post` receives the
   * new request id and reports transport failures. With a `key`, an outstanding request of the same kind and key is
   * joined rather than posted again. `onReply` runs once for a successful reply, even one arriving after this caller
   * timed out. A request with an abort signal is unshared and discarded when the caller aborts or times out.
   */
  async function request<K extends Kind>(
    kind: K,
    post: (requestId: string) => Result<void, PaintError>,
    optionsForRequest: EngineRpcRequestOptions<Replies[K]> = {}
  ): Promise<Result<Replies[K], PaintError>> {
    const { key, onReply, onPreviewAccepted, signal, requestId: correlationId, timeoutMs = options.timeoutMs } = optionsForRequest;
    if (signal?.aborted) {
      return err(abortedError());
    }

    let postedId: string | undefined;
    let reply = key === undefined ? undefined : findOutstanding(kind, key);
    if (!reply) {
      const requestId = correlationId ?? crypto.randomUUID();
      const created = outstandingRequest<Replies[K], Kind>(kind, key, failureFor(kind), onPreviewAccepted);
      outstanding.set(requestId, created.record);
      void created.reply.then((result) => result.isOk() && onReply?.(result.value));
      const sent = post(requestId);
      if (sent.isErr()) {
        outstanding.delete(requestId);
        return err(sent.error);
      }

      reply = created.reply;
      postedId = requestId;
    }

    const [, setWaiting, currentlyWaiting] = counter(kind);
    setWaiting(currentlyWaiting() + 1);
    try {
      return await withTimeout(reply, timeoutMs, signal);
    } finally {
      if (signal && postedId !== undefined) {
        outstanding.delete(postedId);
      }

      setWaiting(currentlyWaiting() - 1);
    }
  }

  /** Delivers a reply from the engine's wire format. Replies for unknown or settled requests are ignored. */
  function receive(requestId: string, result: WireResult<Replies[Kind]>) {
    const entry = outstanding.get(requestId);
    if (!entry) {
      return;
    }

    outstanding.delete(requestId);
    entry.deliver(result);
  }

  /** Binds the preview while the request is registered, before processing a following settlement. */
  function receivePreview(requestId: string, opId: number) {
    outstanding.get(requestId)?.onPreviewAccepted?.(opId);
  }

  /**
   * Settles every outstanding request across all kinds; used when the engine is replaced or closed. Replies after this
   * are ignored.
   */
  function disconnect(
    reason: PaintError = engineError('disconnected', 'The drawing engine changed before the request completed.')
  ) {
    const entries = [...outstanding.values()];
    outstanding.clear();
    entries.forEach((entry) => entry.fail(reason));
  }

  /**
   * Number of posted requests still awaiting a reply, across all kinds or for `kind`, including retained requests whose
   * callers timed out.
   */
  function pendingCount(kind?: Kind): number {
    if (kind === undefined) {
      return outstanding.size;
    }

    let count = 0;
    for (const entry of outstanding.values()) {
      if (entry.kind === kind) {
        count++;
      }
    }

    return count;
  }

  function counter(kind: Kind) {
    let entry = waiting.get(kind);
    if (!entry) {
      entry = runWithOwner(owner, () => createImmediateSignal(0));
      waiting.set(kind, entry);
    }

    return entry;
  }

  function failureFor(kind: Kind): (message: string) => PaintError {
    return options.failures?.[kind] ?? defaultFailure;
  }

  function findOutstanding<K extends Kind>(kind: K, key: string): Promise<Result<Replies[K], PaintError>> | undefined {
    for (const entry of outstanding.values()) {
      if (entry.kind === kind && entry.key === key) {
        return entry.reply as Promise<Result<Replies[K], PaintError>>;
      }
    }

    return undefined;
  }
}

/** Per-call options for `createEngineRpc().request`. */
export type EngineRpcRequestOptions<Value> =
  {
    /** Uses the caller's unique correlation ID when the same action is also traced outside the engine. */
    requestId?: string;
    onPreviewAccepted?: (opId: number) => void;
  } & (
  | {
      /** Overrides the client's default `timeoutMs` for this caller. */
      timeoutMs?: number;
      /** Deduplication key within the same kind; a retry joins the outstanding request instead of posting again. */
      key?: string;
      /** Runs once for a successful reply, even one arriving after this caller timed out. */
      onReply?: (value: Value) => void;
      signal?: never;
    }
  | {
      /** Overrides the client's default `timeoutMs` for this caller. */
      timeoutMs?: number;
      /** Cancels this caller; requests with a signal are unshared and discarded on abort or timeout. */
      signal: AbortSignal;
      key?: never;
      onReply?: never;
    });

/** The plain result object carried by protocol replies; neverthrow results do not survive structured cloning. */
export type WireResult<Value> = { ok: true; value: Value } | { ok: false; error: string };

/** A posted request whose reply has not arrived. */
type Outstanding<Kind extends string> = {
  /** Request family; scopes key deduplication and `pendingCount(kind)`. */
  kind: Kind;
  /** Deduplication key, for example an immutable resource id. */
  key: string | undefined;
  reply: Promise<Result<unknown, PaintError>>;
  /** Called in the transport's receive turn, before the RPC can resolve. */
  onPreviewAccepted?: (opId: number) => void;
  deliver: (result: WireResult<unknown>) => void;
  fail: (error: PaintError) => void;
};

/** Creates the pending reply and wire-delivery hooks of one posted request. */
function outstandingRequest<Value, Kind extends string>(
  kind: Kind,
  key: string | undefined,
  failure: (message: string) => PaintError,
  onPreviewAccepted?: (opId: number) => void
): { record: Outstanding<Kind>; reply: Promise<Result<Value, PaintError>> } {
  let settle!: (result: Result<Value, PaintError>) => void;
  const reply = new Promise<Result<Value, PaintError>>((resolve) => {
    settle = resolve;
  });
  const record: Outstanding<Kind> = {
    kind,
    key,
    reply,
    onPreviewAccepted,
    deliver: (result) => settle(result.ok ? ok(result.value as Value) : err(failure(result.error))),
    fail: (error) => settle(err(error))
  };
  return { record, reply };
}

function defaultFailure(message: string): PaintError {
  return engineError('failed', message);
}

/** Resolves the reply or the caller's timeout or cancellation. The engine may still reply later. */
function withTimeout<Value>(reply: Promise<Result<Value, PaintError>>, ms: number, signal?: AbortSignal) {
  return new Promise<Result<Value, PaintError>>((resolve) => {
    const finish = (result: Result<Value, PaintError>) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve(result);
    };
    const abort = () => finish(err(abortedError()));
    const timer = setTimeout(
      () => finish(err(engineError('timeout', 'The drawing engine did not reply in time. Try again.'))),
      ms
    );
    if (signal?.aborted) {
      abort();
    } else {
      signal?.addEventListener('abort', abort, { once: true });
    }

    void reply.then(finish);
  });
}
