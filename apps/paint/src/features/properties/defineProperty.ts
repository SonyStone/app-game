import type { OperationSettlement } from '@app-game/paint-core/operations/document';
import { createMemo, type Accessor } from 'solid-js';
import { z } from 'zod';
import type { ConcretePropertyAddress, PropertyAddress } from './propertyAddress.mjs';
import { formatPropertyKey } from './propertyKey';

/** The owner target supplied to a property's read and write bindings. */
export type PropertyScope = { readonly kind: 'session' } | { readonly kind: 'layerId'; readonly layerId: string };

/** JSON values that can be included in a property descriptor. */
export type PropertyValue =
  | string
  | number
  | boolean
  | null
  | readonly PropertyValue[]
  | { readonly [key: string]: PropertyValue };

/** Optional presentation hints. Numeric bounds, steps, levels and curve points use display units. */
export type PropertyUiHints = {
  readonly label?: string;
  readonly short?: string;
  readonly unit?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly curve?: 'linear' | 'log';
  /** Piecewise linear mapping from slider positions in [0, 1] to display values. */
  readonly points?: readonly (readonly [position: number, value: number])[];
  readonly format?: 'integer' | 'percent' | 'degrees';
  /** Multiply a canonical value by this factor for display. Defaults to 1. */
  readonly displayScale?: number;
  readonly levels?: readonly { readonly value: number; readonly label: string; readonly zone?: string }[];
  readonly options?: readonly { readonly value: string; readonly label: string }[];
};

/** Where values live and when controls should submit an edit. */
export type PropertyPolicy = {
  readonly persistence: 'document' | 'brush-tools' | 'device' | 'workspace' | 'session';
  readonly undo: 'none' | 'document-step';
  readonly commit: 'live' | 'on-release';
};

/** The Phase 1 operation contract used to validate a property's write intent. */
export type PropertyOperation = { readonly id: string; readonly params: z.ZodType };

/** Encodes the canonical value and captured target as input to an operation. */
export type PropertyWriteBinding<Value, Scope extends PropertyScope, Operation extends PropertyOperation> = {
  readonly operation: Operation;
  readonly params: (target: Scope, value: Value) => z.input<Operation['params']>;
};

/** A property definition owns observation and write intent. The operation executes the intent. */
export type PropertyDefinition<
  Address extends PropertyAddress,
  Scope extends PropertyScope,
  Schema extends z.ZodType<PropertyValue>,
  Owners,
  Operation extends PropertyOperation = PropertyOperation
> = PropertyPolicy & {
  readonly address: Address;
  readonly schema: Schema;
  readonly read: (owners: Owners, target: Scope) => z.output<Schema>;
  readonly available?: (owners: Owners, target: Scope) => boolean;
  readonly unavailableReason?: (target: Scope) => string;
  readonly write?: PropertyWriteBinding<z.output<Schema>, Scope, Operation> & {
    /** A refusal specific to the current owners, after schema validation. */
    readonly rejects?: (value: z.output<Schema>, owners: Owners, target: Scope) => string | undefined;
    /** Suppresses an empty command. When absent, the operator settles unchanged values. */
    readonly isNoop?: (value: z.output<Schema>, current: z.output<Schema>, owners: Owners, target: Scope) => boolean;
    /** Can include same-turn writes that reactive observers do not see yet. Defaults to read availability. */
    readonly available?: (owners: Owners, target: Scope) => boolean;
  };
  readonly ui?: Omit<PropertyUiHints, DynamicHint> & {
    readonly [Hint in DynamicHint]?: PropertyUiHints[Hint] | ((owners: Owners, target: Scope) => PropertyUiHints[Hint]);
  };
  /** Optional custom text for numeric values in display units. */
  readonly formatDisplay?: (value: number) => string;
};

/** The hints a definition may compute from its live owners. */
type DynamicHint = 'min' | 'max' | 'points';
const dynamicHints = ['min', 'max', 'points'] as const satisfies readonly DynamicHint[];

/** Identifies a property and its write capability in wire data. */
export type PropertyIdentity = {
  readonly key: string;
  readonly path: PropertyAddress;
  readonly capabilities: {
    /** Whether the schema has a write operation. Check availability before editing. */
    readonly writable: boolean;
    /** Whether the template needs a layer ID before it can be read or written. */
    readonly requiresTarget: boolean;
  };
};

type DescriptorMetadata = PropertyIdentity & PropertyPolicy & {
  readonly schema: Record<string, unknown>;
  readonly writeOperator?: string;
};

/** Transport-safe snapshot of a property's current value, capabilities and presentation hints. */
export type PropertyDescriptor = DescriptorMetadata & {
  readonly scope: PropertyScope;
  readonly value: PropertyValue;
  readonly available: boolean;
  readonly ui?: PropertyUiHints;
};

