// @vitest-environment jsdom
import { defaultBrush } from '@app-game/paint-core/brush';
import { render } from '@solidjs/web';
import { createEffect, createRoot, flush } from 'solid-js';
import { expect, it, vi } from 'vitest';
import {
  brushCategories,
  brushSettingName,
  getBrushSetting,
  numberSettings,
  replacedSettings
} from '../../features/brush-editor';
import { dispatchPropertyWrite } from '../../features/operators';
import { removePart, type Board } from './board';
import { createBoard } from './createBoard';
import { LegoServicesContext, type LegoServices } from './LegoServices';
import { PartFrame } from './PartFrame';
import { boxSections, partDefinition } from './parts';
import { brushSettingKind, brushValueProjections } from './parts/brushChannels';
import type { PartBinding } from './parts/definition';
import { unitSuffix } from './parts/ValueEntry';
import { brushValueParts, roundedValue } from './parts/values';
import { createTestServices } from './testServices';

it('generates unique names across the registry, keeping the names parts had', () => {
  const rows = brushCategories.flatMap((c) => numberSettings(c.settings).map((s) => ({ c, s })));
  const names = rows.map(({ c, s }) => brushSettingName(c, s));
  expect(new Set(names).size).toBe(names.length);
  const named = (id: string) => names[rows.findIndex(({ s }) => s.id === id)];
  expect(named('abr-brushPose-tiltX')).toBe('Tilt X');
  expect(named('abr-colorDynamics-fade')).toBe('FG/BG fade length');
  expect(named('abr-shapeDynamics-sizeJitter')).toBe('Size jitter');
  expect(named('spacing')).toBe('Tip spacing');
  expect(named('hardness')).toBe('Hardness');
  for (const { s } of rows) {
    expect(partDefinition(brushSettingKind(s.id))).toBeDefined();
    expect(boxSections.flatMap((s) => s.kinds)).not.toContain(`value:brush:${s.id}`);
  }
});

it('uses the registry’s ranges, units, curves and writes, for a round brush and its Photoshop groups', async () => {
  let dispose!: () => void;
  const { services, brush, brushSettings } = createRoot((stop) => {
    dispose = stop;
    return createTestServices();
  });
  try {
    const bindSetting = (id: string) => {
      const entry = brushValueProjections.find((candidate) => candidate.id === `brush:${id}`)!;
      const property = services.properties.bind(entry.path as Exclude<typeof entry.path, (...args: never[]) => unknown>);
      return {
        property,
        write: (value: number) =>
          property.available() ? dispatchPropertyWrite(services.operators, property, value, 'part') : undefined
      };
    };
    const flow = bindSetting('flow');
    expect(flow.property.ui()?.unit).toBe('%');
    expect(flow.property.ui()?.max).toBe(100);
    await flow.write(35);
    flush();
    expect(flow.property.read()).toBe(35);
    expect(brush().flow).toBeCloseTo(0.35);

    // A round tip at full roundness looks the same at any angle: Angle takes edits once Roundness is lowered.
    const angle = bindSetting('abr-tip-angle');
    expect(angle.property.available()).toBe(false);
    await angle.write(45);
    flush();
    expect(brushSettings.view()!.values.angle).toBe(0);
    expect(brush().engine).toBeUndefined();
    const roundness = bindSetting('abr-tip-roundness');
    await roundness.write(50);
    flush();
    expect(angle.property.available()).toBe(true);
    expect(angle.property.ui()?.min).toBe(-180);
    expect(angle.property.ui()?.max).toBe(180);
    expect(angle.property.ui()?.unit).toBe('°');
    await angle.write(45);
    flush();
    expect(angle.property.read()).toBe(45);

    // A part of a switched-off group ignores writes until the group is on.
    const scatter = bindSetting('abr-scattering-scatter');
    expect(scatter.property.available()).toBe(false);
    await scatter.write(120);
    flush();
    expect(brushSettings.view()!.values.scattering.scatter).toBe(0);
  } finally {
    dispose();
  }
});

