import { noOperationParams, type OperationOutcome, type OperationScope } from '@app-game/paint-core/operations/document';
import { modalEditPolicy, type ActiveModal, type ModalOperation } from '@app-game/paint-core/operations/modal';
import { errorMessage } from '@app-game/solid-gpu/errors';
import { createSignal, getOwner, onCleanup, untrack } from 'solid-js';
import { z } from 'zod';
import type { AnyOperator } from './defineOperator';
import { OperatorUnavailable } from './operatorSettlement';

/** Where a dispatch originated, for trace logs and observers. */
export type OperatorSource = 'shortcut' | 'part' | 'menu' | 'debug' | 'session' | (string & {});

/** Outcome of one operator dispatch. */
export type DispatchResult = OperationOutcome & { readonly value?: unknown };

/** Serializable descriptor of one registered operator and its current enabled state. */
export type OperatorDescriptor = OperatorMetadata & {
  readonly enabled: boolean;
};

/** Definition fields shared by static introspection and the live operator list. */
type OperatorMetadata = ModalOperation & Pick<AnyOperator, 'gremlin'> & {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly description?: string;
  readonly params: Record<string, unknown>;
  /** Whether the caller may omit params entirely. */
  readonly paramsOptional: boolean;
  /** True when the operation requires a value the JSON bridge cannot carry. */
  readonly hostOnly?: boolean;
  readonly scope: OperationScope;
};

/** Describes the operator schema and whether availability depends on a guard, without running it. */
export function describeOperator<Context>(definition: AnyOperator<Context>) {
  return {
    ...describeCompiledOperator(compileOperator(definition)),
    availability: definition.when ? 'dynamic' : 'always'
  } as const;
}

/** Event delivered to observers on every dispatch. */
export type OperatorDispatchEvent = {
  readonly id: string;
  /** Parsed arguments, or undefined if validation did not produce any. */
  readonly params: unknown;
  readonly outcome: DispatchResult;
  readonly source?: OperatorSource;
};

/**
 * Reactive registry of operator definitions. Registering or unregistering operators updates readers of `get`, `has`,
 * and `all` inside tracking scopes. Calling `register` inside a Solid owner automatically unregisters on disposal.
 */
export function createOperatorRegistry<Context>(initial: readonly AnyOperator<Context>[] = []) {
  const entries = compileInitial(initial);
  const [version, setVersion] = createSignal(0, { ownedWrite: true });

  return {
    /** Registers `operators` atomically; throws if any id is duplicated. Unregisters on owner disposal or returned call. */
    register(operators: readonly AnyOperator<Context>[]): () => void {
      const added: CompiledOperator<Context>[] = [];
      const seen = new Set<string>();

      for (const definition of operators) {
        if (entries.has(definition.id) || seen.has(definition.id)) {
          throw new Error(`Operator "${definition.id}" is already registered.`);
        }

        seen.add(definition.id);
        added.push(compileOperator(definition));
      }

      for (const compiled of added) {
        entries.set(compiled.id, compiled);
      }

      setVersion((count) => count + 1);

      let active = true;
      const unregister = () => {
        if (!active) {
          return;
        }

        active = false;
        for (const compiled of added) {
          entries.delete(compiled.id);
        }

        setVersion((count) => count + 1);
      };

      if (getOwner()) {
        onCleanup(unregister);
      }

      return unregister;
    },
    /** Looks up one operator by id; reactive when read in a tracking scope. */
    get(id: string): CompiledOperator<Context> | undefined {
      version();
      return entries.get(id);
    },
    /** Reports whether `id` is registered; reactive when read in a tracking scope. */
    has(id: string): boolean {
      version();
      return entries.has(id);
    },
    /** Lists every registered operator in insertion order; reactive when read in a tracking scope. */
    all(): readonly CompiledOperator<Context>[] {
      version();
      return [...entries.values()];
    }
  };
}

/** Reactive registry of compiled operators; see `createOperatorRegistry`. */
export type OperatorRegistry<Context = unknown> = ReturnType<typeof createOperatorRegistry<Context>>;

/**
 * Dispatcher executing registered operators against `ctx`, validating params with Zod, checking reactive `when`
 * preconditions, reporting sync and async failures through one error sink, and notifying observers on every dispatch.
 */
