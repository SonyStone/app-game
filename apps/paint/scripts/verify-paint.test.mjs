import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { createPlan, executeStep, gitChanges, verify } from './verify-paint.mjs';

test('tiers include the optional lab, deduplicate suites, and expose the bundle gate in build and all', () => {
  const ids = plan => plan.map(step => step.id);
  assert.deepEqual(ids(createPlan(['fast'], undefined, true)), [
    'paint-gpu-typecheck', 'paint-gpu-unit', 'paint-core-typecheck', 'paint-core-unit', 'brush-preview-typecheck', 'brush-preview-unit',
    'paint-typecheck', 'paint-unit', 'paint-lab-typecheck', 'paint-lab-unit', 'devtools-node', 'scripts-node'
  ]);
  assert.deepEqual(ids(createPlan(['fast'], undefined, false)), ids(createPlan(['fast'], undefined, true)).filter(id => !id.startsWith('paint-lab')));
  assert.deepEqual(ids(createPlan(['gpu', 'lego', 'gpu'])), ['gpu', 'session', 'lego']);
  assert.deepEqual(ids(createPlan(['build'])), ['build']);
  assert.deepEqual(ids(createPlan(['all'])).slice(-5), ['gpu', 'session', 'e2e', 'lego', 'build']);
});

test('affected paths select downstream consumers and narrow only devtools-only e2e runs', () => {
  const affected = (...files) => createPlan(['all'], files, true);
  assert.deepEqual(affected('apps/paint/README.md', 'docs/example.png'), []);
  assert.deepEqual(affected(), []);
  const fullPlan = createPlan(['all'], undefined, true);
  assert.deepEqual(affected('packages/paint-gpu/src/paintRound.ts'), fullPlan);
  assert.deepEqual(affected('packages/paint-core/src/tiles.ts'), fullPlan.filter(step => !step.id.startsWith('paint-gpu-')));
  assert.deepEqual(affected('pnpm-lock.yaml'), createPlan(['all'], undefined, true));
  assert.deepEqual(affected('apps/paint-lab/src/variants.ts').map(step => step.id), ['paint-lab-typecheck', 'paint-lab-unit']);
  for (const path of ['apps/paint/scripts/paint-introspect.mjs', 'apps/paint/scripts/paint-introspect.test.mjs']) {
    assert.deepEqual(affected(path).map(step => step.id), ['scripts-node']);
  }
  for (const path of ['apps/paint-lab/docs/component-choices.json', 'apps/paint-lab/src/docs/icon.svg']) {
    assert.deepEqual(affected(path).map(step => step.id), ['paint-lab-typecheck', 'paint-lab-unit']);
  }

  const protocol = 'apps/paint/scripts/paint-devtools/protocol.mjs';
  const plan = affected(protocol);
  assert.deepEqual(plan.map(step => step.id), ['devtools-node', 'e2e']);
  assert.equal(plan[1].argv.at(-1), 'devtools-mcp.spec.ts');
  assert.ok(affected(protocol, 'apps/paint/src/editor.ts').find(step => step.id === 'e2e').argv.every(arg => !arg.endsWith('.spec.ts')));
  assert.ok(affected('apps/paint/scripts/paint-devtools/limits.mjs').some(step => step.id === 'paint-unit'));
});

test('git inputs preserve base commits, both rename paths, staged, unstaged and untracked files', t => {
  const cwd = tempDirectory(t);
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '--quiet');
  git('config', 'user.email', 'verify@example.test');
  git('config', 'user.name', 'Verifier');
  for (const path of ['old', 'edited']) {
    writeFileSync(join(cwd, path), 'before');
  }
  git('add', 'old', 'edited');
  git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  git('tag', 'base');
  renameSync(join(cwd, 'old'), join(cwd, 'renamed'));
  git('add', 'old', 'renamed');
  git('-c', 'commit.gpgsign=false', 'commit', '-qm', 'rename');
  writeFileSync(join(cwd, 'staged'), 'new');
  git('add', 'staged');
  writeFileSync(join(cwd, 'edited'), 'changed');
  writeFileSync(join(cwd, 'line\nbreak'), '');
  assert.deepEqual(gitChanges('base', cwd), ['edited', 'line\nbreak', 'old', 'renamed', 'staged']);
});

