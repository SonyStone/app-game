import {
  noOperationParams, type DocumentOperation, type GremlinOperatorSpec, type OperationScope, type OperationSettlement
} from '@app-game/paint-core/operations/document';
import type { ModalOperation } from '@app-game/paint-core/operations/modal';
import type { z } from 'zod';
import { OperatorUnavailable } from './operatorSettlement';

/**
 * Self-describing definition of one user action over `Context`.
 *
 * With a `params` schema, `when` and `run` receive its parsed output. `list` checks general availability with
 * `undefined` when the schema requires arguments. `canRun` and `list` evaluate `when` in the caller's reactive scope.
 */
export type OperatorDefinition<
  Context = unknown,
  ParamsSchema extends z.ZodType | undefined = z.ZodType | undefined,
  ResultValue = unknown
> = {
  /** Dotted unique identifier, e.g. `history.undo` or `tool.choose`. */
  readonly id: string;
  /** Human-readable label shown in menus, tooltips, and diagnostics. */
  readonly label: string;
  /** Logical category for grouping; defaults to the id prefix before the first `.`. */
  readonly category?: string;
  /** Optional longer explanation of what the operator does or requires. */
  readonly description?: string;
  /** Session actions are local by default. View actions may synchronize display state to the engine. */
  readonly scope?: Exclude<OperationScope, 'document'>;
  /** How the action interacts with an active stroke or modal preview. Defaults to view. */
  readonly modal?: ModalOperation['modal'];
  /** Whether running the operator requires a host value unavailable over JSON. */
  readonly hostOnly?: boolean;
  /** Optional seeded samples and preconditions for editor fuzzing. */
  readonly gremlin?: GremlinOperatorSpec;
  /** Optional Zod schema that validates and types parameters before execution. */
  readonly params?: ParamsSchema;
  /** Reactive precondition; omitting it means the operator is always enabled. */
  readonly when?: (ctx: Context, params: OperatorParams<ParamsSchema> | undefined) => boolean | OperatorUnavailable;
  /** Executes with validated parameters. Return false for no change or an OperatorUnavailable to refuse. */
  readonly run: (ctx: Context, params: OperatorParams<ParamsSchema>) => ResultValue;
};

type OperatorParams<Schema> = Schema extends z.ZodType ? z.output<Schema> : void;

/** Binds a local operator family to its own capabilities while inferring each parameter schema. */
export function defineLocalOperator<Context>() {
  return <Schema extends z.ZodType | undefined = undefined>(definition: OperatorDefinition<Context, Schema>) =>
    defineOperator(definition);
}

/** Submits an operation through the session's modal and recording gate. */
export type OperationHost = {
  operate: (operation: DocumentOperation, requestId: string) => Promise<OperationSettlement>;
};

/** An operator backed by a correlated engine or controller reply supplies its own settlement. */
export function defineDocumentOperator<Context>() {
  return <Schema extends z.ZodType | undefined = undefined>(
    definition: Omit<OperatorDefinition<Context, Schema>, 'run' | 'scope' | 'modal'> & ModalOperation & {
      scope: OperationScope;
      run: (ctx: Context, params: OperatorParams<Schema>, requestId: string) =>
        EditorSettlement | Promise<EditorSettlement>;
    }
  ) => ({ ...definition, params: definition.params ?? noOperationParams, execution: 'correlated' as const });
}

/** Erased operator definition stored in a registry. */
export type AnyOperator<Context = unknown> = ModalOperation & {
  /** Dotted identifier used for dispatch and introspection. */
  readonly id: string;
  /** Human-readable action name. */
  readonly label: string;
  /** Menu or diagnostics group, defaulting to the first segment of the id. */
  readonly category?: string;
  /** What the operation does and any prerequisites the caller should know. */
  readonly description?: string;
  /** Validator applied to raw arguments before evaluating availability. */
  readonly params: z.ZodType;
  /** Owner of the effect reported by the settlement. */
  readonly scope: OperationScope;
  /** Correlated actions arbitrate at the edit gate when their target and request are ready. */
  readonly execution: 'local' | 'correlated';
  /** Requires host values such as File that JSON callers cannot supply. */
  readonly hostOnly?: boolean;
  /** Samples and preconditions used by the seeded editor fuzzer. */
  readonly gremlin?: GremlinOperatorSpec;
  /** Availability check with validated arguments, or undefined for a general listing. */
  readonly when?: (ctx: Context, params: never) => boolean | OperatorUnavailable;
  /** Executes with parsed arguments and returns the effect for this request ID. */
  readonly run: (ctx: Context, params: never, requestId: string) => EditorSettlement | Promise<EditorSettlement>;
};

/** A local action can return a small UI result alongside its settlement. */
export type EditorSettlement = OperationSettlement & { value?: unknown };

/** Defines a view or session operation. Sync commands settle in the caller's event turn. */
export function defineOperator<
  Context,
  ParamsSchema extends z.ZodType | undefined = undefined,
  ResultValue = unknown
>(
  definition: OperatorDefinition<Context, ParamsSchema, ResultValue>
): AnyOperator<Context> {
  return {
    ...definition,
    execution: 'local',
    scope: definition.scope ?? 'session',
    modal: definition.modal ?? 'view',
    params: definition.params ?? noOperationParams,
    run(ctx, params) {
      const result = definition.run(ctx, params);
      return isThenable(result) ? Promise.resolve(result).then(localSettlement) : localSettlement(result);
    }
  };
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    typeof Reflect.get(value, 'then') === 'function';
}

function localSettlement(value: unknown): EditorSettlement {
  if (value instanceof OperatorUnavailable) {
    return { status: 'refused', code: value.code, reason: value.message };
  }

  if (value === false) {
    return { status: 'noop', reason: 'The action changed nothing.' };
  }

  return value === undefined ? { status: 'committed' } : { status: 'committed', value };
}
