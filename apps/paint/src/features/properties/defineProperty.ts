import { createMemo, type Accessor } from 'solid-js';
import { z } from 'zod';

/** Identifies the state a property handle reads and edits. A scoped handle keeps its target for its lifetime. */
export type PropertyScope = { readonly kind: 'session' } | { readonly kind: 'layerId'; readonly layerId: string };

/** JSON values that can be included in a property descriptor. */
export type PropertyValue =
  | string
  | number
  | boolean
  | null
  | readonly PropertyValue[]
  | { readonly [key: string]: PropertyValue };

/** Optional presentation hints. Bounds are in display units when the format converts the value. */
export type PropertyUiHints = {
  readonly label?: string;
  readonly short?: string;
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  /** Rounding interval of a numeric value, in display units. */
  readonly step?: number;
  readonly curve?: 'linear' | 'log';
  /**
   * A slider that is neither linear nor log maps its position, 0 to 1, to the value piecewise linearly through these
   * `[position, value]` points, in display units.
   */
  readonly points?: readonly (readonly [position: number, value: number])[];
  readonly format?: 'integer' | 'percent' | 'degrees';
};

type PropertyPolicy = {
  /** Where the owning feature saves the value. */
  readonly persistence: 'document' | 'brush-tools' | 'device' | 'workspace' | 'session';
  /** Whether a write creates a document history entry. */
  readonly undo: 'none' | 'document-step';
  /** When the control should dispatch a value during an interaction. */
  readonly commit: 'live' | 'on-release';
};

/**
 * One property and its owner bindings. A write binding pairs an operator's input with its validated owner call.
 * A keyed definition's `key` is a template such as `layer[id].opacity`; a bound handle fills in its target.
 * `Params` is the operator input the write binding encodes, `unknown` when nothing needs it typed.
 */
export type PropertyDefinition<
  Key extends string,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners = undefined,
  Params = unknown
> = PropertyPolicy & {
  readonly key: Key;
  readonly scope: Scope['kind'];
  readonly schema: Schema;
  readonly read: (owners: Owners, target: Scope) => z.output<Schema>;
  readonly available?: (owners: Owners, target: Scope) => boolean;
  /** Explains an unavailable target to readers. The operator still validates captured writes. */
  readonly unavailableReason?: (target: Scope) => string;
  readonly write?: {
    readonly operator: string;
    /** Encodes the existing operator's public arguments, possibly with the captured target ID. */
    readonly params: (value: z.output<Schema>, target: Scope) => Params;
    /**
     * Invoked only by the operator after validation and its availability check. A property written through a generic
     * operator that takes `params` as its whole input, such as `layer.action`, leaves it out.
     */
    readonly apply?: (owners: Owners, value: z.output<Schema>, target: Scope) => unknown;
    /**
     * Why `value` cannot be written to the target now although the schema accepts it, such as a size above the
     * brush's maximum; undefined when it can. A rejected value makes `command` return undefined.
     */
    readonly rejects?: (value: z.output<Schema>, owners: Owners, target: Scope) => string | undefined;
    /**
     * Whether writing `value` over the `current` one changes nothing, so that `command` returns undefined and a control
     * sends no empty step. Without it every accepted value produces a command.
     */
    readonly isNoop?: (value: z.output<Schema>, current: z.output<Schema>, owners: Owners, target: Scope) => boolean;
    /**
     * Whether a write can be made now, when that is judged on other state than the property's `available`, such as
     * edits of this turn that reactive reads do not show yet. Defaults to `available`.
     */
    readonly available?: (owners: Owners, target: Scope) => boolean;
  };
  readonly ui?: Omit<PropertyUiHints, DynamicHint> & {
    readonly [Hint in DynamicHint]?: PropertyUiHints[Hint] | ((owners: Owners, target: Scope) => PropertyUiHints[Hint]);
  };
};

/** The hints a definition may compute from its live owners. */
type DynamicHint = 'min' | 'max' | 'points';

const dynamicHints = ['min', 'max', 'points'] as const satisfies readonly DynamicHint[];