it('loads a board with every row ID a part was ever stored by, each a live part of the right setting and units', () => {
  // Every number row of Paint's and ABR's studio schemas before they became one registry (2026-11-19), and the
  // smoothing parts that were replaced before them.
  const old = [
    ...['size', 'opacity', 'flow', 'hardness', 'spacing', 'smoothing', 'stabilizer-level', 'stabilization'],
    ...['abr-tool-opacity', 'abr-tool-flow', 'abr-tool-strength', 'abr-tool-wetness', 'abr-tool-load', 'abr-tool-mix'],
    ...['abr-tip-diameter', 'abr-tip-spacing', 'abr-tip-angle', 'abr-tip-roundness', 'abr-tip-hardness'],
    ...['sizeJitter', 'minimumDiameter', 'sizeFade', 'tiltScale', 'sizeMinimum', 'angleJitter', 'angleFade'].map(
      (key) => `abr-shapeDynamics-${key}`
    ),
    ...['roundnessJitter', 'roundnessMinimum', 'roundnessFade', 'roundnessControlMinimum'].map(
      (key) => `abr-shapeDynamics-${key}`
    ),
    ...['opacity', 'flow', 'wetness', 'mix'].flatMap((name) =>
      ['Jitter', 'Minimum', 'Fade'].map((key) => `abr-transfer-${name}${key}`)
    ),
    ...['scatter', 'fade', 'count', 'countJitter', 'countFade'].map((key) => `abr-scattering-${key}`),
    ...['scale', 'brightness', 'contrast', 'depth', 'depthJitter', 'minimumDepth', 'depthFade'].map(
      (key) => `abr-texture-${key}`
    ),
    ...['diameter', 'hardness', 'spacing', 'angle', 'roundness', 'scatter', 'count'].map(
      (key) => `abr-dualBrush-${key}`
    ),
    ...['hueJitter', 'saturationJitter', 'brightnessJitter', 'purity', 'foregroundBackgroundJitter', 'fade'].map(
      (key) => `abr-colorDynamics-${key}`
    ),
    ...['tiltX', 'tiltY', 'rotation', 'pressure'].map((key) => `abr-brushPose-${key}`),
    'abr-smoothing-amount',
    ...['density', 'length', 'thickness', 'stiffness', 'clumping'].map((key) => `abr-bristle-${key}`),
    ...['softness', 'length', 'cutoff', 'granularity', 'streakiness', 'splatSize', 'splatCount'].map(
      (key) => `abr-erodible-${key}`
    )
  ];
  // The kind a part of each row was stored by: Size and Opacity always were the board's own.
  const kinds = old.map((id) => (id === 'size' || id === 'opacity' ? `value:${id}` : `value:brush:${id}`));
  localStorage.clear();
  let stop!: () => void;
  const saved = createRoot((dispose) => {
    stop = dispose;
    return createBoard();
  });
  saved.set({
    panels: [
      {
        id: 'brush-pins',
        floating: true,
        at: { x: 0.5, y: 0.1 },
        parts: kinds.map((kind, row) => ({
          id: `part-${row}`,
          kind,
          cell: { column: 0, row },
          span: { columns: 4, rows: 1 }
        }))
      }
    ]
  });
  stop();

  const { services } = createRoot((dispose) => {
    stop = dispose;
    return createTestServices();
  });
  // A Photoshop preset's merged rows now edit the setting every brush shares, in the same units.
  const units: Record<string, string> = { size: 'px', opacity: '%', flow: '%', hardness: '%', spacing: '%' };
  const host = document.createElement('div');
  document.body.append(host);
  const unmount = render(
    () => (
      <LegoServicesContext value={services}>
        {kinds.map((kind) => (
          <PartFrame kind={kind} span={{ columns: 6, rows: 1 }} />
        ))}
      </LegoServicesContext>
    ),
    host
  );
  try {
    flush();
    const loaded = createRoot((dispose) => {
      const board = createBoard();
      const parts = board.latest().panels.flatMap((panel) => panel.parts.map((part) => part.kind));
      dispose();
      return parts;
    });
    expect(loaded).toEqual(kinds);
    for (const [at, kind] of kinds.entries()) {
      const definition = partDefinition(kind);
      expect(definition, kind).toBeDefined();
      expect(host.querySelectorAll('[data-part-kind]')[at], kind).toBeDefined();
      const id = old[at]!;
      const current = Object.hasOwn(replacedSettings, id) ? replacedSettings[id]! : id;
      if (units[current]) {
        expect(definition!.kind, kind).toBe(brushSettingKind(current));
      }
    }
    for (const [old, current] of Object.entries(replacedSettings)) {
      expect(partDefinition(`value:brush:${old}`), old).toBe(partDefinition(brushSettingKind(current)));
      const entry = brushValueProjections.find((c) => `value:${c.id}` === brushSettingKind(current));
      const unit = entry
        ? services.properties.bind(entry.path as Exclude<typeof entry.path, (...args: never[]) => unknown>).ui()?.unit
        : units[current];
      expect(unit, old).toBe(units[current]);
    }
  } finally {
    unmount();
    host.remove();
    stop();
    localStorage.clear();
  }
});

