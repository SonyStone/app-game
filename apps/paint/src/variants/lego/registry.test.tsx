// @vitest-environment jsdom
import { render } from '@solidjs/web';
import { createMemo, createRoot, createSignal, flush, Show } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { builtInPresets, StrokePreview } from '../../features/brush-library';
import { path } from '../../features/properties';
import { createGrid } from './grid';
import { createKits } from './kits';
import { LegoServicesContext } from './LegoServices';
import { LookChooser } from './LookChooser';
import { PartFrame } from './PartFrame';
import { partDefinitions } from './parts';
import type { PartBinding, PartMode } from './parts/definition';
import { defineNumericPart, type NumericPartProjection } from './parts/values';
import { BlockView, PartsTray } from './PartsTray';
import { createTestFileCommands, createTestServices } from './testServices';

// The renderer is tested in paint-core; this suite exercises every real binding and controlled view.
const rendering = vi.hoisted(() => ({ updates: vi.fn(), dispose: vi.fn() }));
vi.mock('@app-game/paint-core/preview/client', () => ({
  attachStrokePreview: () => ({ update: rendering.updates, pause: vi.fn(), dispose: rendering.dispose })
}));

const disposers: (() => void)[] = [];
const observations = new Map<Element, IntersectionObserverCallback>();
beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(element: Element) {
        observations.set(element, this.callback);
      }
      unobserve(element: Element) {
        observations.delete(element);
      }
      disconnect() {}
    }
  );
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.clearAllMocks();
});
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  flush();
  observations.clear();
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(['live', 'edit', 'preview'] satisfies PartMode[])(
  'renders every registered kind and look in %s mode',
  (mode) => {
    const { services, errors } = owned(createTestServices);
    services.presets.all = () => [builtInPresets[0]!];
    for (const definition of partDefinitions) {
      for (const look of definition.looks?.looks ?? [undefined]) {
        mount(() => (
          <LegoServicesContext value={services}>
            <PartFrame
              kind={definition.family === 'preset' ? `preset:${builtInPresets[0]!.id}` : definition.kind}
              look={look?.id}
              span={look ? createGrid(() => undefined).minimumSpan(look.min) : { columns: 2, rows: 2 }}
              mode={mode}
            />
          </LegoServicesContext>
        ));
      }
    }

    intersectAll(true);
    expect(document.querySelector('[aria-label^="Broken part:"]')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
    expect(document.querySelectorAll('[data-part-kind]')).toHaveLength(
      partDefinitions.reduce((count, definition) => count + (definition.looks?.looks.length ?? 1), 0)
    );
  }
);

it.each(['edit', 'preview'] satisfies PartMode[])(
  '%s bindings never run commands or write preferences, even with scripted events',
  (mode) => {
    const { services } = owned(createTestServices);
    const mutations = collectMocks(services).filter(
      (command) =>
        mode === 'preview' ||
        (!Object.is(command, services.document.wantThumbnails) && !Object.is(command, services.document.thumbnail))
    );
    const storage = vi.spyOn(Storage.prototype, 'setItem');
    const timers = vi.spyOn(globalThis, 'setTimeout');
    for (const definition of partDefinitions) {
      mount(() => (
        <LegoServicesContext value={services}>
          <PartFrame kind={definition.kind} span={{ columns: 5, rows: 5 }} mode={mode} />
        </LegoServicesContext>
      ));
    }

    intersectAll(true);
    for (const button of document.querySelectorAll('button')) {
      button.click();
    }
    for (const input of document.querySelectorAll('input')) {
      input.value = '#00ff00';
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    flush();

    for (const command of mutations) {
      expect(command).not.toHaveBeenCalled();
    }
    expect(storage).not.toHaveBeenCalled();
    expect(timers).not.toHaveBeenCalled();
  }
);

it('continues observing a preview while offscreen and resumes its live colors on re-entry', () => {
  const { services, setBrush } = owned(createTestServices);
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="color:pair" mode="preview" span={{ columns: 2, rows: 1 }} />
    </LegoServicesContext>
  ));
  expect(document.querySelector('[aria-label="Foreground color"]')).toBeNull();
  intersectAll(true);
  expect(document.querySelector('[aria-label="Foreground color"]')).not.toBeNull();
  intersectAll(false);
  expect(document.querySelector('[aria-label="Foreground color"]')).toBeNull();
  setBrush((brush) => ({ ...brush, color: '#0000ff' }));
  flush();
  intersectAll(true);
  expect((document.querySelector('[aria-label="Foreground color"]') as HTMLElement).style.background).toBe(
    'rgb(0, 0, 255)'
  );
});

