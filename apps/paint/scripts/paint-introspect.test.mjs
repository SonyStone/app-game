import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createIntrospectionServer, runPaintIntrospection } from './paint-introspect.mjs';

const cli = fileURLToPath(new URL('./paint-introspect.mjs', import.meta.url));
const timeout = 60_000;

test('stdout is one JSON document with definitions from the runtime registries', { timeout }, async () => {
  const { properties, operators, features, renderGraph, parts, ...extra } = JSON.parse(run());
  assert.deepEqual(extra, {});

  const server = await createIntrospectionServer();
  try {
    const runner = server.environments.ssr.runner;
    const { paintPropertyDefinitions, brushSettingDefinitions, layerPropertyDefinitions, formatPropertyKey } =
      await runner.import('/src/features/properties/index.ts');
    assert.deepEqual(properties.map(({ key }) => key), [
      ...Object.values(paintPropertyDefinitions), ...brushSettingDefinitions, ...Object.values(layerPropertyDefinitions)
    ].map(({ address }) => formatPropertyKey(address)));
    assert.equal(properties.length, 149);
    assert.ok(properties.every(({ key, path }) => formatPropertyKey(path) === key));
    assert.deepEqual(properties.find(({ key }) => key === 'brush.size').ui.dynamic, ['max']);
    const layerProperties = properties.filter(({ scope }) => scope.kind === 'layerId');
    assert.ok(layerProperties.length);
    for (const property of layerProperties) {
      assert.match(property.key, /^layer\[id\]\./);
      assert.equal(property.path.layerId, null);
      assert.deepEqual(property.capabilities, { writable: true, requiresTarget: true });
      assert.equal(property.writeOperator, 'layer.action');
      assert.equal(property.available, 'dynamic');
      assert.ok(!Object.hasOwn(property, 'value'));
    }

    const operatorIds = new Set(operators.map(({ id }) => id));
    assert.equal(operatorIds.size, operators.length);
    for (const { key, writeOperator } of properties) {
      if (writeOperator !== undefined) {
        assert.ok(operatorIds.has(writeOperator), `${key} writes through unlisted operator ${writeOperator}`);
      }
    }
    assert.equal(operators.find(({ id }) => id === 'studio.openBrushEditor').availability, 'always');
    assert.equal(operators.find(({ id }) => id === 'studio.openAbrViewer').availability, 'dynamic');
    assert.ok(operators.every((operator) => !Object.hasOwn(operator, 'enabled')));

    assert.ok(features.length > 1);
    assert.equal(features[0].id, 'host');
    assert.equal(new Set(features.map(({ id }) => id)).size, features.length);
    const provided = new Set();
    for (const feature of features) {
      assert.deepEqual(Object.keys(feature).sort(), ['id', 'provides', 'requires']);
      for (const key of feature.requires) {
        assert.ok(provided.has(key), `${feature.id} requires ${key} before it is provided`);
      }

      for (const key of feature.provides) {
        assert.ok(!provided.has(key), `${key} already provided`);
        provided.add(key);
      }
    }

    const passesPath = fileURLToPath(new URL('../../../packages/paint-core/src/gpu/frameComposerPasses.ts', import.meta.url));
    const { frameComposerPasses } = await runner.import(passesPath);
    assert.deepEqual(renderGraph, frameComposerPasses);
    assert.deepEqual(renderGraph.map(({ name }) => name), [
      'clear-composition', 'compose-layers', 'resolve-viewport', 'present-viewport',
      'schedule-present-callback', 'upload-virtual-pages', 'copy-presented-pixels'
    ]);
    assert.deepEqual(renderGraph.filter(({ debugOnly }) => debugOnly).map(({ name }) => name), ['copy-presented-pixels']);
    assert.equal(renderGraph.find(({ name }) => name === 'clear-composition').damageOnly, true);
    assert.ok(renderGraph.find(({ name }) => name === 'resolve-viewport').condition);
    const outputs = new Set(renderGraph.flatMap((pass) => pass.outputs));
    for (const pass of renderGraph) {
      assert.ok(pass.inputs.every((input) => outputs.has(input)));
      assert.ok(pass.priority);
      assert.match(pass.clip, /^(damage|viewport)$/);
    }

    const { partDefinition, partDefinitions, outsideParts, replacedKinds } = await runner.import('/src/variants/lego/parts.tsx');
    assert.deepEqual(parts.base.map(({ kind }) => kind), partDefinitions.map(({ kind }) => kind));
    assert.deepEqual(parts.outside.map(({ kind }) => kind), outsideParts.map(({ kind }) => kind));
    assert.deepEqual(parts.aliases, replacedKinds);
    for (const { kind } of [...parts.base, ...parts.outside]) {
      assert.equal(partDefinition(kind)?.kind, kind);
    }

    for (const [retired, current] of Object.entries(parts.aliases)) {
      assert.equal(partDefinition(retired)?.kind, current);
    }

    assert.equal(partDefinition('preset:custom-id')?.kind, 'preset:*');
    assert.ok(parts.outside.some(({ kind }) => kind === 'value:grid-size'));
  } finally {
    await server.close();
  }
});

