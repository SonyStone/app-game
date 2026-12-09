import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync,
  readFileSync, statSync, writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

const paint = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(paint, '../..');

/** Runs tiers sequentially by default. Returns 0 for success, 1 for failure, or 130 for interruption. */
export async function verify(args, {
  runStep = runCommand, print = console.log, changedFiles = gitChanges,
  resultsDir = join(paint, 'test-results'), signal
} = {}) {
  const options = parseOptions(args);
  const files = options.base ? changedFiles(options.base) : [];
  const affected = { base: options.base, files };
  const plan = createPlan(options.tiers, options.base ? files : undefined);

  if (options.list) {
    for (const step of plan) {
      const check = step.id === 'build' ? ' (check bundle for __paintDebug and mockLayers)' : '';
      print(`${step.id}  ${describe(step)}${check}`);
    }
    print(`${plan.length} steps planned.`);
    return 0;
  }

  const logDir = join(resultsDir, 'verify');
  mkdirSync(logDir, { recursive: true });
  const steps = [];
  // Bail runs one step at a time so no work is already in flight after a failure.
  for (let i = 0; i < plan.length && !signal?.aborted;) {
    const width = options.parallel && !options.bail && plan[i].tier === 'fast' && plan[i + 1]?.tier === 'fast' ? 2 : 1;
    const results = await Promise.all(plan.slice(i, i + width).map(step =>
      executeStep(step, { runStep, logDir, resultsDir, print, signal })
    ));
    steps.push(...results);
    if (options.bail && results.some(step => !step.ok)) {
      break;
    }
    i += width;
  }

  const ok = !signal?.aborted && steps.every(step => step.ok);
  const summary = { ok, tiers: options.tiers, affected, steps };
  const output = options.json ?? join(resultsDir, 'verify-summary.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(summary) + '\n');
  print(`${steps.filter(step => step.ok).length}/${steps.length} steps passed. Summary: ${output}`);
  return signal?.aborted ? 130 : Number(!ok);
}

function parseOptions(args) {
  const { values } = parseArgs({
    args: args.filter(arg => arg !== '--').map((arg, i, flags) =>
      arg === '--affected' && (!flags[i + 1] || flags[i + 1].startsWith('-')) ? '--affected=master' : arg
    ),
    options: {
      tier: { type: 'string', multiple: true }, affected: { type: 'string' }, json: { type: 'string' },
      list: { type: 'boolean' }, parallel: { type: 'boolean' }, bail: { type: 'boolean' }
    }
  });
  const tiers = [...new Set((values.tier ?? ['fast']).flatMap(value => value.split(',')))];
  if (tiers.some(tier => !['fast', 'gpu', 'e2e', 'lego', 'all'].includes(tier))) {
    throw new Error('Expected --tier fast|gpu|e2e|lego|all (repeatable or comma-separated).');
  }
  return { ...values, tiers, base: values.affected ?? null };
}

/** Includes both sides of renames, staged and unstaged edits, and nonignored new files. */
export function gitChanges(base, cwd = root) {
  function paths(...args) {
    return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
  }

  const diff = ['diff', '--name-only', '-z', '--no-renames'];
  return [...new Set([
    ...paths(...diff, '--end-of-options', `${base}...HEAD`, '--'),
    ...paths(...diff, '--cached', '--'),
    ...paths(...diff, '--'),
    ...paths('ls-files', '--others', '--exclude-standard', '-z')
  ])].sort();
}

/** Intersects tiers with the union of affected steps. An omitted file list selects the whole tier. */
export function createPlan(tiers, files, hasLab = existsSync(join(root, 'apps/paint-lab/package.json'))) {
  const targets = new Set(files?.flatMap(file => affectedPaths.find(([pattern]) => pattern.test(file))?.[1] ?? ['*']) ?? ['*']);
  const steps = [];
  function add(id, tier, group, cwd, argv, env) {
    if (!tiers.includes('all') && !tiers.includes(tier)) {
      return;
    }
    if (!targets.has('*') && !targets.has(group) && !targets.has(id)) {
      if (id !== 'e2e' || !targets.has('devtools-e2e')) {
        return;
      }
      argv.push('devtools-mcp.spec.ts');
    }
    steps.push({ id, tier, cwd, argv, env });
  }

  for (const [name, directory] of [
    ['paint-core', 'packages/paint-core'], ['brush-preview', 'packages/brush-preview'],
    ['paint', 'apps/paint'], ...(hasLab ? [['paint-lab', 'apps/paint-lab']] : [])
  ]) {
    const cwd = join(root, directory);
    add(`${name}-typecheck`, 'fast', name, cwd, ['pnpm', 'typecheck']);
    add(`${name}-unit`, 'fast', name, cwd, name === 'paint' ? ['pnpm', 'exec', 'vitest', 'run'] : ['pnpm', 'test']);
  }

  add('devtools-node', 'fast', 'paint', paint, ['node', '--test', '--test-reporter=tap', 'scripts/paint-devtools/*.test.mjs']);
  add('scripts-node', 'fast', 'paint', paint, ['node', '--test', '--test-reporter=tap', 'scripts/*.test.mjs']);
  add('gpu', 'gpu', 'paint', paint, ['pnpm', 'test:browser'], { PAINT_BROWSER_CHANNEL: process.env.PAINT_BROWSER_CHANNEL ?? 'chrome' });
  // Playwright empties its --output directory at startup. Keep the runner logs outside it.
  add('e2e', 'e2e', 'paint', paint, ['pnpm', 'test:e2e', '--output=test-results/playwright']);
  add('lego', 'lego', 'paint', paint, ['pnpm', 'test:lego']);
  add('build', 'all', 'paint', root, ['pnpm', '--filter', '@app-game/paint', 'build']);
  return steps;
}

async function executeStep(step, { runStep, logDir, resultsDir, print, signal }) {
  const started = performance.now();
  const logPath = join(logDir, `${step.id}.log`);
  const command = describe(step);
  print(`RUN  ${step.id}  ${command}`);
  writeFileSync(logPath, '');
  let exitCode = 1;
  let counts;
  try {
    const report = join(resultsDir, 'results.json');
    const previous = step.id === 'e2e' && statSync(report, { throwIfNoEntry: false });
    exitCode = await runStep(step, logPath, signal);
    if (step.id === 'e2e') {
      const current = statSync(report, { throwIfNoEntry: false });
      if (current && current.ctimeMs !== previous?.ctimeMs) {
        const { expected, unexpected, skipped, flaky } = JSON.parse(readFileSync(report)).stats;
        if ([expected, unexpected, skipped, flaky].every(Number.isInteger)) {
          counts = { passed: expected + flaky, failed: unexpected, skipped };
        }
      }
    }
  } catch (error) {
    appendFileSync(logPath, `\n${error.stack ?? error}\n`);
    exitCode = 1;
  }

  const log = stripVTControlCharacters(readFileSync(logPath, 'utf8'));
  counts ??= parseCounts(step, log);
  const ok = exitCode === 0;
  const durationMs = Math.round(performance.now() - started);
  print(`${ok ? 'PASS' : 'FAIL'} ${step.id}  ${(durationMs / 1000).toFixed(1)}s`);
  if (!ok) {
    print(log.trimEnd().split('\n').slice(-25).join('\n'));
    print(`Full log: ${logPath}`);
  }
  return { id: step.id, command, cwd: step.cwd, ok, exitCode, durationMs, logPath, ...(counts && { counts }) };
}

function describe(step) {
  const env = Object.entries(step.env ?? {}).map(([key, value]) => `${key}=${value}`);
  return [...env, ...step.argv].join(' ');
}

/** Redirects both streams to the same file. Each command owns a process group for cancellation. */
async function runCommand({ id, argv, cwd, env }, logPath, signal) {
  signal?.throwIfAborted();
  const fd = openSync(logPath, 'a');
  let child;
  try {
    child = spawn(argv[0], argv.slice(1), {
      cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', fd, fd]
    });
  } finally {
    closeSync(fd);
  }

  const stop = () => killTree(child.pid);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const exitCode = await new Promise((resolveExit, reject) => {
      child.once('error', reject);
      child.once('close', code => resolveExit(code ?? 1));
    });
    if (id === 'build' && exitCode === 0) {
      checkBundle(join(paint, 'dist'));
      appendFileSync(logPath, '\nBundle passed the __paintDebug and mockLayers check.\n');
    }
    return exitCode;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** Playwright starts detached browser and server groups. Snapshot descendants before killing their parents. */
function killTree(pid) {
  if (!pid) {
    return;
  }
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/pid', String(pid), '/t', '/f']);
    return;
  }
  const children = new Map();
  const processes = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  for (const row of processes.trim().split('\n')) {
    const [child, parent] = row.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) {
      children.set(parent, []);
    }
    children.get(parent).push(child);
  }
  const tree = [pid];
  for (const parent of tree) {
    tree.push(...(children.get(parent) ?? []));
  }
  for (const target of [-pid, ...tree.reverse()]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch (error) {
      if (error.code !== 'ESRCH') {
        throw error;
      }
    }
  }
}

