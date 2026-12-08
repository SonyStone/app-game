import type { z } from 'zod';

/**
 * Self-describing definition of one user action over `Context`.
 *
 * When `params` is provided, `run`'s second argument is inferred from the Zod schema; omitting `params` types it as
 * `void`. `when` is evaluated inside reactive scopes by `canRun` and `list`, so it may read Solid signals.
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
  readonly when?: (ctx: Context) => boolean;
  /** Executes the action with validated parameters. Sync throws and async rejections are reported by the dispatcher. */
  readonly run: (
    ctx: Context,
    params: ParamsSchema extends z.ZodType ? z.infer<ParamsSchema> : void
  ) => ResultValue;
};

/** Erased operator definition stored in a registry. */
export type AnyOperator<Context = unknown> = {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly description?: string;
  readonly params?: z.ZodType;
  readonly when?: (ctx: Context) => boolean;
  readonly run: (ctx: Context, params: never) => unknown;
};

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
