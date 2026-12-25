import { newAdjustmentSettings, type AdjustmentSettings } from '@app-game/paint-core/adjustments';
import type { GremlinDispatchOutcome, GremlinOperatorDescriptor } from '@app-game/paint-core/testing/fuzz';
import type { Page } from '@playwright/test';

/**
 * Actions the fuzzer cannot take through an operator alone: fills and picks need a contact on the canvas, and
 * adjustments, folders and masks an ID of the drawing. The target runs them under these made-up operator IDs, whose
 * parameters name layers by their place, so that a sequence replays on another drawing.
 */
export const craftGremlinOperators: readonly GremlinOperatorDescriptor[] = [
  {
    id: 'craft.fill',
    enabled: true,
    gremlin: {
      weight: 6,
      samples: [0.2, 0.35, 0.5, 0.65, 0.8].flatMap((x) =>
        (['all', 'layer'] as const).flatMap((source) =>
          [0, 3].map((gap) => ({ x, y: 0.3 + (x % 0.3), source, gap, expand: gap ? 2 : 0 }))
        )
      )
    }
  },
  {
    id: 'craft.adjust',
    enabled: true,
    gremlin: {
      weight: 4,
      adds: 'layer',
      samples: adjustmentSamples().flatMap((settings) => [true, false].map((clipping) => ({ settings, clipping })))
    }
  },
  {
    id: 'craft.tune',
    enabled: true,
    gremlin: { weight: 4, samples: adjustmentSamples().map((settings, index) => ({ settings, preview: index % 2 === 0 })) }
  },
  {
    id: 'craft.place',
    enabled: true,
    gremlin: {
      weight: 5,
      samples: [0, 1, 2, 3].flatMap((from) =>
        ([0, 1, 2, 'out'] as const).flatMap((into) => [true, false].map((clipping) => ({ from, into, clipping })))
      )
    }
  },
  {
    id: 'craft.mask',
    enabled: true,
    gremlin: {
      weight: 3,
      mask: 'present',
      samples: [{ inverted: true }, { inverted: false }, { enabled: false }, { enabled: true }, { linked: false }]
    }
  },
  {
    id: 'craft.pick',
    enabled: true,
    gremlin: { weight: 3, samples: [0.25, 0.4, 0.5, 0.6, 0.75].map((x) => ({ x, y: 1 - x })) }
  }
];

/** Runs one of {@link craftGremlinOperators} on the open drawing; a drawing without what it needs refuses it. */
export async function dispatchCraftGremlin(page: Page, id: string, params: unknown): Promise<GremlinDispatchOutcome> {
  return page.evaluate(
    async ({ id, params }) => {
      const debug = window.__paintDebug!;
      const given = params as Record<string, unknown>;
      const { layers, activeId } = debug.getState();
      const refused = (reason: string) =>
        ({ status: 'refused', code: 'disabled', reason, requestId: crypto.randomUUID() }) as const;
      const open = (operator: string) => debug.listOperators().some((entry) => entry.id === operator && entry.enabled);
      const press = async () => {
        const canvas = document.querySelector('canvas')!;
        const { left, top, width, height } = canvas.getBoundingClientRect();
        const at = { clientX: left + width * (given.x as number), clientY: top + height * (given.y as number) };
        const pen = { ...at, pointerId: 77, pointerType: 'pen', isPrimary: true, bubbles: true, cancelable: true };
        canvas.dispatchEvent(new PointerEvent('pointerdown', { ...pen, button: 0, buttons: 1, pressure: 0.5 }));
        canvas.dispatchEvent(new PointerEvent('pointerup', { ...pen, button: 0, buttons: 0 }));
        await debug.waitSettled({ persisted: false });
      };
      if (open('transform.confirm')) {
        return refused('A transform is open.');
      }

      const revision = debug.getState().revision;
      const settled = async () => {
        await debug.waitSettled({ persisted: false });
        return debug.getState().revision === revision
          ? ({ status: 'noop', reason: 'Nothing changed.', requestId: crypto.randomUUID() } as const)
          : ({ status: 'committed', requestId: crypto.randomUUID() } as const);
      };

      switch (id) {
        case 'craft.fill': {
          const { source, gap, expand } = given;
          if (!debug.getState().activePaintable || layers.find((layer) => layer.id === activeId)?.kind === 'group') {
            return refused('Nothing to fill.');
          }

          await debug.dispatch('fill.configure', { source, gap, expand });
          await debug.dispatch('tool.choose', { tool: 'fill' });
          await press();
          await debug.dispatch('tool.choose', { tool: 'brush' });
          return settled();
        }

        case 'craft.adjust':
          return debug.dispatch('layer.action', {
            type: 'add-adjustment', settings: given.settings, clipping: given.clipping
          });

        case 'craft.tune': {
          const adjustment = layers.findLast(({ name }) => name === 'Curves' || name === 'Hue/Saturation');
          if (!adjustment) {
            return refused('There is no adjustment.');
          }

          if (given.preview) {
            await debug.dispatch('layer.previewAdjustment', { id: adjustment.id, settings: given.settings });
          }

          return debug.dispatch('layer.action', { type: 'adjust', id: adjustment.id, settings: given.settings });
        }

        case 'craft.place': {
          const groups = layers.filter(({ kind }) => kind === 'group');
          const layer = layers[(given.from as number) % layers.length];
          const parent = given.into === 'out' ? undefined : groups[(given.into as number) % (groups.length || 1)];
          if (!layer || (given.into !== 'out' && !parent) || layer.id === parent?.id) {
            return refused('There is no such place.');
          }

          return debug.dispatch('layer.action', {
            type: 'relocate', id: layer.id, parentId: parent?.id ?? null, side: 'above',
            ...(layer.kind === 'raster' ? { clipping: given.clipping } : {})
          });
        }

        case 'craft.mask':
          return debug.dispatch('layer.action', { type: 'update-mask', id: activeId, patch: given });

        case 'craft.pick': {
          await debug.dispatch('layer.pick');
          await press();
          if (open('layer.pick')) {
            await debug.dispatch('session.cancel');
          }

          return settled();
        }

        default:
          return refused(`Unknown action ${id}.`);
      }
    },
    { id, params }
  );
}