/** Transport-safe snapshot of a property's current value, capabilities and presentation hints. */
export type PropertyDescriptor = PropertyPolicy & {
  readonly key: string;
  readonly scope: PropertyScope;
  readonly schema: Record<string, unknown>;
  readonly value: PropertyValue;
  readonly available: boolean;
  readonly writeOperator?: string;
  readonly ui?: PropertyUiHints;
};

/**
 * A property's facts that need no owners: policy, schema, operator and presentation hints. A hint or availability
 * that depends on live owners is marked dynamic instead of evaluated.
 */
export type PropertyFacts = PropertyPolicy & {
  readonly key: string;
  /** The scope kind. A `layerId` property has one value per layer, so its `key` is a template such as `layer[id].opacity`. */
  readonly scope: { readonly kind: PropertyScope['kind'] };
  readonly schema: Record<string, unknown>;
  readonly writeOperator?: string;
  /** `dynamic` when whether the property can be edited depends on live owners. */
  readonly available: true | 'dynamic';
  readonly ui?: PropertyUiHints & {
    /** The hint names that depend on live owners and so are left out of `ui`. */
    readonly dynamic?: readonly DynamicHint[];
  };
};

/** Reactive read and write intent for one target. The intent must be dispatched by the operator registry. */
export type PropertyHandle<Value extends PropertyValue, Params = unknown> = {
  readonly read: Accessor<Value>;
  readonly available: Accessor<boolean>;
  readonly ui: Accessor<PropertyUiHints | undefined>;
  /**
   * Returns undefined for an observation, and for a write the definition calls a no-op, judged against the owners'
   * current state even after the handle's reactive owner is disposed. Availability and validation are checked during
   * dispatch.
   */
  readonly command: (value: Value) => { readonly id: string; readonly params: Params } | undefined;
  /** Why `value` cannot be written now, judged like `command`; undefined for a value that can be written or is a no-op. */
  readonly rejection: (value: Value) => string | undefined;
  readonly describe: () => PropertyDescriptor;
};

/** Creates the reactive handle under the caller's Solid owner and captures its target for its lifetime. */
export function bindProperty<
  Key extends string,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners,
  Params
>(
  definition: PropertyDefinition<Key, Scope, Schema, Owners, Params>,
  owners: Owners,
  target: Scope
): PropertyHandle<z.output<Schema>, Params> {
  const scope = { ...target };
  const read = createMemo(() => definition.read(owners, scope));
  const available = () => definition.available?.(owners, scope) ?? true;
  const ui = createMemo<PropertyUiHints | undefined>((previous) => {
    const hints = hintsOf(definition, owners, scope);
    // Unchanged dynamic hints keep the previous object, so a reader of bounds reruns only when they change.
    return previous && hints && dynamicHints.every((name) => previous[name] === hints[name]) ? previous : hints;
  });

  return {
    read,
    available,
    ui,
    command(value) {
      const binding = definition.write;
      // The current value is read from the owners, not the memo: a handle whose owner is gone, such as a popover
      // that moved to another layer, keeps editing its layer and must compare against what it holds now.
      if (
        !binding ||
        binding.rejects?.(value, owners, scope) !== undefined ||
        binding.isNoop?.(value, definition.read(owners, scope), owners, scope)
      ) {
        return undefined;
      }

      return { id: binding.operator, params: binding.params(value, scope) };
    },
    rejection: (value) => definition.write?.rejects?.(value, owners, scope) ??
      (definition.unavailableReason && !available() ? definition.unavailableReason(scope) : undefined),
    describe: () => descriptorOf(definition, scope, read(), available(), ui())
  };
}

/**
 * Describes `definition` for `target` from the owners' current values without binding a handle, so describing a
 * keyed family retains nothing: what an unbound handle's `describe` would return.
 */
export function describeProperty<
  Key extends string,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners,
  Params
>(
  definition: PropertyDefinition<Key, Scope, Schema, Owners, Params>,
  owners: Owners,
  target: Scope
): PropertyDescriptor {
  return descriptorOf(
    definition,
    target,
    definition.read(owners, target),
    definition.available?.(owners, target) ?? true,
    hintsOf(definition, owners, target)
  );
}