it.each(['live', 'edit', 'preview'] satisfies PartMode[])('renders each definition popup in %s mode', (mode) => {
  const { services, errors } = owned(createTestServices);
  for (const definition of partDefinitions.filter((definition) => definition.hasPopup)) {
    mount(() => (
      <LegoServicesContext value={services}>
        <PartFrame kind={definition.kind} popup mode={mode} />
      </LegoServicesContext>
    ));
  }
  intersectAll(true);
  expect(document.querySelector('[aria-label^="Broken part:"]')).toBeNull();
  expect(errors).not.toHaveBeenCalled();
});

it('owns list thumbnails through Edit and resize, releases in previews, and guards list commands', () => {
  const { services, spies } = owned(createTestServices);
  const release = vi.fn();
  services.document.wantThumbnails = vi.fn(() => release);
  const [span, setSpan] = createSignal({ columns: 5, rows: 5 });
  const [mode, setMode] = createSignal<PartMode>('preview');
  const dispose = mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="layers:list" span={span()} mode={mode()} immediate />
    </LegoServicesContext>
  ));
  expect(services.document.wantThumbnails).not.toHaveBeenCalled();
  document.querySelector<HTMLButtonElement>('[aria-label^="Select "]')!.click();
  expect(spies.layerAction).not.toHaveBeenCalled();
  setMode('live');
  flush();
  expect(services.document.wantThumbnails).toHaveBeenCalledExactlyOnceWith(26);
  // Two columns keep the rows; one column would turn the list into its picture (see `layers:list`).
  setSpan({ columns: 2, rows: 3 });
  setMode('edit');
  flush();
  expect(services.document.wantThumbnails).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  setMode('preview');
  flush();
  expect(release).toHaveBeenCalledOnce();
});

it.each(['number', 'knob', 'slider'])(
  'routes one layer opacity change per %s gesture through the guarded layer command',
  (look) => {
    const { services, spies } = owned(createTestServices);
    mount(() => (
      <LegoServicesContext value={services}>
        <PartFrame kind="value:layer-opacity" span={{ columns: 2, rows: 1 }} look={look} />
      </LegoServicesContext>
    ));
    const input = document.querySelector<HTMLInputElement>('[aria-label="Layer opacity"]')!;
    input.getBoundingClientRect = () => new DOMRect(0, 0, 240, 44);
    input.setPointerCapture = vi.fn();
    input.hasPointerCapture = vi.fn(() => true);
    const pointer = (type: string, x: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x });
      Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'pen' } });
      input.dispatchEvent(event);
      flush();
    };
    pointer('pointerdown', 200);
    pointer('pointermove', 180);
    pointer('pointermove', 160);
    expect(spies.layerAction).not.toHaveBeenCalled();
    pointer('pointerup', 160);
    expect(spies.layerAction).toHaveBeenCalledOnce();
    expect(spies.layerAction).toHaveBeenCalledWith({
      type: 'update',
      id: services.document.state().activeId,
      patch: { opacity: expect.any(Number) }
    });
    spies.layerAction.mockClear();
    pointer('pointerdown', 200);
    pointer('pointermove', 140);
    pointer('pointercancel', 140);
    expect(spies.layerAction).not.toHaveBeenCalled();
  }
);

it('binds symmetry modes, QuickShape and pressure through their narrow commands', () => {
  const { services, spies, setSymmetryMode } = owned(createTestServices);
  setSymmetryMode('vertical');
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="action:symmetry" span={{ columns: 3, rows: 2 }} />
      <PartFrame kind="action:quickshape" />
      <PartFrame kind="action:pressure" />
    </LegoServicesContext>
  ));
  const symmetry = document.querySelector<HTMLButtonElement>('[aria-label="Symmetry"]')!;
  expect(symmetry.title).toBe('Symmetry');
  expect(symmetry.getAttribute('aria-pressed')).toBe('true');
  symmetry.click();
  expect(spies.symmetryToggle).toHaveBeenCalledOnce();
  const select = document.querySelector<HTMLSelectElement>('[aria-label="Paint symmetry mode"]')!;
  select.value = 'radial';
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flush();
  expect(spies.symmetrySetMode).toHaveBeenCalledWith('radial');
  expect(symmetry.title).toBe('Symmetry');
  expect(symmetry.textContent).toBe('Symmetry');
  document.querySelector<HTMLButtonElement>('[aria-label="QuickShape"]')!.click();
  expect(spies.quickShapeToggle).toHaveBeenCalledOnce();
  document.querySelector<HTMLButtonElement>('[aria-label="Pressure calibration"]')!.click();
  expect(spies.openPen).toHaveBeenCalledWith(false);
  expect(spies.windowToggle).not.toHaveBeenCalled();
});

