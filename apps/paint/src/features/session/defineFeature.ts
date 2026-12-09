import type { SessionOwners } from './sessionRecipe';

type Key = keyof SessionOwners;

/**
 * Supplies only the `requires` keys to `init` and publishes only the `provides` keys it returns.
 * This check applies to the initializer's argument. Read session dependencies there because closed-over values
 * bypass the check.
 */
export function defineFeature<const Id extends string, Provides extends Key, Requires extends Key>(feature: {
  id: Id;
  provides: readonly Provides[];
  requires: readonly Requires[];
  init: (
    owners: Pick<SessionOwners, NoInfer<Requires>>
  ) => [Provides] extends [never] ? void : Pick<SessionOwners, NoInfer<Provides>>;
}) {
  return {
    ...feature,
    install(owners: Partial<SessionOwners>) {
      const outputs = feature.init(pick(owners, feature.requires));
      if (outputs) {
        Object.assign(owners, pick(outputs, feature.provides));
      }
    }
  };
}

/**
 * Paint has one recipe, in dependency and listener registration order. Validate the entire list before running
 * any initializer, then call each synchronously under the caller's Solid owner. There is no topological sort.
 */
export function assembleFeatures<Provides extends Key>(
  features: readonly (FeatureMetadata<Provides> & {
    install: (owners: Partial<SessionOwners>) => void;
  })[]
): Pick<SessionOwners, Provides> {
  validateFeatures(features);
  const owners: Partial<SessionOwners> = {};
  for (const feature of features) {
    feature.install(owners);
  }

  return owners as Pick<SessionOwners, Provides>;
}

type FeatureMetadata<Provides extends Key = Key> = {
  id: string;
  provides: readonly Provides[];
  requires: readonly Key[];
};

/** Checks provider uniqueness and dependency order without installing any features. */
export function validateFeatures(features: readonly FeatureMetadata[]) {
  const providers = new Map<Key, string>();
  for (const feature of features) {
    for (const key of feature.requires) {
      if (!providers.has(key)) {
        throw new Error(`Feature "${feature.id}" requires "${key}" before it has been provided.`);
      }
    }

    for (const key of feature.provides) {
      if (providers.has(key)) {
        throw new Error(`Feature "${feature.id}" provides "${key}", already provided by "${providers.get(key)}".`);
      }

      providers.set(key, feature.id);
    }
  }
}

/** Copies only declared keys, including providers whose value is explicitly undefined. */
function pick<K extends Key>(source: Partial<SessionOwners>, keys: readonly K[]): Pick<SessionOwners, K> {
  return Object.fromEntries(keys.map((key) => [key, source[key]])) as Pick<SessionOwners, K>;
}