/** A property's facts without live owners. Owner-dependent hints and availability are marked dynamic. */
export type PropertyFacts = DescriptorMetadata & {
  readonly scope: { readonly kind: PropertyScope['kind'] };
  readonly available: true | 'dynamic';
  readonly ui?: PropertyUiHints & { readonly dynamic?: readonly DynamicHint[] };
};

/** Reactive observation and write intent for one target. */
export type PropertyHandle<Value extends PropertyValue, Params = unknown> = {
  readonly read: Accessor<Value>;
  readonly available: Accessor<boolean>;
  readonly ui: Accessor<PropertyUiHints | undefined>;
  /** Returns undefined for a read-only property, a refusal, or a no-op the definition handles locally. */
  readonly command: (value: Value) => { readonly id: string; readonly params: Params } | undefined;
  readonly rejection: (value: Value) => string | undefined;
  readonly describe: () => PropertyDescriptor;
};

/** A bound path provides the schema, policy and conversion a projected control needs. */
export type BoundProperty<
  Value extends PropertyValue,
  Operation extends PropertyOperation = PropertyOperation,
  Scope extends PropertyScope = PropertyScope
> = PropertyHandle<Value, z.input<Operation['params']>> & PropertyPolicy & {
  readonly path: ConcretePropertyAddress;
  readonly schema: z.ZodType<Value>;
  readonly target: Scope;
  /** Convert numbers between the schema's units and the units of the UI hints without rounding. */
  readonly display: {
    readonly toDisplay: (value: number) => number;
    readonly fromDisplay: (value: number) => number;
    readonly format: (value: number) => string;
  };
  readonly write: PropertyWriteBinding<Value, Scope, Operation> | undefined;
};

/** What a write from outside the UI comes to after lookup and validation. */
export type PropertyWrite =
  | { status: 'dispatch'; id: string; params: unknown }
  | Extract<OperationSettlement, { status: 'refused' }>
  | { status: 'noop'; reason: string };

/** Creates a handle under the caller's Solid owner and captures the target for the lifetime of the handle. */
export function bindProperty<
  Scope extends PropertyScope,
  Value extends PropertyValue,
  Owners,
  Operation extends PropertyOperation
>(
  definition: PropertyDefinition<PropertyAddress, Scope, z.ZodType<Value>, Owners, Operation>,
  owners: Owners,
  target: Scope
): BoundProperty<Value, Operation, Scope> & {
  prepareWrite: (value: unknown) => PropertyWrite;
} {
  const scope = { ...target };
  const path = addressForTarget(definition.address, scope);
  const read = createMemo(() => definition.read(owners, scope));
  const available = () => definition.available?.(owners, scope) ?? true;
  const ui = createMemo<PropertyUiHints | undefined>((previous) => {
    const hints = hintsOf(definition.ui, owners, scope);
    // Preserve identity when only unrelated owner state changes.
    return previous && hints && dynamicHints.every((name) => previous[name] === hints[name]) ? previous : hints;
  });
  const binding = definition.write;
  const displayScale = definition.ui?.displayScale ?? 1;
  const toDisplay = (value: number) => value * displayScale;

  function encode(value: Value) {
    return binding && { id: binding.operation.id, params: binding.params(scope, value) };
  }

  function command(value: Value) {
    // Even a handle whose owner was disposed keeps editing its captured target.
    if (
      !binding ||
      binding.rejects?.(value, owners, scope) !== undefined ||
      binding.isNoop?.(value, definition.read(owners, scope), owners, scope)
    ) {
      return undefined;
    }

    return encode(value);
  }

  function rejection(value: Value) {
    return binding?.rejects?.(value, owners, scope) ??
      (definition.unavailableReason && !available() ? definition.unavailableReason(scope) : undefined);
  }

  return {
    path,
    target: scope,
    schema: definition.schema,
    ...policyOf(definition),
    read,
    available,
    ui,
    display: {
      toDisplay,
      fromDisplay: (value) => value / displayScale,
      format: (value) => {
        const format = definition.ui?.format;
        return definition.formatDisplay?.(toDisplay(value)) ??
          (format ? formatPropertyNumber(value, format) : String(Number(toDisplay(value).toFixed(3))));
      }
    },
    write: binding && { operation: binding.operation, params: binding.params },
    command,
    rejection,
    describe: () => liveDescriptor(definition, scope, read(), available(), ui()),
    prepareWrite(value) {
      if (!binding) {
        return { status: 'refused', code: 'disabled', reason: 'Property is read-only.' };
      }

      const parsed = definition.schema.safeParse(value);
      if (!parsed.success) {
        return { status: 'refused', code: 'invalid-params', reason: parsed.error.issues[0]?.message ?? 'Invalid value.' };
      }

      const reason = rejection(parsed.data);
      if (!(binding.available ? binding.available(owners, scope) : available()) || reason !== undefined) {
        return { status: 'refused', code: 'disabled', reason: reason ?? 'Property is unavailable for this target.' };
      }

      const intent = command(parsed.data);
      return intent ? { status: 'dispatch', ...intent } : { status: 'noop', reason: 'The property is unchanged.' };
    }
  };
}

