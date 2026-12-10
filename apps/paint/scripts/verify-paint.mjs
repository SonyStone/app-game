import { killTree } from './browser/processTree.mjs';
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync,
  readFileSync, realpathSync, statSync, writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, stripVTControlCharacters } from 'node:util';

const paint = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(paint, '../..');

/**
 * Runs selected tiers sequentially by default. Returns 0 for success, 1 for failure, or 130 for interruption.
 * @param {string[]} args CLI flags, excluding the executable and script.
 * @param {object} [options] Overrides for programmatic callers.
 * @param {typeof runCommand} [options.runStep] Runs one command and resolves to its exit code.
 * @param {(line: string) => void} [options.print] Receives progress. Defaults to stderr in JSON mode and stdout otherwise.
 * @param {(line: string) => void} [options.stdout] Receives the serialized summary in JSON mode.
 * @param {typeof gitChanges} [options.changedFiles] Lists affected repository-relative paths for the given base.
 * @param {string} [options.resultsDir] Parent of the logs and default summary, normally apps/paint/test-results.
 * @param {AbortSignal} [options.signal] Cancels active commands and prevents new steps from starting.
 */
export async function verify(args, {
  runStep = runCommand, print, stdout = console.log, changedFiles = gitChanges,
  resultsDir = join(paint, 'test-results'), signal
} = {}) {
  const options = parseOptions(args);
  print ??= options.json ? console.error : console.log;
  const files = options.base ? changedFiles(options.base) : [];
  const affected = { base: options.base, files };
  const plan = createPlan(options.tiers, options.base ? files : undefined);
  const selection = { tiers: options.tiers, affected };
  if (!plan.length) {
    selection.skipped = 'no affected steps';
    print('Skipped: no affected steps.');
  }

  if (options.list) {
    for (const step of plan) {
      const check = step.id === 'build' ? ` (check bundle for ${forbiddenMarkers.join(', ')})` : '';
      print(`${step.id}  ${describe(step)}${check}`);
    }
    print(`${plan.length} steps planned.`);
    const summary = { ok: true, ...selection, steps: plan };
    outputSummary(summary, options, stdout);
    return 0;
  }

  const logDir = join(resultsDir, 'verify');
  mkdirSync(logDir, { recursive: true });
  const steps = [];
  const failures = [];
  // Bail runs one step at a time so no work is already in flight after a failure.
  for (let i = 0; i < plan.length && !signal?.aborted;) {
    const width = options.parallel && !options.bail && plan[i].tier === 'fast' && plan[i + 1]?.tier === 'fast' ? 2 : 1;
    const results = await Promise.all(plan.slice(i, i + width).map(step =>
      executeStep(step, { runStep, logDir, resultsDir, print, signal })
    ));
    for (const { failures: cases, ...step } of results) {
      steps.push(step);
      failures.push(...cases);
    }
    if (options.bail && results.some(step => !step.ok)) {
      break;
    }
    i += width;
  }

  const ok = !signal?.aborted && steps.every(step => step.ok);
  const summary = { ok, ...selection, steps, failures };
  const output = options['json-file'] ?? join(resultsDir, 'verify-summary.json');
  outputSummary(summary, options, stdout, output);
  print(`${steps.filter(step => step.ok).length}/${steps.length} steps passed. Summary: ${output}`);
  if (failures.length) {
    printRepro(failures, print);
  }
  return signal?.aborted ? 130 : Number(!ok);
}

/** Writes a requested list report or execution summary and optionally echoes it to stdout. */
function outputSummary(summary, options, stdout, path = options['json-file']) {
  const json = JSON.stringify(summary);
  if (path) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, json + '\n');
  }
  if (options.json) {
    stdout(json);
  }
}

