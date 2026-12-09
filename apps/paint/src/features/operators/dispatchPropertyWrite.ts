import type { PropertyHandle, PropertyValue } from '../properties';
import type { OperatorDispatcher, OperatorSource } from './createOperatorRegistry';

/** Dispatches a writable handle's edit with the original operator's validation, guard and trace. */
export function dispatchPropertyWrite<Value extends PropertyValue>(
  dispatcher: Pick<OperatorDispatcher, 'dispatch'>,
  handle: PropertyHandle<Value>,
  value: NoInfer<Value>,
  source: OperatorSource
) {
  const command = handle.command(value);
  if (command) {
    return dispatcher.dispatch(command.id, command.params, { source });
  }
}
