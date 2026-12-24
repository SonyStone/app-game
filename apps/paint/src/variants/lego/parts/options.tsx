import { cellRange, luminanceRange } from '../options';
import { unitSuffix } from './ValueEntry';
import { defineValueView, roundedValue } from './values';

/** The kind of the grid size's part, which shows only on the Options sheet. */
export const gridSizeKind = 'value:grid-size';

/** The kind of the UI brightness slider part, which shows only on the Options sheet. */
export const uiBrightnessKind = 'value:ui-brightness';

/**
 * The grid's cell edge as a value part: a slider with its value chip and keypad, in pixels within `cellRange`. It
 * reads the cell in use, the host's or the device's default until the user chooses one, and writes the user's choice,
 * which the whole editor follows at once (see `createLegoOptions`). It stays out of the box.
 */
export const gridSizePart = defineValueView(
  { id: 'grid-size', group: 'interface', label: 'Grid size', studioOnly: true },
  (services) => {
    const { min, max, step } = cellRange;
    const value = () => services.workspace.cell();
    let start: number = min;
    const write = (cell: number) => services.operators.dispatch('studio.setGridCell', { cell }, { source: 'part' });

    return {
      id: 'grid-size',
      label: 'Grid size',
      short: 'Grid',
      unit: 'px',
      active: true,
      min,
      max,
      step,
      get value() {
        return value();
      },
      get fraction() {
        return (value() - min) / (max - min);
      },
      format: (of) => `${roundedValue(of, step)}${unitSuffix('px')}`,
      onStart() {
        start = value();
      },
      onInput: (fraction) => write(min + fraction * (max - min)),
      onNumberInput: write,
      onNumberCommit: write,
      onCommit() {},
      onCancel: () => write(start)
    };
  }
);

/**
 * Continuous UI brightness as a value part (`0` true OLED black through `92` quiet daylight): a native slider with
 * value chip and keypad on the Options → Interface sheet. Stays out of the parts box.
 */
export const uiBrightnessPart = defineValueView(
  { id: 'ui-brightness', group: 'interface', label: 'UI brightness', studioOnly: true },
  (services) => {
    const { min, max, step } = luminanceRange;
    const value = () => services.workspace.luminance();
    let start: number = min;
    const write = (luminance: number) =>
      services.operators.dispatch('studio.setLuminance', { luminance: roundedValue(luminance, step) }, { source: 'part' });

    return {
      id: 'ui-brightness',
      label: 'UI brightness',
      short: 'UI',
      unit: '%',
      active: true,
      min,
      max,
      step,
      get value() {
        return value();
      },
      get fraction() {
        return (value() - min) / (max - min);
      },
      format: (of) => `${roundedValue(of, step)}%`,
      onStart() {
        start = value();
      },
      onInput: (fraction) => write(min + fraction * (max - min)),
      onNumberInput: write,
      onNumberCommit: write,
      onCommit() {},
      onCancel: () => write(start)
    };
  }
);
