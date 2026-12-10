import { execFileSync } from 'node:child_process';

/** Playwright starts detached browser and server groups. Snapshot descendants before killing their parents. */
export function killTree(pid) {
  if (!pid) {
    return;
  }
  if (process.platform === 'win32') {
    execFileSync('taskkill', ['/pid', String(pid), '/t', '/f']);
    return;
  }
  const children = new Map();
  let processes = '';
  try {
    processes = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  } catch {
    // The command's process group can still be killed when ps is unavailable.
  }
  for (const row of processes.trim().split('\n').filter(Boolean)) {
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