test('keeps import and serialization logs off stdout', { timeout }, () => {
  const noisyModule = 'data:text/javascript,' + encodeURIComponent(`
    console.log('from a module');
    console.info('info');
    console.debug('debug');
    console.table([{ source: 'import table' }]);
    process.stdout.write('direct import write');
  `);
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { runPaintIntrospection, createIntrospectionServer } from ${JSON.stringify(new URL('./paint-introspect.mjs', import.meta.url).href)};
    await runPaintIntrospection(['--section=renderGraph'], async () => {
      const server = await createIntrospectionServer();
      const runner = server.environments.ssr.runner;
      const load = runner.import.bind(runner);
      runner.import = async (path) => {
        await import(${JSON.stringify(noisyModule)});
        const { frameComposerPasses } = await load(path);
        const toJSON = () => {
          console.log('while serializing');
          return frameComposerPasses;
        };
        return { frameComposerPasses: { toJSON } };
      };
      return server;
    });
  `], { encoding: 'utf8', timeout });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(run('--section=renderGraph')));
  assert.match(result.stderr, /from a module\ninfo\ndebug\n/);
  assert.match(result.stderr, /import table/);
  assert.match(result.stderr, /direct import write/);
  assert.match(result.stderr, /while serializing/);
});

test('restores the stdout writer after a loader failure', async () => {
  const write = process.stdout.write;
  await assert.rejects(runPaintIntrospection([], async () => {
    throw new Error('could not start loader');
  }), /could not start loader/);
  assert.equal(process.stdout.write, write);
});

test('filters a section and pretty-prints to stdout or a file', { timeout }, (t) => {
  const formatted = run('--section', 'renderGraph', '--pretty');
  assert.match(formatted, /^\{\n {2}"renderGraph": \[/);
  const expected = JSON.parse(formatted);
  assert.deepEqual(Object.keys(expected), ['renderGraph']);
  assert.deepEqual(JSON.parse(run('--section=renderGraph')), expected);

  const directory = mkdtempSync(join(tmpdir(), 'paint-introspect-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'paint metadata.json');
  assert.equal(run('--section', 'renderGraph', '--pretty', '--out', file), '');
  assert.equal(readFileSync(file, 'utf8'), formatted);
});

test('reports invalid sections on stderr and documents pnpm invocation in help', { timeout }, () => {
  const result = spawnSync(process.execPath, [cli, '--section', 'browser'], { encoding: 'utf8', timeout });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Expected --section properties\|operators\|features\|renderGraph\|parts/);
  assert.match(run('--help'), /pnpm -s paint:introspect.*--out <file>/);
});

function run(...args) {
  return execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout });
}