it('binds the controlled foreground/background pair to its narrow swap command', () => {
  const { services, spies } = owned(createTestServices);
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="color:pair" span={{ columns: 2, rows: 1 }} />
    </LegoServicesContext>
  ));
  document.querySelector<HTMLButtonElement>('[aria-label="Background color: swap with the foreground"]')!.click();
  expect(spies.swapColors).toHaveBeenCalledOnce();
});

it('keeps shared Coolorus choices across a look change, lift-style remount and reload', () => {
  const { services } = owned(createTestServices);
  const [look, setLook] = createSignal('coolorus');
  const [mounted, setMounted] = createSignal(true);
  // Frame replacement models lifting between hosts; settings belong to neither frame nor look.
  mount(() => (
    <LegoServicesContext value={services}>
      <Show when={mounted()}>
        <PartFrame kind="color:wheel" look={look()} span={{ columns: 4, rows: 4 }} />
      </Show>
    </LegoServicesContext>
  ));
  const settings = document.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')!;
  settings.click();
  flush();
  services.color.coolorus.update({ lockLightness: true });
  flush();
  expect(services.color.coolorus.settings()).toEqual({ hues: 'rgb', lockLightness: true });
  setLook('square');
  flush();
  setLook('coolorus');
  flush();
  expect(document.querySelector('[aria-label="Hue"]')).not.toBeNull();
  setMounted(false);
  flush();
  setMounted(true);
  flush();
  expect(document.querySelector('[aria-label="Hue"]')).not.toBeNull();
  const reloaded = owned(createTestServices);
  expect(reloaded.services.color.coolorus.settings()).toEqual({ hues: 'rgb', lockLightness: true });
});

it('unmounts and remounts the actual look chooser previews as they scroll out and in', () => {
  const { services } = owned(createTestServices);
  mount(() => (
    <LegoServicesContext value={services}>
      <LookChooser
        part={{ id: 'picker', kind: 'color:wheel', cell: { column: 0, row: 0 }, span: { columns: 1, rows: 1 } }}
        onLook={vi.fn()}
      />
    </LegoServicesContext>
  ));
  const frames = [...document.querySelectorAll('[data-mode="preview"]')];
  expect(frames).toHaveLength(5);
  expect(frames.every((frame) => frame.childElementCount === 0)).toBe(true);
  intersectAll(true);
  expect(frames.every((frame) => frame.childElementCount > 0)).toBe(true);
  intersectAll(false);
  expect(frames.every((frame) => frame.childElementCount === 0)).toBe(true);
  intersectAll(true);
  expect(frames.every((frame) => frame.childElementCount > 0)).toBe(true);
});

it('keeps brush tile DOM identity when the library list gains a preset', () => {
  const { services } = owned(createTestServices);
  const initial = builtInPresets[0]!;
  const [presets, setPresets] = createSignal([initial]);
  services.presets.all = presets;
  const kits = owned(createKits);
  mount(() => (
    <LegoServicesContext value={services}>
      <PartsTray
        open={true}
        presets={presets}
        kits={kits}
        files={createTestFileCommands()}
        onLift={vi.fn()}
        onLiftKit={vi.fn()}
        onReset={vi.fn()}
        onClose={vi.fn()}
        flashKit={undefined}
      />
    </LegoServicesContext>
  ));
  // Brushes have no category of their own; the search finds them.
  const search = document.querySelector<HTMLInputElement>('input[aria-label="Search parts"]')!;
  search.value = 'brush';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  flush();
  const tile = document.querySelector(`[title="${initial.name}"]`);
  expect(tile).not.toBeNull();
  setPresets([initial, { ...initial, id: 'another', name: 'Another brush' }]);
  flush();
  expect(document.querySelector(`[title="${initial.name}"]`)).toBe(tile);
});