/**
 * Compares the picture on the screen with what the drawing's layers add up to on the CPU, at `points` document pixels
 * spread over the middle of the drawing. Returns what differs by more than two levels, or undefined.
 */
export async function pictureMismatch(page: Page, points = 40): Promise<string | undefined> {
  return page.evaluate(async (points) => {
    const debug = window.__paintDebug!;
    const wrong: string[] = [];
    for (let index = 0; index < points; index += 1) {
      // A spread without rows or columns: multiples of two irrational steps.
      const point = {
        x: Math.round((((index * 0.754877666) % 1) - 0.5) * 900),
        y: Math.round((((index * 0.569840291) % 1) - 0.5) * 560)
      };
      await debug.dispatch('camera.navigate', { x: point.x + 0.5, y: point.y + 0.5, angle: 0, zoom: 8, mirrored: false });
      const { canvas } = await debug.waitSettled({ persisted: false });
      const { frame } = await debug.readComposedPixels({ x: 0, y: 0, width: 1, height: 1 });
      const scale = frame.width / canvas.width;
      const { data } = await debug.readComposedPixels({
        x: Math.floor((canvas.width / 2) * scale), y: Math.floor((canvas.height / 2) * scale), width: 1, height: 1
      });
      const shown = Array.from(atob(data), (char) => char.charCodeAt(0));
      const inspected = await debug.inspectPixel(point);
      if (shown.some((value, channel) => Math.abs(value - inspected.finalRgba[channel]!) > 2)) {
        const stack = inspected.layers
          .filter(({ drawn }) => drawn)
          .map(({ name, blendMode, opacity, effectiveRgba }) => `${name} ${blendMode} ${opacity} [${effectiveRgba.join()}]`);
        wrong.push(`${point.x},${point.y}: shows ${shown.join()}, adds up to ${inspected.finalRgba.join()} of ${stack.join(' | ')}`);
      }
    }

    await debug.dispatch('camera.reset');
    await debug.waitSettled({ persisted: false });
    return wrong.length ? `The picture differs from its layers at ${wrong.length} of ${points} pixels. ${wrong.slice(0, 4).join('; ')}` : undefined;
  }, points);
}

/** The composed picture, small enough to compare before and after a step that must not change it. */
export async function readPicture(page: Page) {
  const { data } = await page.evaluate(async () => {
    const debug = window.__paintDebug!;
    await debug.waitSettled({ persisted: false });
    const { frame } = await debug.readComposedPixels({ x: 0, y: 0, width: 1, height: 1 });
    return debug.readComposedPixels({ x: 0, y: 0, width: frame.width, height: frame.height });
  });
  return Buffer.from(data, 'base64');
}

/** A few settings of each adjustment, from slight to violent. */
function adjustmentSamples(): AdjustmentSettings[] {
  const curves = newAdjustmentSettings('curves') as Extract<AdjustmentSettings, { kind: 'curves' }>;
  const colors = newAdjustmentSettings('hueSaturation') as Extract<AdjustmentSettings, { kind: 'hueSaturation' }>;
  const straight = curves.curves[0]!;
  return [
    curves,
    { ...curves, curves: [[[0, 40], [128, 90], [255, 220]], straight, straight, straight] },
    { ...curves, curves: [[[0, 255], [255, 0]], straight, [[0, 0], [100, 200], [255, 255]], straight] },
    { ...colors, master: [60, 20, 0] },
    { ...colors, master: [-120, -80, 30] },
    { ...colors, colorize: true, colorized: [210, 60, -10] }
  ];
}
