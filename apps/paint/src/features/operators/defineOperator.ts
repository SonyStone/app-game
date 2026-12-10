import {
  noOperationParams, type GremlinOperatorSpec, type OperationScope, type OperationSettlement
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
  readonly modal?: ModalOperation['modal'];
  /** Optional seeded samples and preconditions for editor fuzzing. */
  readonly gremlin?: GremlinOperatorSpec;
  /** Optional Zod schema that validates and types parameters before execution. */
  readonly params?: ParamsSchema;
  /** Reactive precondition; omitting it means the operator is always enabled. */
  readonly when?: (ctx: Context, params: OperatorParams<ParamsSchema> | undefined) => boolean;
  /** Executes the action with validated parameters. Sync throws and async rejections are reported by the dispatcher. */
  readonly run: (ctx: Context, params: OperatorParams<ParamsSchema>) => ResultValue;
};

type OperatorParams<Schema> = Schema extends z.ZodType ? z.output<Schema> : void;

/** An operator backed by a correlated engine or controller reply supplies its own settlement. */
export function defineDocumentOperator<Context>() {
  return <Schema extends z.ZodType | undefined = undefined>(
    definition: Omit<OperatorDefinition<Context, Schema>, 'run' | 'scope' | 'modal'> & ModalOperation & {
      scope: OperationScope;
      run: (ctx: Context, params: OperatorParams<Schema>, requestId: string) =>
        OperationSettlement | Promise<OperationSettlement>;
    }
  ) => ({ ...definition, params: definition.params ?? noOperationParams });
}

/** Erased operator definition stored in a registry. */
export type AnyOperator<Context = unknown> = ModalOperation & {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly description?: string;
  readonly params: z.ZodType;
  readonly scope: OperationScope;
  readonly gremlin?: GremlinOperatorSpec;
  readonly when?: (ctx: Context, params: never) => boolean;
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

  return value === undefined ? { status: 'committed' } : { status: 'committed', value };
}