/** The definition's hints with the dynamic ones computed for `target`; undefined without hints. */
function hintsOf<Scope extends PropertyScope, Owners>(
  definition: Pick<PropertyDefinition<string, Scope, z.ZodType<PropertyValue>, Owners>, 'ui'>,
  owners: Owners,
  target: Scope
): PropertyUiHints | undefined {
  if (!definition.ui) {
    return undefined;
  }

  const hints: Record<string, unknown> = { ...definition.ui };
  for (const name of dynamicHints) {
    const hint = definition.ui[name];
    hints[name] = typeof hint === 'function' ? hint(owners, target) : hint;
    if (hints[name] === undefined) {
      delete hints[name];
    }
  }

  return hints as PropertyUiHints;
}

function descriptorOf(
  definition: PropertyPolicy & {
    readonly key: string;
    readonly schema: z.ZodType<PropertyValue>;
    readonly write?: { readonly operator: string };
  },
  target: PropertyScope,
  value: PropertyValue,
  available: boolean,
  hints: PropertyUiHints | undefined
): PropertyDescriptor {
  return {
    key: scopedKey(definition.key, target),
    scope: { ...target },
    schema: jsonSchemaOf(definition.schema),
    value,
    available,
    ...(definition.write && { writeOperator: definition.write.operator }),
    persistence: definition.persistence,
    undo: definition.undo,
    commit: definition.commit,
    ...(hints && { ui: hints })
  };
}

/** Describes `definition` without owners, so a bounds hint or availability that needs them is marked dynamic. */
export function describePropertyFacts(
  definition: {
    readonly key: string;
    readonly scope: PropertyScope['kind'];
    readonly schema: z.ZodType<PropertyValue>;
    readonly write?: { readonly operator: string };
    readonly available?: unknown;
    readonly ui?: Omit<PropertyUiHints, DynamicHint> & {
      readonly [Hint in DynamicHint]?: PropertyUiHints[Hint] | ((...owners: never[]) => PropertyUiHints[Hint]);
    };
  } & PropertyPolicy
): PropertyFacts {
  const dynamic = dynamicHints.filter((hint) => typeof definition.ui?.[hint] === 'function');
  const ui = definition.ui && {
    ...Object.fromEntries(Object.entries(definition.ui).filter(([, hint]) => typeof hint !== 'function')),
    ...(dynamic.length ? { dynamic } : {})
  };

  return {
    key: definition.key,
    scope: { kind: definition.scope },
    schema: jsonSchemaOf(definition.schema),
    ...(definition.write && { writeOperator: definition.write.operator }),
    available: definition.available ? 'dynamic' : true,
    persistence: definition.persistence,
    undo: definition.undo,
    commit: definition.commit,
    ...(ui && { ui })
  };
}

/** The schema's JSON Schema, computed once per schema. */
function jsonSchemaOf(schema: z.ZodType<PropertyValue>): Record<string, unknown> {
  let json = jsonSchemas.get(schema);
  if (!json) {
    const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { unrepresentable: 'any' });
    json = rest;
    jsonSchemas.set(schema, json);
  }

  return json;
}

const jsonSchemas = new WeakMap<z.ZodType<PropertyValue>, Record<string, unknown>>();

/** Fills a keyed template such as `layer[id].opacity` with the target the handle captured. */
function scopedKey(key: string, target: PropertyScope): string {
  return target.kind === 'layerId' ? key.replace('[id]', () => `[${target.layerId}]`) : key;
}

/** Formats a numeric property using its presentation hint and canonical units. */
export function formatPropertyNumber(value: number, format: NonNullable<PropertyUiHints['format']>): string {
  switch (format) {
    case 'integer':
      return `${Math.round(value)}`;
    case 'percent':
      return `${Math.round(value * 100)}%`;
    case 'degrees':
      return `${Math.round((value * 180) / Math.PI)}°`;
  }
}
