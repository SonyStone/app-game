import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import type { z } from 'zod';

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
  /** Optional Zod schema that validates and types parameters before execution. */
  readonly params?: ParamsSchema;
  /** Reactive precondition; omitting it means the operator is always enabled. */
  readonly when?: (ctx: Context, params: OperatorParams<ParamsSchema> | undefined) => boolean;
  /** Executes the action with validated parameters. Sync throws and async rejections are reported by the dispatcher. */
  readonly run: (ctx: Context, params: OperatorParams<ParamsSchema>) => ResultValue;
};

type OperatorParams<Schema> = Schema extends z.ZodType ? z.output<Schema> : void;

/** A document operator returns its settlement without the dispatcher-owned request ID. */
export function defineDocumentOperator<Context>() {
  return <Schema extends z.ZodType | undefined = undefined>(
    definition: Omit<OperatorDefinition<Context, Schema>, 'run'> & {
      run: (ctx: Context, params: OperatorParams<Schema>, requestId: string) =>
        OperationSettlement | Promise<OperationSettlement>;
    }
  ) => ({ ...definition, correlated: true as const });
}

/** Erased operator definition stored in a registry. */
export type AnyOperator<Context = unknown> = {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly description?: string;
  readonly params?: z.ZodType;
  readonly when?: (ctx: Context, params: never) => boolean;
} & (
  | { readonly correlated?: never; readonly run: (ctx: Context, params: never) => unknown }
  | { readonly correlated: true; readonly run: (ctx: Context, params: never, requestId: string) => unknown }
);

/** Defines a typed operator whose `run` parameter type is inferred from its Zod `params` schema. */
export function defineOperator<
  Context,
  ParamsSchema extends z.ZodType | undefined = undefined,
  ResultValue = unknown
>(
  definition: OperatorDefinition<Context, ParamsSchema, ResultValue>
): OperatorDefinition<Context, ParamsSchema, ResultValue> {
  return definition;
}