/** Normalizes repeated/comma-separated tiers and treats a bare --affected as a comparison to master. */
function parseOptions(args) {
  const { values } = parseArgs({
    args: args.filter(arg => arg !== '--').map((arg, i, flags) =>
      arg === '--affected' && (!flags[i + 1] || flags[i + 1].startsWith('-')) ? '--affected=master' : arg
    ),
    options: {
      tier: { type: 'string', multiple: true }, affected: { type: 'string' },
      json: { type: 'boolean' }, 'json-file': { type: 'string' },
      list: { type: 'boolean' }, parallel: { type: 'boolean' }, bail: { type: 'boolean' }
    }
  });
  const tiers = [...new Set((values.tier ?? ['fast']).flatMap(value => value.split(',')))];
  if (tiers.some(tier => !['fast', 'gpu', 'e2e', 'lego', 'build', 'all'].includes(tier))) {
    throw new Error('Expected --tier fast|gpu|e2e|lego|build|all (repeatable or comma-separated).');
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
  const matches = files?.map(file => affectedPaths.find(({ pattern }) => pattern.test(file)));
  const targets = new Set(matches?.flatMap(match => match?.targets ?? ['*']) ?? ['*']);
  const e2eSpecs = [...new Set(matches?.flatMap(match => match?.e2eSpec ? [match.e2eSpec] : []))];
  const steps = [];
  function add(id, tier, group, cwd, argv, env) {
    if (!tiers.includes('all') && !tiers.includes(tier)) {
      return;
    }
    if (!targets.has('*') && !targets.has(group) && !targets.has(id)) {
      return;
    }
    steps.push({ id, tier, cwd, argv, env });
  }

  for (const [name, directory] of [
    ['solid-gpu', 'packages/solid-gpu'],
    ['paint-gpu', 'packages/paint-gpu'], ['paint-core', 'packages/paint-core'], ['brush-preview', 'packages/brush-preview'],
    ['paint', 'apps/paint'], ...(hasLab ? [['paint-lab', 'apps/paint-lab']] : [])
  ]) {
    const cwd = join(root, directory);
    add(`${name}-typecheck`, 'fast', name, cwd, ['pnpm', 'typecheck']);
    add(`${name}-unit`, 'fast', name, cwd, name === 'paint' ? ['pnpm', 'exec', 'vitest', 'run'] : ['pnpm', 'test']);
  }

  add('devtools-node', 'fast', 'paint', paint, ['node', '--test', '--test-reporter=tap', 'scripts/paint-devtools/*.test.mjs']);
  // Includes the headless introspection CLI contract alongside the other standalone scripts.
  add('scripts-node', 'fast', 'paint', paint, ['node', '--test', '--test-reporter=tap', 'scripts/*.test.mjs']);
  add('gpu', 'gpu', 'paint', paint, ['pnpm', 'test:browser'], { PAINT_BROWSER_CHANNEL: process.env.PAINT_BROWSER_CHANNEL ?? 'chrome' });
  add('session', 'gpu', 'paint', paint, ['node', '--test', '--test-reporter=tap', 'tests/gpu/paint-session.test.mjs']);
  // Playwright empties its --output directory at startup. Keep the runner logs outside it.
  const fullE2e = ['*', 'paint', 'e2e'].some(target => targets.has(target));
  if (e2eSpecs.length && !fullE2e) {
    targets.add('e2e');
  }
  add('e2e', 'e2e', 'paint', paint, ['pnpm', 'test:e2e', '--output=test-results/playwright', ...(fullE2e ? [] : e2eSpecs)]);
  // Lab's own browser step. Its group is not `paint-lab`, so Paint-only and MCP-only plans stay on their narrower runs.
  if (hasLab) {
    add('paint-lab-smoke', 'e2e', 'paint-lab-smoke', paint, ['node', 'scripts/lab-smoke.mjs'], {
      PAINT_BROWSER_CHANNEL: process.env.PAINT_BROWSER_CHANNEL ?? 'chrome'
    });
  }
  add('lego', 'lego', 'paint', paint, ['pnpm', 'test:lego']);
  add('build', 'build', 'paint', paint, ['pnpm', 'run', 'build:smoke'], { NODE_ENV: 'production' });
  return steps;
}

/** Captures a command's log, duration, exit code and any test counts, including diagnostics on failure. */
export async function executeStep(step, { runStep = runCommand, logDir, resultsDir, print, signal }) {
  const started = performance.now();
  const logPath = join(logDir, `${step.id}.log`);
  const command = describe(step);
  print(`RUN  ${step.id}  ${command}`);
  writeFileSync(logPath, '');
  let exitCode = 1;
  let counts;
  let freshReport;
  try {
    const report = join(resultsDir, 'results.json');
    const previous = step.id === 'e2e' && statSync(report, { throwIfNoEntry: false });
    exitCode = await runStep(step, logPath, signal);
    if (step.id === 'e2e') {
      const current = statSync(report, { throwIfNoEntry: false });
      if (current && current.ctimeMs !== previous?.ctimeMs) {
        freshReport = JSON.parse(readFileSync(report));
        const { expected, unexpected, skipped, flaky } = freshReport.stats ?? {};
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
  const result = { id: step.id, command, cwd: step.cwd, ok, exitCode, durationMs, logPath, ...(counts && { counts }) };
  return { ...result, failures: ok ? [] : describeFailures(result, log, resultsDir, freshReport) };
}

/** Formats a command and its environment overrides for the plan, log and summary. */
function describe(step) {
  const env = Object.entries(step.env ?? {}).map(([key, value]) => `${key}=${shellWord(value)}`);
  return [...env, ...step.argv.map(shellWord)].join(' ');
}

/** Quotes one POSIX shell argument, including embedded quotes and command substitutions. */
function shellWord(value) {
  return /^[\w./=:@%-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'";
}

/** Playwright matches test titles and file paths as regular expressions. */
function literalPattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Redirects both streams to the same file. Each command owns a process group for cancellation. */
async function runCommand({ id, argv, cwd, env, distDir = join(paint, 'dist') }, logPath, signal) {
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
      checkBundle(distDir);
      appendFileSync(logPath, `\nBundle passed the check for ${forbiddenMarkers.join(', ')}.\n`);
    }
    return exitCode;
  } finally {
    signal?.removeEventListener('abort', stop);
  }
}

/** Rejects missing JS output and dev-only markers anywhere in the distributed files. */
export function checkBundle(directory) {
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  if (!entries.some(entry => entry.name.endsWith('.js'))) {
    throw new Error(`No built JavaScript found in ${directory}`);
  }
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    const contents = readFileSync(path);
    for (const marker of forbiddenMarkers) {
      if (contents.includes(marker)) {
        throw new Error(`Built bundle contains ${marker} in ${path}`);
      }
    }
  }
}

const forbiddenMarkers = [
  '__paintDebug', 'mockLayers', '__paintLegoDebug', '__paintBreadcrumbSink',
  'while another board gesture is active.', 'The requested semantic node is not mounted.', 'openSpawnMenu',
  'Paint intent recording is already active.', 'Paint replay stroke plan drift', 'Receipt hashing stopped with the runtime.'
];

/** Extracts counts only from complete TAP or Vitest summaries, leaving unknown counts unset. */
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

/**
 * Cases for one failed step: the rerun command, worker or main mode, seed or tape, and artifact paths.
 * `mode`, `seed` and `tape` are null when the log does not name them.
 */
function describeFailures(step, log, resultsDir, freshReport) {
  const artifacts = [step.logPath];
  const found = [];
  if (freshReport) {
    artifacts.push(join(resultsDir, 'results.json'));
    for (const item of playwrightCases(freshReport)) {
      const spec = item.file.split(/[/\\]/).at(-1);
      const command = spec && !step.command.endsWith(' ' + spec)
        ? `${step.command} ${shellWord(literalPattern(item.file))}` : step.command;
      found.push(failureRecord(step, item.title, `${command} -g ${shellWord(literalPattern(item.title))}`, `${item.title}\n${item.error}`, [
        ...item.attachments, ...artifacts
      ]));
    }
  }

  if (step.id === 'gpu') {
    const logsDir = log.match(/(?:^|verifications passed\. )Logs: (.+)$/m)?.[1]?.trim();
    const report = logsDir && join(logsDir, 'report.json');
    let cases = [...log.matchAll(/^FAIL (\S+)([^\n]*(?:\n[ \t]+[^\n]*)*)/gm)]
      .map(([, name, error]) => ({ name, error }));
    if (report && existsSync(report)) {
      artifacts.push(report);
      try {
        const body = JSON.parse(readFileSync(report, 'utf8'));
        if (Array.isArray(body)) {
          cases = body.filter(item => item?.ok === false && typeof item.name === 'string');
        }
      } catch {
        // The runner also prints one FAIL line per case.
      }
    }
    for (const { name, error, pageErrors = [] } of cases) {
      const runnable = /^worker-(?:un)?isolated$/.test(name) ? 'worker' : name;
      found.push(failureRecord(step, name, `${step.command} ${shellWord(runnable)}`, [error, ...pageErrors].join('\n'), artifacts));
    }
  }

  if (!found.length && step.id.endsWith('-unit')) {
    for (const match of log.matchAll(/^ ?FAIL\s+(.+)$/gm)) {
      found.push(failureRecord(step, match[1].trim(), step.command, match[1], artifacts));
    }
  }
  if (!found.length && (step.id.endsWith('-node') || step.id === 'session')) {
    for (const match of log.matchAll(/^not ok \d+ - (.+)$/gm)) {
      found.push(failureRecord(step, match[1].trim(), step.command, match[1], artifacts));
    }
  }
  if (!found.length) {
    const lines = log.split('\n').map(line => line.trim()).filter(line => !/\bwarn(?:ing)?\b/i.test(line));
    const headline = lines.find(line => /\b(?:\w*Error:|error TS\d+|exceeded the .* deadline)/i.test(line))
      ?? lines.find(line => /fail|error|expected/i.test(line));
    found.push(failureRecord(step, headline || step.id, step.command, log, artifacts));
  }
  return found.map(entry => ({ ...entry, artifacts: [...new Set(entry.artifacts)] }));
}

/** Playwright's JSON reporter nests suites. Include projects whose final outcome was unexpected after retries. */
function playwrightCases(report) {
  const cases = [];
  const visit = (suite) => {
    for (const child of suite.suites ?? []) {
      visit(child);
    }
    for (const spec of suite.specs ?? []) {
      const tests = spec.tests ?? [];
      const failed = tests.filter(test => test.status === 'unexpected');
      if (!failed.length) {
        continue;
      }
      const result = failed.flatMap(test => test.results ?? []).find(item => item.status === 'failed' || item.status === 'timedOut');
      cases.push({
        title: spec.title || 'e2e',
        file: typeof spec.file === 'string' ? spec.file : '',
        error: result?.error?.message ?? '',
        attachments: (result?.attachments ?? []).map(item => item.path).filter(path => typeof path === 'string')
      });
    }
  };
  for (const suite of report.suites ?? []) {
    visit(suite);
  }
  return cases;
}

/** Pulls worker/main, a numeric seed and a known tape name out of a title or error. */
function failureRecord(step, title, rerun, text, artifacts) {
  return {
    step: step.id,
    case: title,
    rerun: `cd ${shellWord(relative(root, step.cwd) || '.')} && ${rerun}`,
    mode: text.match(/\b(?:in\s+|(?:mode|paintThread)=\s*)(worker|main)\b/)?.[1] ?? null,
    seed: text.match(/\bseed[=: ]+(\d+)\b/i)?.[1] ?? null,
    tape: text.match(/\b(pixelIntentTape|maskUndoIntentTape|pen-mask)\b/)?.[1] ?? null,
    artifacts
  };
}

/** Prints one copy-paste block per failed case after the summary path. */
function printRepro(failures, print) {
  print('Repro:');
  for (const failure of failures) {
    print(`  ${failure.step}  ${failure.case}`);
    print(`    ${failure.rerun}`);
    const detail = [
      failure.mode ? `mode=${failure.mode}` : '',
      failure.seed ? `seed=${failure.seed}` : '',
      failure.tape ? `tape=${failure.tape}` : ''
    ].filter(Boolean);
    if (detail.length) {
      print(`    ${detail.join(' ')}`);
    }
    print(`    artifacts: ${failure.artifacts.join(' ')}`);
  }
}

/** First match wins. Unknown paths select the whole tier. A full e2e target overrides individual specs. */
const affectedPaths = [
  { pattern: /^(?!(?:.*\/)?src\/).*\.(?:md|rst)$/i, targets: [] },
  { pattern: /^(?!(?:.*\/)?src\/)(?:.*\/)?docs\/.*\.(?:avif|bmp|gif|ico|jpe?g|png|svg|tiff?|webp)$/i, targets: [] },
  { pattern: /^apps\/paint\/scripts\/verify-paint\.mjs$/, targets: ['*'] },
  { pattern: /^apps\/paint\/scripts\/verify-paint\.test\.mjs$/, targets: ['scripts-node'] },
  { pattern: /^apps\/paint\/scripts\/lab-smoke\.mjs$/, targets: ['paint-lab-smoke'] },
  { pattern: /^apps\/paint\/scripts\/paint-introspect(?:\.test)?\.mjs$/, targets: ['scripts-node'] },
  { pattern: /^apps\/paint\/(?:tests\/e2e\/|playwright\.config\.ts$)/, targets: ['paint-typecheck', 'e2e'] },
  { pattern: /^apps\/paint\/scripts\/browser\//, targets: ['paint', 'paint-lab', 'paint-lab-smoke'] },
  { pattern: /^apps\/paint\/scripts\/paint-devtools\/(?:limits|credential)\.(?:mjs|d\.mts)$/, targets: ['paint', 'paint-lab', 'paint-lab-smoke'] },
  { pattern: /^apps\/paint\/scripts\/paint-devtools\/bridgeClient\.mjs$/, targets: ['devtools-node', 'paint-unit'], e2eSpec: 'devtools-mcp.spec.ts' },
  { pattern: /^apps\/paint\/scripts\/paint-devtools(?:\/|-mcp\.mjs$)/, targets: ['devtools-node'], e2eSpec: 'devtools-mcp.spec.ts' },
  { pattern: /^apps\/paint\/scripts\/compare-brush-performance/, targets: ['scripts-node'] },
  { pattern: /^apps\/paint-lab\//, targets: ['paint-lab', 'paint-lab-smoke'] },
  { pattern: /^apps\/paint\//, targets: ['paint', 'paint-lab'] },
  { pattern: /^packages\/brush-preview\//, targets: ['brush-preview', 'paint', 'paint-lab'] },
  { pattern: /^packages\/paint-core\//, targets: ['paint-core', 'brush-preview', 'paint', 'paint-lab'] },
  { pattern: /^packages\/paint-gpu\//, targets: ['paint-gpu', 'paint-core', 'brush-preview', 'paint', 'paint-lab'] },
  { pattern: /^packages\/solid-gpu\//, targets: ['solid-gpu', 'paint-core', 'brush-preview', 'paint', 'paint-lab'] }
];

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url))) {
  const controller = new AbortController();
  const shutdown = () => controller.abort();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, shutdown);
  }
  try {
    process.exitCode = await verify(process.argv.slice(2), { signal: controller.signal });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
