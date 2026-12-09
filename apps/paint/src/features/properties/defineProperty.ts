import { createMemo, type Accessor } from 'solid-js';
import { z } from 'zod';

/** Identifies the state a property handle reads and edits. A scoped handle keeps its target for its lifetime. */
export type PropertyScope =
  | { readonly kind: 'session' }
  | { readonly kind: 'layerId'; readonly layerId: string }
  | { readonly kind: 'host'; readonly hostId: string };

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
  readonly step?: number;
  readonly curve?: 'linear' | 'log';
  readonly levels?: readonly { readonly value: number; readonly label: string }[];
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

/** One property and its owner bindings. A write binding pairs an operator's input with its validated owner call. */
export type PropertyDefinition<
  Key extends string,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners = undefined
> = PropertyPolicy & {
  readonly key: Key;
  readonly scope: Scope['kind'];
  readonly schema: Schema;
  readonly read: (owners: Owners, target: Scope) => z.output<Schema>;
  readonly available?: (owners: Owners, target: Scope) => boolean;
  readonly write?: {
    readonly operator: string;
    /** Encodes the existing operator's public arguments, possibly with the captured target ID. */
    readonly params: (value: z.output<Schema>, target: Scope) => unknown;
    /** Invoked only by the operator after validation and its availability check. */
    readonly apply: (owners: Owners, value: z.output<Schema>, target: Scope) => unknown;
  };
  readonly ui?: Omit<PropertyUiHints, 'min' | 'max'> & {
    readonly min?: number | ((owners: Owners, target: Scope) => number);
    readonly max?: number | ((owners: Owners, target: Scope) => number);
  };
};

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

/** Reactive read and write intent for one target. The intent must be dispatched by the operator registry. */
export type PropertyHandle<Value extends PropertyValue> = {
  readonly read: Accessor<Value>;
  readonly available: Accessor<boolean>;
  readonly ui: Accessor<PropertyUiHints | undefined>;
  /** Returns undefined for an observation. Availability and validation are checked during dispatch. */
  readonly command: (value: Value) => { readonly id: string; readonly params: unknown } | undefined;
  readonly describe: () => PropertyDescriptor;
};

/** Binds a property on lookup under the caller's Solid owner, capturing the layer or host target if present. */
export function bindProperty<
  Key extends string,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners
>(
  definition: PropertyDefinition<Key, Scope, Schema, Owners>,
  owners: Owners,
  target: Scope
): PropertyHandle<z.output<Schema>> {
  const scope = { ...target };
  const read = createMemo(() => definition.read(owners, scope));
  const available = () => definition.available?.(owners, scope) ?? true;
  const ui = createMemo<PropertyUiHints | undefined>((previous) => {
    if (!definition.ui) {
      return undefined;
    }

    const { min, max, ...hints } = definition.ui;
    const minimum = typeof min === 'function' ? min(owners, scope) : min;
    const maximum = typeof max === 'function' ? max(owners, scope) : max;
    if (previous && previous.min === minimum && previous.max === maximum) {
      return previous;
    }

    return {
      ...hints,
      ...(minimum !== undefined ? { min: minimum } : {}),
      ...(maximum !== undefined ? { max: maximum } : {})
    };
  });
  const { $schema: _ignored, ...schema } = z.toJSONSchema(definition.schema, { unrepresentable: 'any' });

  return {
    read,
    available,
    ui,
    command(value) {
      const binding = definition.write;
      return binding && { id: binding.operator, params: binding.params(value, scope) };
    },
    describe() {
      const hints = ui();
      return {
        key: definition.key,
        scope: { ...scope },
        schema,
        value: read(),
        available: available(),
        ...(definition.write && { writeOperator: definition.write.operator }),
        persistence: definition.persistence,
        undo: definition.undo,
        commit: definition.commit,
        ...(hints && { ui: hints })
      };
    }
  };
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