it('reloads plates of brush setting parts made by the pin buttons, known kinds and removed ones alike', () => {
  localStorage.clear();
  const part = (id: string, kind: string, row: number) => ({
    id,
    kind,
    cell: { column: 0, row },
    span: { columns: 4, rows: 1 }
  });
  const stored: Board = {
    panels: [
      {
        id: 'brush-pins',
        floating: true,
        at: { x: 0.7, y: 0.15 },
        parts: [part('flow', 'value:brush:flow', 0), part('future', 'value:brush:removed-setting', 1)]
      }
    ]
  };
  let stop!: () => void;
  const saved = createRoot((dispose) => {
    stop = dispose;
    return createBoard();
  });
  saved.set(stored);
  stop();
  createRoot((dispose) => {
    const board = createBoard();
    const kinds = board.latest().panels.flatMap((panel) => panel.parts.map((p) => p.kind));
    expect(kinds).toEqual(['value:brush:flow', 'value:brush:removed-setting']);
    expect(partDefinition('value:brush:removed-setting')).toBeUndefined();
    // The pins' plate still goes with its last part.
    const loaded = board.latest();
    expect(removePart(removePart(loaded, 'flow'), 'future').panels).toHaveLength(0);
    dispose();
  });
  localStorage.clear();
});

it('keeps unavailable parts named and inert, and revives them when the brush supports them again', () => {
  let stop!: () => void;
  const { services, setBrush } = createRoot((dispose) => {
    stop = dispose;
    return createTestServices();
  });
  const host = document.createElement('div');
  document.body.append(host);
  const unmount = render(
    () => (
      <LegoServicesContext value={services}>
        <PartFrame kind="value:brush:hardness" span={{ columns: 6, rows: 1 }} />
        <PartFrame kind="value:brush:abr-tip-angle" span={{ columns: 6, rows: 1 }} />
      </LegoServicesContext>
    ),
    host
  );
  try {
    flush();
    expect(host.textContent).toContain('Angle');
    const hardness = host.querySelector('[data-part-kind="value:brush:hardness"]')!;
    expect(hardness.querySelector('[aria-disabled="false"]')).not.toBeNull();
    setBrush({ ...defaultBrush(), engine: { id: 'textured', settings: { tipId: 'test' } } });
    flush();
    expect(hardness.querySelector('[aria-disabled="true"]')).not.toBeNull();
    expect(hardness.textContent).toContain('Hardness—');
    expect(hardness.textContent).not.toContain('Inactive');
    const input = hardness.querySelector('[role="slider"]')!;
    const press = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10 });
    input.dispatchEvent(press);
    input.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 20 }));
    expect(press.defaultPrevented).toBe(true);
    setBrush(defaultBrush());
    flush();
    expect(hardness.querySelector('[aria-disabled="false"]')).not.toBeNull();
  } finally {
    unmount();
    host.remove();
    stop();
  }
});

it('reuses the Size and Opacity parts for those settings and removes floating point noise', () => {
  for (const id of ['size', 'opacity']) {
    expect(partDefinition(`value:brush:${id}`)).toBeUndefined();
    expect(brushSettingKind(id)).toBe(`value:${id}`);
    expect(partDefinition(brushSettingKind(id))).toBeDefined();
  }

  expect(brushSettingKind('flow')).toBe('value:brush:flow');
  expect(roundedValue(0.30000000000000004, 0.1)).toBe(0.3);
  expect(roundedValue(1.234, 0.05)).toBe(1.25);
});