/** Rejects missing JS output and either forbidden string anywhere in the distributed files. */
export function checkBundle(directory) {
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  if (!entries.some(entry => entry.name.endsWith('.js'))) {
    throw new Error(`No built JavaScript found in ${directory}`);
  }
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const contents = readFileSync(path);
    for (const marker of ['__paintDebug', 'mockLayers']) {
      if (contents.includes(marker)) {
        throw new Error(`Built bundle contains ${marker} in ${path}`);
      }
    }
  }
}

function parseCounts({ id }, log) {
  if (id.endsWith('-node')) {
    const values = ['pass', 'fail', 'skipped', 'todo'].map(label => log.match(new RegExp(`^# ${label} (\\d+)$`, 'm'))?.[1]);
    if (values.every(value => value !== undefined)) {
      const [passed, failed, skipped, todo] = values.map(Number);
      return { passed, failed, skipped: skipped + todo };
    }
  }
  if (id.endsWith('-unit')) {
    const summary = log.match(/^\s*Tests\s+([^\n]+?)\s+\((\d+)\)\s*$/m);
    if (summary) {
      const values = Object.fromEntries(Array.from(summary[1].matchAll(/(\d+) (passed|failed|skipped|todo)/g), ([, n, label]) => [label, Number(n)]));
      const counts = { passed: values.passed ?? 0, failed: values.failed ?? 0, skipped: (values.skipped ?? 0) + (values.todo ?? 0) };
      if (counts.passed + counts.failed + counts.skipped === Number(summary[2])) {
        return counts;
      }
    }
  }
}