test('list prints filtered executable commands, defaults to fast/master, and writes nothing', async t => {
  const dir = tempDirectory(t);
  const lines = [];
  const options = {
    print: line => lines.push(line), resultsDir: join(dir, 'results'),
    changedFiles(base) {
      assert.equal(base, 'master');
      return ['apps/paint/scripts/paint-devtools/server.mjs'];
    },
    runStep: () => assert.fail('list invoked a process')
  };
  assert.equal(await verify(['--affected', '--list'], options), 0);
  assert.deepEqual(lines, ['devtools-node  node --test --test-reporter=tap scripts/paint-devtools/*.test.mjs', '1 steps planned.']);
  lines.length = 0;
  await verify(['--tier', 'e2e,gpu', '--tier', 'fast', '--list', '--affected'], options);
  assert.deepEqual(lines.slice(1), ['e2e  pnpm test:e2e --output=test-results/playwright devtools-mcp.spec.ts', '2 steps planned.']);
  assert.equal(existsSync(options.resultsDir), false);
  await assert.rejects(verify(['--tier', 'unknown'], options), /Expected --tier/);
});

test('a CLI launched through a symlink prints the JSON plan on stdout and progress on stderr', t => {
  const scripts = join(tempDirectory(t), 'scripts');
  symlinkSync(import.meta.dirname, scripts, 'dir');
  const result = spawnSync(process.execPath, [join(scripts, 'verify-paint.mjs'), '--list', '--tier', 'build', '--json'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).steps.map(step => step.id), ['build']);
  assert.match(result.stderr, /1 steps planned/);
});

test('an empty affected plan records the skip in the default file, stdout and human output', async t => {
  const resultsDir = tempDirectory(t);
  const lines = [];
  const json = [];
  const code = await verify(['--affected', '--json'], {
    resultsDir, print: line => lines.push(line), stdout: line => json.push(line), changedFiles: () => ['README.md']
  });
  assert.equal(code, 0);
  const summary = JSON.parse(readFileSync(join(resultsDir, 'verify-summary.json')));
  assert.deepEqual(json.map(line => JSON.parse(line)), [summary]);
  assert.deepEqual(summary.steps, []);
  assert.equal(summary.skipped, 'no affected steps');
  assert.ok(lines.some(line => line.includes(summary.skipped)));
});

test('a failed step preserves its code and log, subsequent success cannot mask it', async t => {
  const resultsDir = tempDirectory(t);
  const output = join(resultsDir, 'custom', 'summary.json');
  const lines = [];
  const files = ['apps/paint/scripts/paint-devtools/server.mjs'];
  const exitCode = await verify(['--affected', 'origin/main', '--tier', 'all', '--json-file', output], {
    resultsDir, print: line => lines.push(line),
    changedFiles(base) {
      assert.equal(base, 'origin/main');
      return files;
    },
    runStep({ id }, path) {
      if (id === 'devtools-node') {
        writeFileSync(path, 'protocol assertion failed\n# pass 3\n# fail 1\n# skipped 2\n# todo 0\n');
        return 7;
      }
      writeFileSync(join(resultsDir, 'results.json'), JSON.stringify({ stats: { expected: 4, unexpected: 0, skipped: 1, flaky: 0 } }));
      return 0;
    }
  });
  assert.equal(exitCode, 1);
  assert.ok(lines.some(line => line.includes('protocol assertion failed')));
  const summary = JSON.parse(readFileSync(output));
  assert.deepEqual(summary.affected, { base: 'origin/main', files });
  assert.deepEqual(summary.tiers, ['all']);
  assert.equal(summary.ok, false);
  assert.deepEqual(summary.steps.map(step => [step.id, step.ok, step.exitCode, step.counts]), [
    ['devtools-node', false, 7, { passed: 3, failed: 1, skipped: 2 }],
    ['e2e', true, 0, { passed: 4, failed: 0, skipped: 1 }]
  ]);
  for (const step of summary.steps) {
    assert.equal(basename(step.cwd), 'paint');
    assert.equal(step.logPath, join(resultsDir, 'verify', step.id + '.log'));
    assert.ok(Number.isInteger(step.durationMs) && step.durationMs >= 0);
    assert.ok(step.command.includes(step.id === 'e2e' ? 'test:e2e' : '--test'));
  }
});

