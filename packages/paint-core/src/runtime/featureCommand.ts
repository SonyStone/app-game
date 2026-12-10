import type { Command, RuntimeContext } from './context';

/** Evaluates the registered feature command against the current value. The caller owns settlement. */
export function applyFeatureCommand({ modules, document }: RuntimeContext, command: Command<'feature'>) {
  const feature = modules.features.find(({ id }) => id === command.feature);
  if (!feature?.apply) {
    throw new Error(`Document feature "${command.feature}" does not accept commands.`);
  }
  return feature.apply(document.features[feature.id], command.command);
}