// First match wins. Unknown inputs (workspace configs, shared packages, fixtures) exercise the entire requested tier.
const affectedPaths = [
  [/(?:^|\/)docs\/|\.(?:md|rst)$/i, []],
  [/^apps\/paint\/scripts\/verify-paint\.mjs$/, ['*']],
  [/^apps\/paint\/scripts\/verify-paint\.test\.mjs$/, ['scripts-node']],
  [/^apps\/paint\/(?:tests\/e2e\/|playwright\.config\.ts$)/, ['paint-typecheck', 'e2e']],
  [/^apps\/paint\/scripts\/paint-devtools\/(?:limits|credential)\.(?:mjs|d\.mts)$/, ['paint', 'paint-lab']],
  [/^apps\/paint\/scripts\/paint-devtools\/bridgeClient\.mjs$/, ['devtools-node', 'paint-unit', 'devtools-e2e']],
  [/^apps\/paint\/scripts\/paint-devtools(?:\/|-mcp\.mjs$)/, ['devtools-node', 'devtools-e2e']],
  [/^apps\/paint\/scripts\/compare-brush-performance/, ['scripts-node']],
  [/^apps\/paint-lab\//, ['paint-lab']],
  [/^apps\/paint\//, ['paint', 'paint-lab']],
  [/^packages\/brush-preview\//, ['brush-preview', 'paint', 'paint-lab']],
  [/^packages\/paint-core\//, ['paint-core', 'brush-preview', 'paint', 'paint-lab']]
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  process.once('SIGTERM', () => controller.abort());
  try {
    process.exitCode = await verify(process.argv.slice(2), { signal: controller.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