it('projects a numeric property using one spec, including fraction edits, number edits and exact cancellation', () => {
  const { services, spies } = owned(createTestServices);
  const spec = {
    id: 'test-opacity',
    path: path.brush.opacity,
    group: 'brush-values',
    label: 'Opacity',
    short: 'Op',
    zeroOrigin: true
  } satisfies NumericPartProjection;
  const definition = defineNumericPart(spec);
  const frame: PartBinding = {
    width: 140,
    height: 44,
    open: false,
    kind: 'value:test-opacity',
    span: { columns: 3, rows: 1 },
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
  const binding = definition.needs(services, frame);
  expect(definition.kind).toBe('value:test-opacity');
  expect(binding.fraction).toBe(1);
  binding.onStart();
  binding.onInput(0.5);
  flush();
  expect(binding.number).toBe(51);
  binding.onCancel();
  flush();
  expect(binding.number).toBe(100);
  binding.onNumberCommit(42);
  flush();
  expect(binding.text).toBe('42%');
  expect(spies.setColor).not.toHaveBeenCalled();
});

it('rejects a read-only property path instead of silently dropping writes', () => {
  const { services } = owned(createTestServices);
  const definition = defineNumericPart({
    id: 'future',
    path: path.view.zoom as unknown as NumericPartProjection['path'],
    group: 'brush-values',
    label: 'Future'
  });
  const frame: PartBinding = {
    width: 140,
    height: 44,
    open: false,
    kind: 'value:future',
    span: { columns: 3, rows: 1 },
    look: 'slider',
    mode: 'live',
    command: (command) => (...args) => command(...args),
    onPopup: vi.fn(),
    onOpen: vi.fn(),
    onDone: vi.fn()
  };
  expect(() => definition.needs(services, frame)).toThrow('Value projection future requires a writable property path');
});

it('imports a brush file and offers export only for the selected native preset', () => {
  const { services, spies } = owned(createTestServices);
  const native = builtInPresets[0]!;
  const abr = {...native, id:'abr', settings:{engine:{id:'abr', settings:{}}}};
  const [selected, select] = createSignal(native.id);
  services.tools.preset = selected;
  services.presets.all = () => [native, abr];
  services.presets.listed = services.presets.all;
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="action:brushes" popup />
    </LegoServicesContext>
  ));
  const button = () => [...document.querySelectorAll('button')].find(el => el.textContent === 'Export .paintbrush');
  button()!.click();
  expect(spies.exportBrushFile).toHaveBeenCalledWith(native.id);
  const file = new File(['sample'], 'sample.paintbrush');
  const input = document.querySelector<HTMLInputElement>('input[accept=".paintbrush,.abr"]')!;
  Object.defineProperty(input,'files',{value:[file]});
  input.dispatchEvent(new Event('change',{bubbles:true}));
  expect(spies.importBrushFile).toHaveBeenCalledWith(file);
  select(abr.id);
  flush();
  expect(button()).toBeUndefined();
});

it('gives FileMenu only the five file commands, Edit layout and Interface, and closes it after each selection', () => {
  const { services, spies } = owned(createTestServices);
  const done = vi.fn();
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="action:file" popup onDone={done} />
    </LegoServicesContext>
  ));
  expect(
    services.operators
      .list()
      .filter((op) => op.category === 'file')
      .map((op) => op.id)
      .sort()
  ).toEqual([
    'file.closePicture', 'file.copyPicture', 'file.download', 'file.exportPng', 'file.exportPsd', 'file.folder',
    'file.import', 'file.openPicture', 'file.placeImage', 'file.sharePicture'
  ]);
  for (const [label, command] of [
    ['Save drawing', spies.fileDownload],
    ['Export picture', spies.filePng],
    ['Export layers', spies.filePsd],
    ['Edit layout', spies.editLayout],
    ['Interface', spies.openOptions]
  ] as const) {
    [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find((button) => button.textContent?.includes(label))!
      .click();
    expect(command).toHaveBeenCalledOnce();
  }
  const file = new File(['drawing'], 'drawing.paint');
  for (const [index, command] of [spies.fileImport, spies.filePlace].entries()) {
    const input = document.querySelectorAll('input')[index]!;
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    expect(command).toHaveBeenCalledWith(file);
    expect(input.value).toBe('');
  }
  expect(done).toHaveBeenCalledTimes(7);
});