export function createOperatorDispatcher<Context>(
  ctx: Context,
  registry: OperatorRegistry<Context>,
  options: {
    /** Current interaction state for local actions. Correlated actions use the session edit gate. */
    activeModals?: () => ReadonlySet<ActiveModal>;
    /** Clears an in-progress selection gesture before a local action replaces the drawing. */
    cancelSelectionGesture?: () => void;
    /** Receives unexpected validation, execution, observer and guarded callback errors. Defaults to console.error. */
    onError?: (cause: unknown) => void;
  } = {}
) {
  const listeners = new Set<(event: OperatorDispatchEvent) => void>();

  return {
    /**
     * Returns serializable descriptors with live preconditions evaluated against default arguments, where available.
     * Use `canRun` with explicit arguments to check availability for a particular target.
     * Reactive when called inside a tracking scope; wrap in `untrack` for one-off imperative reads.
     */
    list(): OperatorDescriptor[] {
      return registry.all().map((operator) => ({
        ...describeCompiledOperator(operator),
        enabled: !operator.when || checkAvailability(operator, undefined, false)
      }));
    },
    /**
     * Reports whether `id` exists, accepts `params`, and satisfies its `when` precondition.
     * Reactive when called inside a tracking scope.
     */
    canRun(id: string, params?: unknown): boolean {
      const operator = registry.get(id);
      return operator !== undefined && checkAvailability(operator, params, true);
    },
    /** Reports whether an operator with `id` is registered. Reactive when read in a tracking scope. */
    has(id: string): boolean {
      return registry.has(id);
    },
    /**
     * Registers host-scoped operators that capture their own dependencies without receiving the editor context.
     * Automatically removed when the caller's Solid owner disposes.
     */
    register(operators: readonly AnyOperator<undefined>[]): () => void {
      return registry.register(operators.map(({ when, run, ...operator }) => ({
        ...operator,
        when: when && ((_ctx, params) => when(undefined, params)),
        run: (_ctx, params, requestId) => run(undefined, params, requestId)
      })));
    },
    /**
     * Subscribes `listener` to every dispatch outcome. Automatically unsubscribes on caller owner disposal.
     */
    observe(listener: (event: OperatorDispatchEvent) => void): () => void {
      listeners.add(listener);
      const unsubscribe = () => {
        listeners.delete(listener);
      };

      if (getOwner()) {
        onCleanup(unsubscribe);
      }

      return unsubscribe;
    },
    /**
     * Reports an unexpected command failure through the dispatcher's error sink.
     * Used by UI boundaries guarding non-operator callbacks such as popups.
     */
    reportError,
    /**
     * Validates `params`, checks `when`, executes the operator, and reports sync or async throws through `onError`.
     * Returns a `DispatchResult` synchronously for sync operators and a `Promise<DispatchResult>` for async ones.
     */
    dispatch(
      id: string,
      params?: unknown,
      dispatchOptions?: { source?: OperatorSource }
    ): DispatchResult | Promise<DispatchResult> {
      const source = dispatchOptions?.source;
      let parsed: unknown;
      const requestId = crypto.randomUUID();
      const finish = (outcome: DispatchResult) => {
        const event: OperatorDispatchEvent = { id, params: parsed, outcome, ...(source !== undefined ? { source } : {}) };
        for (const listener of [...listeners]) {
          try {
            untrack(() => listener(event));
          } catch (cause) {
            reportError(cause);
          }
        }

        return outcome;
      };
      const refuse = (code: Extract<OperationOutcome, { status: 'refused' }>['code'], reason: string) =>
        finish({ status: 'refused', requestId, code, reason });
      const settle = (outcome: Awaited<ReturnType<AnyOperator<Context>['run']>>) => finish({ ...outcome, requestId });
      const fail = (cause: unknown) => {
        reportError(cause);
        const reason = errorMessage(cause);
        return refuse('failed', reason);
      };

      try {
        return untrack(() => {
          const operator = registry.get(id);
          if (!operator) {
            return refuse('unknown-operator', `Operator "${id}" is not registered.`);
          }

          const validated = validateParams(operator, params);
          if (!validated.ok) {
            return refuse('invalid-params', validated.message);
          }

          parsed = validated.value;
          const availability = operator.when?.(ctx, parsed as never);
          if (availability instanceof OperatorUnavailable) {
            return refuse(availability.code, availability.message);
          }

          if (availability === false) {
            return refuse('disabled', `Operator "${id}" is unavailable.`);
          }

          if (operator.execution === 'local') {
            const decision = modalEditPolicy(operator, options.activeModals?.() ?? noActiveModals);
            if (decision.action !== 'allow') {
              return refuse('modal', decision.reason);
            }

            if (decision.cancelSelectionGesture) {
              options.cancelSelectionGesture?.();
            }
          }

          const result = operator.run(ctx, parsed as never, requestId);
          return result instanceof Promise ? result.then(settle, fail) : settle(result);
        });
      } catch (cause) {
        return fail(cause);
      }
    }
  };

  function checkAvailability(operator: CompiledOperator<Context>, params: unknown, requireValidParams: boolean): boolean {
    try {
      const validated = validateParams(operator, params);
      if (!validated.ok && requireValidParams) {
        return false;
      }

      return !operator.when || operator.when(ctx, (validated.ok ? validated.value : undefined) as never) === true;
    } catch {
      // Availability probes stay side-effect-free. Dispatch reports an unexpected failure to the caller.
      return false;
    }
  }

  /** Reports one failure without letting the sink interrupt dispatch or later observers. */
  function reportError(cause: unknown): void {
    try {
      (options.onError ?? console.error)(cause);
    } catch (sinkError) {
      console.error('Paint operator error reporting failed', sinkError);
    }
  }
}