it('puts a space between a value and a unit that is a word, and none before a symbol', async () => {
  expect(unitSuffix('marks')).toBe('\u00a0marks');
  for (const unit of ['%', '°', 'px', '']) {
    expect(unitSuffix(unit)).toBe(unit);
  }

  let dispose!: () => void;
  const { services } = createRoot((stop) => {
    dispose = stop;
    return createTestServices();
  });
  try {
    await services.operators.dispatch('brush.setSetting', { id: 'abr-shapeDynamics-useShapeDynamics', value: true });
    await services.operators.dispatch('brush.setSetting', { id: 'abr-shapeDynamics-sizeControl', value: '1' });
    await services.operators.dispatch('brush.setSetting', { id: 'abr-shapeDynamics-sizeFade', value: 80 });
    flush();
    expect(bindBrushPart(services, 'value:brush:abr-shapeDynamics-sizeFade').text).toBe('80\u00a0marks');
    expect(bindBrushPart(services, 'value:brush:flow').text).toBe('35%');
  } finally {
    dispose();
  }
});

it('edits a setting from a part and from outside the UI through the same brush.setSetting operator', async () => {
  let dispose!: () => void;
  const { services, brush } = createRoot((stop) => {
    dispose = stop;
    return createTestServices();
  });
  try {
    const events: { id: string; params: unknown; source?: string; status: string }[] = [];
    services.operators.observe(({ id, params, source, outcome }) => events.push({ id, params, source, status: outcome.status }));
    const entry = brushValueProjections.find((candidate) => candidate.id === 'brush:flow')!;
    const flow = services.properties.bind(entry.path as Exclude<typeof entry.path, (...args: never[]) => unknown>);
    // The default brush's flow is 35%, so writing it again is no edit.
    expect(dispatchPropertyWrite(services.operators, flow, 35, 'part')).toBeUndefined();
    await dispatchPropertyWrite(services.operators, flow, 45, 'part');
    flush();

    const write = services.properties.prepareWrite('brush.setting[flow]', 60);
    expect(write).toEqual({ status: 'dispatch', id: 'brush.setSetting', params: { id: 'flow', value: 60 } });
    if (write.status === 'dispatch') {
      await services.operators.dispatch(write.id, write.params, { source: 'debug' });
    }
    flush();
    expect(brush().flow).toBeCloseTo(0.6);
    expect(services.properties.bindBrushSetting(getBrushSetting('flow')!).property.read()).toBe(60);
    expect(events).toEqual([
      { id: 'brush.setSetting', params: { id: 'flow', value: 45 }, source: 'part', status: 'committed' },
      { id: 'brush.setSetting', params: { id: 'flow', value: 60 }, source: 'debug', status: 'committed' }
    ]);

    // The value it already has, a switched-off group, an unknown row and a value of the wrong kind send nothing.
    expect(services.properties.prepareWrite('brush.setting[flow]', 60)).toEqual({ status: 'noop', reason: 'The property is unchanged.' });
    expect(services.properties.prepareWrite('brush.setting[abr-scattering-scatter]', 120)).toMatchObject({ status: 'refused', code: 'disabled' });
    expect(services.properties.prepareWrite('brush.setting[nope]', 1)).toMatchObject({ status: 'refused', code: 'invalid-params' });
    expect(services.properties.prepareWrite('brush.setting[flow]', true)).toMatchObject({ status: 'refused', code: 'invalid-params' });
    expect(await services.operators.dispatch('brush.setSetting', { id: 'flow', value: 'x' })).toMatchObject({
      status: 'refused', code: 'invalid-params'
    });
    expect(events).toHaveLength(3);
  } finally {
    dispose();
  }
});

