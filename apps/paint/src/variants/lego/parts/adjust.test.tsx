// @vitest-environment jsdom
import { newAdjustmentSettings } from '@app-game/paint-core/adjustments';
import { createDocument } from '@app-game/paint-core/document';
import { render } from '@solidjs/web';
import { flush } from 'solid-js';
import { afterEach, expect, it } from 'vitest';
import { LegoServicesContext } from '../LegoServices';
import { PartFrame } from '../PartFrame';
import { createTestServices } from '../testServices';

const disposers: (() => void)[] = [];

afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  localStorage.clear();
});

it('puts the chosen adjustment on the active layer and goes on to its settings', () => {
  const { host, state, button, spies } = mountPopup();
  const { activeId } = state();
  expect(host.textContent).toContain('Adjust Layer 1');

  button('Hue/Saturation').click();
  flush();
  expect(spies.layerAction).toHaveBeenCalledExactlyOnceWith({
    type: 'add-adjustment',
    settings: newAdjustmentSettings('hueSaturation'),
    place: { parentId: null, anchorId: activeId, side: 'above' },
    clipping: true
  });
  expect(host.querySelector('h2')!.textContent).toBe('Hue/Saturation');
  expect(host.querySelectorAll('[role="slider"]')).toHaveLength(3);
});

it('opens an active adjustment on its settings, and offers the adjustments again on another layer', () => {
  const { host, state, select, button } = mountPopup();
  const layer = state().activeId;
  button('Curves').click();
  flush();
  expect(host.querySelector('[aria-label="Tone curve"]')).not.toBeNull();

  select(layer);
  expect(button('Curves')).toBeDefined();
  expect(host.querySelector('[aria-label="Tone curve"]')).toBeNull();
});

/** The popup over a drawing that takes an adjustment as the engine does: above the active layer, and active. */
function mountPopup() {
  const created = createTestServices();
  const doc = createDocument();
  let current = doc.state();
  const show = (next: typeof current) => {
    current = next;
    created.setLayerState(next);
    flush();
  };
  created.setLayerState(current);
  created.spies.layerAction.mockImplementation((action) => {
    if (action.type === 'add-adjustment') {
      const adjustment = {
        ...current.layers[0]!,
        id: 'adjustment',
        clipping: true,
        isAdjustment: true as const,
        adjustmentSettings: action.settings
      };
      show({
        ...current,
        nodes: [...current.nodes, { ...adjustment, kind: 'raster' }],
        layers: [...current.layers, adjustment],
        activeId: adjustment.id
      });
    }
  });
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <LegoServicesContext value={created.services}>
          <PartFrame kind="layers:adjust" popup />
        </LegoServicesContext>
      ),
      host
    )
  );
  flush();

  return {
    host,
    state: () => current,
    select: (activeId: string) => show({ ...current, activeId }),
    spies: created.spies,
    button: (name: string) => [...host.querySelectorAll('button')].find(({ textContent }) => textContent === name)!
  };
}
