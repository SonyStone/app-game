import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createIntrospectionServer } from './paint-introspect.mjs';

const cli = fileURLToPath(new URL('./paint-introspect.mjs', import.meta.url));

test('stdout is one JSON document with definitions from the runtime registries', { timeout: 15_000 }, async () => {
  const { properties, operators, features, renderGraph, parts, ...extra } = JSON.parse(run());
  assert.deepEqual(extra, {});

  const server = await createIntrospectionServer();
  try {
    const runner = server.environments.ssr.runner;
    const { paintPropertyDefinitions, layerPropertyDefinitions } = await runner.import('/src/features/properties/index.ts');
    assert.deepEqual(properties.map(({ key }) => key), [
      ...Object.values(paintPropertyDefinitions), ...Object.values(layerPropertyDefinitions)
    ].map(({ key }) => key));
    assert.deepEqual(properties.find(({ key }) => key === 'brush.size').ui.dynamic, ['max']);
    const layerProperties = properties.filter(({ scope }) => scope.kind === 'layerId');
    assert.ok(layerProperties.length);
    for (const property of layerProperties) {
      assert.match(property.key, /^layer\[id\]\./);
      assert.equal(property.writeOperator, 'layer.action');
      assert.equal(property.available, 'dynamic');
      assert.ok(!Object.hasOwn(property, 'value'));
    }

    const { createPaintOperators } = await runner.import('/src/features/operators/index.ts');
    const { createLegoOperators } = await runner.import('/src/variants/lego/legoOperators.ts');
    const host = new Proxy({}, { get: () => assert.fail('Reading a host callback while building definitions') });
    const runtimeOperators = [...createPaintOperators(), ...createLegoOperators(host)];
    assert.deepEqual(operators.map(({ id }) => id), runtimeOperators.map(({ id }) => id));
    assert.equal(new Set(operators.map(({ id }) => id)).size, operators.length);
    for (const [index, definition] of runtimeOperators.entries()) {
      assert.equal(operators[index].availability, definition.when ? 'dynamic' : 'always');
      assert.equal(Object.hasOwn(operators[index], 'params'), definition.params !== undefined);
      assert.ok(!Object.hasOwn(operators[index], 'enabled'));
    }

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

test('filters a section and pretty-prints to stdout or a file', (t) => {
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

test('reports invalid sections on stderr and documents pnpm invocation in help', () => {
  const result = spawnSync(process.execPath, [cli, '--section', 'browser'], { encoding: 'utf8', timeout: 15_000 });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Expected --section properties\|operators\|features\|renderGraph\|parts/);
  assert.match(run('--help'), /pnpm -s paint:introspect.*--out <file>/);
});

function run(...args) {
  return execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 15_000 });
}