test('bail stops at the first failure even with parallel requested', async t => {
  const ids = [];
  const code = await verify(['--tier', 'all', '--parallel', '--bail'], {
    resultsDir: tempDirectory(t), print() {}, runStep({ id }) { ids.push(id); return 9; }
  });
  assert.equal(code, 1);
  assert.deepEqual(ids, ['paint-gpu-typecheck']);
});

test('parallel fast steps finish before each exclusive suite, counts require current evidence', async t => {
  const resultsDir = tempDirectory(t);
  writeFileSync(join(resultsDir, 'results.json'), JSON.stringify({ stats: { expected: 99, unexpected: 0, skipped: 0, flaky: 0 } }));
  let active = 0;
  let peak = 0;
  const exclusive = [];
  const code = await verify(['--parallel', '--tier', 'all'], {
    resultsDir, print() {},
    async runStep({ id, tier }, log) {
      if (tier !== 'fast') {
        exclusive.push([id, active]);
      }
      active++;
      peak = Math.max(active, peak);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      if (id === 'paint-unit') {
        writeFileSync(log, '  Tests  11 passed | 1 skipped (12)\n');
      }
      return 0;
    }
  });
  assert.equal(code, 0);
  assert.ok(peak > 1);
  assert.deepEqual(exclusive, [['gpu', 0], ['session', 0], ['e2e', 0], ['lego', 0], ['build', 0]]);
  const summary = JSON.parse(readFileSync(join(resultsDir, 'verify-summary.json')));
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.affected, { base: null, files: [] });
  assert.deepEqual(summary.steps.find(step => step.id === 'paint-unit').counts, { passed: 11, failed: 0, skipped: 1 });
  assert.deepEqual(summary.steps.filter(step => step.counts).map(step => step.id), ['paint-unit']);
});

test('a real command preserves exit code 3 as a failed step', async t => {
  const run = fixtureRunner(tempDirectory(t));
  const result = await run('unit', 'process.exit(3)');
  assert.equal(result.exitCode, 3);
  assert.equal(result.ok, false);
});

test('aborting a real command removes its detached grandchild', async t => {
  const directory = tempDirectory(t);
  const run = fixtureRunner(directory);
  const controller = new AbortController();
  const grandchild = "require('node:fs').writeFileSync('grandchild.pid', String(process.pid)); setTimeout(() => {}, 15000)";
  const script = "require('node:child_process').spawn(process.execPath, ['-e', " + JSON.stringify(grandchild) + "], { detached: true })";
  const result = run('abort', script, { signal: controller.signal });
  let pid;
  try {
    pid = await t.waitFor(() => {
      const value = Number(readFileSync(join(directory, 'grandchild.pid'), 'utf8'));
      assert.ok(Number.isInteger(value) && value > 0);
      return value;
    });
  } finally {
    controller.abort();
    assert.equal((await result).ok, false);
  }
  await t.waitFor(() => {
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  });
});

test('a successful build command must produce JavaScript and pass each marker check', async t => {
  const directory = tempDirectory(t);
  const run = fixtureRunner(directory);
  const distDir = join(directory, 'dist');
  const assets = join(distDir, 'assets');
  mkdirSync(assets, { recursive: true });
  const build = () => run('build', 'process.exit(0)', { distDir });
  const missing = await build();
  assert.equal(missing.ok, false);
  assert.match(readFileSync(missing.logPath, 'utf8'), /No built JavaScript/);
  writeFileSync(join(assets, 'editor.js'), 'self.editor = true;');
  assert.equal((await build()).ok, true);
  for (const marker of [
    '__paintDebug', 'mockLayers', '__paintLegoDebug', '__paintBreadcrumbSink',
    'Paint intent recording is already active.', 'Paint replay stroke plan drift', 'Receipt hashing stopped with the runtime.'
  ]) {
    writeFileSync(join(assets, 'worker.js'), 'self.' + marker);
    const result = await build();
    assert.equal(result.ok, false);
    assert.match(readFileSync(result.logPath, 'utf8'), new RegExp(marker));
  }
});

/** Runs a Node snippet with the same command, logging and post-build checks as the CLI. */
function fixtureRunner(directory) {
  return (id, script, { distDir, signal } = {}) => executeStep(
    { id, argv: [process.execPath, '-e', script], cwd: directory, distDir },
    { logDir: directory, resultsDir: directory, print() {}, signal }
  );
}

function tempDirectory(t) {
  const path = mkdtempSync(join(tmpdir(), 'verify-paint-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}