/** Describes a live value without allocating a handle or registering a Solid owner. */
export function describeProperty<Scope extends PropertyScope, Owners>(
  definition: DescriptorDefinition & Pick<PropertyDefinition<PropertyAddress, Scope, z.ZodType<PropertyValue>, Owners>, 'read' | 'available' | 'ui'>,
  owners: Owners,
  target: Scope
): PropertyDescriptor {
  return liveDescriptor(
    definition, target, definition.read(owners, target), definition.available?.(owners, target) ?? true,
    hintsOf(definition.ui, owners, target)
  );
}

/** Describes a definition without owners. A layer definition describes its unbound template. */
export function describePropertyFacts(
  definition: DescriptorDefinition & {
    readonly available?: unknown;
    readonly ui?: Omit<PropertyUiHints, DynamicHint> & {
      readonly [Hint in DynamicHint]?: PropertyUiHints[Hint] | ((...owners: never[]) => PropertyUiHints[Hint]);
    };
  }
): PropertyFacts {
  const dynamic = dynamicHints.filter((hint) => typeof definition.ui?.[hint] === 'function');
  const ui = definition.ui && {
    ...Object.fromEntries(Object.entries(definition.ui).filter(([, hint]) => typeof hint !== 'function' && hint !== undefined)),
    ...(dynamic.length ? { dynamic } : {})
  };

  return {
    ...metadataOf(definition, definition.address),
    scope: { kind: definition.address.kind === 'layer' ? 'layerId' : 'session' },
    available: definition.available ? 'dynamic' : true,
    ...(ui && { ui })
  };
}

/** Formats a canonical numeric value using the standard presentation hint. */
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

type DescriptorDefinition = PropertyPolicy & {
  readonly address: PropertyAddress;
  readonly schema: z.ZodType<PropertyValue>;
  readonly write?: { readonly operation: PropertyOperation };
};

function liveDescriptor(
  definition: DescriptorDefinition,
  target: PropertyScope,
  value: PropertyValue,
  available: boolean,
  hints: PropertyUiHints | undefined
): PropertyDescriptor {
  return {
    ...metadataOf(definition, addressForTarget(definition.address, target)),
    scope: { ...target },
    value,
    available,
    ...(hints && { ui: hints })
  };
}

/** The identity and target requirements shared by descriptions and write responses. */
export function identifyProperty(path: PropertyAddress, writable: boolean): PropertyIdentity {
  return {
    key: formatPropertyKey(path),
    path,
    capabilities: { writable, requiresTarget: path.kind === 'layer' && path.layerId === null }
  };
}

function metadataOf(definition: DescriptorDefinition, path: PropertyAddress): DescriptorMetadata {
  const operation = definition.write?.operation;
  return {
    ...identifyProperty(path, operation !== undefined),
    schema: jsonSchemaOf(definition.schema),
    ...(operation && { writeOperator: operation.id }),
    ...policyOf(definition)
  };
}

function policyOf({ persistence, undo, commit }: PropertyPolicy): PropertyPolicy {
  return { persistence, undo, commit };
}

function addressForTarget(address: PropertyAddress, target: PropertyScope): ConcretePropertyAddress {
  if (address.kind !== 'layer') {
    return { ...address };
  }

  if (target.kind !== 'layerId') {
    throw new Error('A layer property requires a layer ID.');
  }

  return { ...address, layerId: target.layerId };
}

function hintsOf<Scope extends PropertyScope, Owners>(
  ui: PropertyDefinition<PropertyAddress, Scope, z.ZodType<PropertyValue>, Owners>['ui'],
  owners: Owners,
  target: Scope
): PropertyUiHints | undefined {
  if (!ui) {
    return undefined;
  }

  const hints: Record<string, unknown> = { ...ui };
  for (const name of dynamicHints) {
    const hint = ui[name];
    hints[name] = typeof hint === 'function' ? hint(owners, target) : hint;
  }

  for (const name of Object.keys(hints)) {
    if (hints[name] === undefined) {
      delete hints[name];
    }
  }

  return hints as PropertyUiHints;
}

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
