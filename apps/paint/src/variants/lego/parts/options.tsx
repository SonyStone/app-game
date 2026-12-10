import { cellRange } from '../options';
import { unitSuffix } from './ValueEntry';
import { buildValueBinding, defineValueView, roundedValue } from './values';

/** The kind of the grid size's part, which shows only on the Options sheet. */
export const gridSizeKind = 'value:grid-size';

/**
 * The grid's cell edge as a value part: a slider with its value chip and keypad, in pixels within `cellRange`. It
 * reads the cell in use, the host's or the device's default until the user chooses one, and writes the user's choice,
 * which the whole editor follows at once (see `createLegoOptions`). It stays out of the box.
 */
export const gridSizePart = defineValueView(
  { id: 'grid-size', group: 'interface', label: 'Grid size', studioOnly: true },
  (services, frame) => {
    const { min, max, step } = cellRange;
    const value = () => services.workspace.cell();
    let start: number = min;
    const write = (cell: number) => services.operators.dispatch('studio.setGridCell', { cell }, { source: 'part' });

    return buildValueBinding(frame, {
      id: 'grid-size',
      label: () => 'Grid size',
      short: () => 'Grid',
      unit: () => 'px',
      min: () => min,
      max: () => max,
      step: () => step,
      value,
      fraction: () => (value() - min) / (max - min),
      format: (of) => `${roundedValue(of, step)}${unitSuffix('px')}`,
      onStart: () => {
        start = value();
      },
      onInput: (fraction) => write(min + fraction * (max - min)),
      onNumberInput: write,
      onNumberCommit: write,
      onCommit: () => {},
      onCancel: () => write(start)
    });
  }
);
