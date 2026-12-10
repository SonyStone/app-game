import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { killTree } from './processTree.mjs';

if (process.send && process.argv[2] === '--runner') {
  // Install this before Playwright loads any config, including a custom reporter.
  process.once('disconnect', stopOrphanedRunner);
  process.channel?.unref();
  if (!process.connected) {
    stopOrphanedRunner();
  }

  process.argv.splice(1, 2, fileURLToPath(import.meta.resolve('@playwright/test/cli')));
  await import('@playwright/test/cli');
} else {
  await runSuite();
}

/** Run Playwright in its own group so a stalled test or worker shutdown cannot hold the suite open. */
async function runSuite() {
  const args = process.argv.slice(2);
  const cacheParent = await mkdtemp(join(tmpdir(), 'paint-playwright-'));
  const runner = fork(new URL(import.meta.url), ['--runner', 'test', ...args], {
    env: { ...process.env, PAINT_BROWSER_CACHE_PARENT: cacheParent },
    detached: true, stdio: ['inherit', 'inherit', 'inherit', 'ipc']
  });
  const stop = () => killTree(runner.pid);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, stop);
  }

  let deadline;
  const interactive = process.env.PWDEBUG || args.some(arg => ['--ui', '--debug'].includes(arg));
  function arm(ms, phase) {
    clearTimeout(deadline);
    if (!interactive && ms > 0) {
      deadline = setTimeout(() => {
        console.error(`Playwright exceeded the ${phase} deadline (${ms} ms). Stopping PID ${runner.pid} and its children.`);
        stop();
      }, ms);
    }
  }

  // A custom --reporter can replace the lifecycle reporter. Keep a whole-run bound in that case.
  arm(30 * 60_000, 'suite');
  runner.on('message', ({ deadlineMs, phase }) => {
    if (Number.isFinite(deadlineMs)) {
      arm(deadlineMs, phase);
    }
  });
  try {
    const [code] = await once(runner, 'exit');
    process.exitCode = code ?? 1;
  } finally {
    clearTimeout(deadline);
    await rm(cacheParent, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Stop detached browser and Vite descendants before signalling the runner's own group kills this process. */
function stopOrphanedRunner() {
  if (process.platform !== 'win32') {
    const children = spawnSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' });
    for (const child of children.stdout?.match(/\d+/g) ?? []) {
      killTree(Number(child));
    }
  }
  killTree(process.pid);
}