it('keeps FileMenu commands and completion inert in preview mode', () => {
  const { services, spies } = owned(createTestServices);
  const done = vi.fn();
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="action:file" popup mode="preview" immediate onDone={done} />
    </LegoServicesContext>
  ));
  document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]').forEach((button) => button.click());
  expect(spies.fileDownload).not.toHaveBeenCalled();
  expect(spies.filePng).not.toHaveBeenCalled();
  expect(spies.filePsd).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
});

it('mounts carried parts and kit blocks before any visibility callback, keeping them read-only', () => {
  const { services, spies } = owned(createTestServices);
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind="action:undo" mode="preview" immediate />
      <BlockView
        immediate
        parts={[{ id: 'pair', kind: 'color:pair', cell: { column: 0, row: 0 }, span: { columns: 2, rows: 1 } }]}
      />
    </LegoServicesContext>
  ));
  expect(document.querySelector('[aria-label="Foreground color"]')).not.toBeNull();
  document.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();
  expect(spies.undo).not.toHaveBeenCalled();
  expect(observations.size).toBe(0);
});

it('preserves the shared preview default background and saved-color precedence', async () => {
  mount(() => <StrokePreview settings={{ color: '#123456' }} color="#abcdef" height={80} />);
  intersectAll(true);
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenCalledWith(
      expect.objectContaining({
        background: '#333333',
        brush: expect.objectContaining({ color: '#123456' })
      })
    )
  );
});

it('samples LEGO presets in the current brush color on their normal and active tile backgrounds', async () => {
  const palette = document.createElement('style');
  palette.textContent = 'button { --lego-tile: #faf0e0; --lego-preset-active: #aabbff; }';
  document.body.append(palette);
  const { services, setBrush } = owned(createTestServices);
  const preset = { ...builtInPresets[0]!, settings: { ...builtInPresets[0]!.settings, color: '#123456' } };
  const [active, setActive] = createSignal('');
  services.presets.all = () => [preset];
  services.tools.preset = active;
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind={`preset:${preset.id}`} span={{ columns: 2, rows: 2 }} />
    </LegoServicesContext>
  ));
  intersectAll(true);
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenLastCalledWith(
      expect.objectContaining({
        background: '#faf0e0',
        brush: expect.objectContaining({ color: '#ff0000' })
      })
    )
  );
  setActive(preset.id);
  setBrush((brush) => ({ ...brush, color: '#00ff00' }));
  flush();
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenLastCalledWith(
      expect.objectContaining({
        background: '#aabbff',
        brush: expect.objectContaining({ color: '#00ff00' })
      })
    )
  );
});

it('chooses dab, short, and stroke preview variants by LEGO preset tile shape', async () => {
  const { services } = owned(createTestServices);
  const preset = builtInPresets[0]!;
  services.presets.all = () => [preset];
  const [span, setSpan] = createSignal({ columns: 1, rows: 1 });
  mount(() => (
    <LegoServicesContext value={services}>
      <PartFrame kind={`preset:${preset.id}`} span={span()} />
    </LegoServicesContext>
  ));
  intersectAll(true);
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'dab' }))
  );

  // 2x1 nameless compact pill gets a single-arc short stroke.
  setSpan({ columns: 2, rows: 1 });
  flush();
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'short' }))
  );

  // 4x1 named horizontal tile uses a 1-cell square sample beside the name -> dab.
  setSpan({ columns: 4, rows: 1 });
  flush();
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'dab' }))
  );

  // 3x2 default wide tile gets the full S-curve stroke.
  setSpan({ columns: 3, rows: 2 });
  flush();
  await vi.waitFor(() =>
    expect(rendering.updates).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'stroke' }))
  );
});

/** Finds every fake capability, including nested commands added after this test was written. */
function collectMocks(value: unknown): MockInstance[] {
  if (vi.isMockFunction(value)) {
    return [value];
  }

  if (typeof value === 'object' && value !== null) {
    return Object.values(value).flatMap(collectMocks);
  }

  return [];
}

function intersectAll(visible: boolean) {
  for (const [target, callback] of observations) {
    callback([{ target, isIntersecting: visible } as IntersectionObserverEntry], {} as IntersectionObserver);
  }
  flush();
}

function owned<T>(create: () => T) {
  return createRoot((dispose) => {
    disposers.push(dispose);
    return create();
  });
}

function mount(view: Parameters<typeof render>[0]) {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(render(view, host));
  flush();
}