const noActiveModals: ReadonlySet<ActiveModal> = new Set();

/** Operator dispatcher bound to one context; see `createOperatorDispatcher`. */
export type OperatorDispatcher<Context = unknown> = ReturnType<typeof createOperatorDispatcher<Context>>;

type CompiledOperator<Context> = AnyOperator<Context> & {
  readonly category: string;
  readonly paramsSchema: Record<string, unknown>;
  readonly paramsOptional: boolean;
};

function compileInitial<Context>(initial: readonly AnyOperator<Context>[]) {
  const map = new Map<string, CompiledOperator<Context>>();
  for (const definition of initial) {
    if (map.has(definition.id)) {
      throw new Error(`Operator "${definition.id}" is already registered.`);
    }

    map.set(definition.id, compileOperator(definition));
  }

  return map;
}

function compileOperator<Context>(definition: AnyOperator<Context>): CompiledOperator<Context> {
  return {
    ...definition,
    category: definition.category ?? defaultCategory(definition.id),
    paramsSchema: describeParams(definition.params),
    paramsOptional: definition.params.safeParse(undefined).success
  };
}

function describeCompiledOperator<Context>(operator: CompiledOperator<Context>): OperatorMetadata {
  return {
    id: operator.id,
    label: operator.label,
    category: operator.category,
    ...(operator.description !== undefined ? { description: operator.description } : {}),
    scope: operator.scope,
    modal: operator.modal,
    params: operator.paramsSchema,
    paramsOptional: operator.paramsOptional,
    ...(operator.hostOnly ? { hostOnly: true } : {}),
    ...(operator.gremlin === undefined ? {} : { gremlin: operator.gremlin })
  };
}

function defaultCategory(id: string): string {
  const dot = id.indexOf('.');
  return dot > 0 ? id.slice(0, dot) : 'general';
}

function describeParams(schema: z.ZodType): Record<string, unknown> {
  if (schema === noOperationParams) {
    return { type: 'object', properties: {}, additionalProperties: false };
  }

  const json = z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    override({ zodSchema, jsonSchema }) {
      // A mixed schema such as file.import still accepts its text branch.
      if (zodSchema._zod.def.type === 'custom') {
        jsonSchema.not = {};
      }
    }
  });
  const { $schema: _ignored, ...rest } = json;
  return rest;
}

function validateParams(
  operator: Pick<CompiledOperator<unknown>, 'id' | 'params'>,
  params: unknown
): { ok: true; value: unknown } | { ok: false; message: string } {
  if (operator.params === noOperationParams) {
    if (params !== undefined && !emptyParams.safeParse(params).success) {
      return { ok: false, message: `Operator "${operator.id}" does not accept parameters.` };
    }

    return { ok: true, value: undefined };
  }

  const parsed = operator.params.safeParse(params);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
    return { ok: false, message: `${where}${issue?.message ?? 'Invalid parameters.'}` };
  }

  return { ok: true, value: parsed.data };
}

const emptyParams = z.strictObject({});