it.each([
  { order: 'flow, then spacing', writes: [['flow', 45], ['spacing', 30]] },
  { order: 'spacing, then flow', writes: [['spacing', 30], ['flow', 45]] },
  { order: 'a toggle, then a number', writes: [['abr-scattering-useScattering', true], ['flow', 45]] },
  { order: 'a number, then a toggle', writes: [['flow', 45], ['abr-scattering-useScattering', true]] }
] as const)('keeps every setting written in one turn: $order', async ({ writes }) => {
  let dispose!: () => void;
  const { services } = createRoot((stop) => {
    dispose = stop;
    return createTestServices();
  });
  try {
    // No flush between the writes: the second edits the document the first left, not the one reactive reads show.
    const outcomes = writes.map(([id, value]) => services.operators.dispatch('brush.setSetting', { id, value }));
    const [first, second] = await Promise.all(outcomes);
    expect(second).toMatchObject({ status: 'committed', value: 'published' });
    expect(first).toMatchObject(writes[0][0] === 'abr-scattering-useScattering'
      ? { status: 'noop', value: 'superseded' }
      : { status: 'committed', value: 'published' });
    flush();
    for (const [id, value] of writes) {
      expect(services.properties.bindBrushSetting(getBrushSetting(id)!).property.read(), id).toBe(value);
    }
  } finally {
    dispose();
  }
});

it('drags a setting with one dispatch and one document patch per changed move, and publishes the last edit', async () => {
  let dispose!: () => void;
  const { services, brush } = createRoot((stop) => {
    dispose = stop;
    return createTestServices();
  });
  const host = document.createElement('div');
  document.body.append(host);
  const unmount = render(
    () => (
      <LegoServicesContext value={services}>
        <PartFrame kind="value:brush:flow" span={{ columns: 2, rows: 1 }} look="number" />
      </LegoServicesContext>
    ),
    host
  );
  const write = vi.spyOn(getBrushSetting('flow')!, 'write');
  try {
    // Scattering puts the brush on the ABR renderer, whose edits resolve after the turn they are made in.
    await services.operators.dispatch('brush.setSetting', { id: 'abr-scattering-useScattering', value: true });
    flush();
    let publications = 0;
    createRoot(() => createEffect(() => brush().flow, () => void publications++));
    flush();
    publications = 0;
    write.mockClear();
    const outcomes: unknown[] = [];
    services.operators.observe(({ outcome }) => outcomes.push({ status: outcome.status, value: outcome.value }));
    const input = host.querySelector('input')!;
    input.setPointerCapture = vi.fn();
    input.hasPointerCapture = vi.fn(() => true);
    pointer(input, 'pointerdown', 100);
    for (let move = 1; move <= 20; move++) {
      pointer(input, 'pointermove', 100 + move * 4);
    }
    pointer(input, 'pointerup', 180);

    // Each move echoes at once; every edit but the last is overtaken before it resolves.
    await vi.waitFor(() => expect(outcomes).toHaveLength(20));
    flush();
    expect(write).toHaveBeenCalledTimes(20);
    expect(outcomes).toEqual([
      ...Array.from({ length: 19 }, () => ({ status: 'noop', value: 'superseded' })),
      { status: 'committed', value: 'published' }
    ]);
    expect(publications).toBe(1);
    expect(brush().flow).toBeCloseTo((services.properties.bindBrushSetting(getBrushSetting('flow')!).property.read() as number) / 100);
  } finally {
    write.mockRestore();
    unmount();
    host.remove();
    dispose();
  }
});

/** Binds one brush-value part definition for inspecting its formatted text without mounting DOM. */
function bindBrushPart(services: LegoServices, kind: string) {
  const frame: PartBinding = {
    width: 140,
    height: 44,
    open: false,
    kind,
    span: { columns: 6, rows: 1 },
    look: 'slider',
    mode: 'live',
    command:
      (command) =>
      (...args) => {
        command(...args);
      },
    onPopup: vi.fn(),
    onOpen: vi.fn(),
    onDone: vi.fn()
  };
  return brushValueParts.find((part) => part.kind === kind)!.needs(services, frame);
}

/** Flushes between real pointer events, preserving Solid 2's event-local write timing. */
function pointer(input: HTMLInputElement, type: string, x: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
  input.dispatchEvent(event);
  flush();
}
