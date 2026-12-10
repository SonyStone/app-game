import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const protocolToken = /^[!#$%&'*+\-.0-9A-Z^_`|a-z~]+$/;

/**
 * Per-user credential directory, `os.tmpdir()/paint-devtools-<uid>`. It lives
 * outside Vite's served tree, so a page cannot fetch the token.
 */
export function devtoolsCredentialDirectory() {
  return join(tmpdir(), `paint-devtools-${currentUid()}`);
}

/**
 * Credential file for one dev-server port.
 *
 * @param {number} port
 * @param {string} [directory]
 */
export function devtoolsCredentialPath(port, directory = devtoolsCredentialDirectory()) {
  return join(directory, `${port}.json`);
}

/**
 * Writes `{ url, token, pid, instance, worktreeRoot }` as mode 0600. The directory is created
 * as 0700 and must be a real directory owned by this user with no group or other
 * permissions. `lstat` checks the directory itself: a symlink is not followed.
 * The file is exclusive-created under a temp name, then renamed into place.
 * An existing symlink is replaced, not followed.
 *
 * `instance` is a random id for this server process. A later server on the same
 * port writes its own id. Cleanup removes the file only when that id is still
 * the one stored there.
 *
 * @param {number} port
 * @param {{ url: string, token: string, pid: number, instance: string, worktreeRoot?: string }} credential
 * @param {string} [directory]
 */
export function writeDevtoolsCredential(port, credential, directory = devtoolsCredentialDirectory()) {
  assertInstance(credential.instance);
  const dir = ensureCredentialDirectory(directory);
  const path = devtoolsCredentialPath(port, dir);
  const temp = join(dir, `.${port}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  const payload = `${JSON.stringify({
    url: credential.url,
    token: credential.token,
    pid: credential.pid,
    instance: credential.instance,
    worktreeRoot: credential.worktreeRoot
  })}\n`;
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);

  try {
    fchmodSync(fd, 0o600);
    writeSync(fd, payload);
  } catch (error) {
    closeSync(fd);
    removeQuiet(temp);
    throw error;
  }

  closeSync(fd);

  try {
    renameSync(temp, path);
  } catch (error) {
    removeQuiet(temp);
    throw error;
  }

  return path;
}

/** Resolves symlinks and finds the nearest Git checkout, including a linked worktree's .git file. */
export function canonicalWorktreeRoot(directory = process.cwd()) {
  const start = realpathSync.native(directory);
  let current = start;
  while (!existsSync(join(current, '.git'))) {
    const parent = dirname(current);
    if (parent === current) {
      return start;
    }

    current = parent;
  }

  return current;
}

/** Returns this checkout's private credentials with matching loopback ports and live PIDs. */
export function worktreeCredentials(worktreeRoot, directory = devtoolsCredentialDirectory(), warn = console.warn) {
  try {
    assertCredentialDirectory(directory);
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      return [];
    }

    throw error;
  }

  const credentials = [];
  for (const file of readdirSync(directory)) {
    if (!/^[1-9]\d{0,4}\.json$/.test(file)) {
      continue;
    }

    try {
      const path = join(directory, file);
      const credential = parseCredential(readPrivateFile(path), path);
      const url = new URL(credential.url);
      if (credential.worktreeRoot === worktreeRoot && ['http:', 'https:'].includes(url.protocol)
        && explicitLoopback(url) && file === `${urlPort(url)}.json` && pidAlive(credential.pid)) {
        credentials.push(credential);
      }
    } catch (error) {
      if (!isCode(error, 'ENOENT')) {
        warn(`Skipping Paint DevTools credential ${join(directory, file)}: ${error.message}`);
      }
    }
  }

  return credentials;
}

/**
 * Removes the credential file when it still holds `instance`. A symlink
 * directory is refused before anything is unlinked, so cleanup cannot follow
 * it onto another server's file. A missing file is ignored. A different
 * instance is left in place.
 *
 * The open uses `O_NOFOLLOW | O_NONBLOCK`, then `fstat`. A FIFO is rejected
 * instead of blocking, and is not removed.
 *
 * @param {number} port
 * @param {string} instance
 * @param {string} [directory]
 */
export function removeDevtoolsCredential(port, instance, directory = devtoolsCredentialDirectory()) {
  assertInstance(instance);
  assertCredentialDirectory(directory);
  const path = devtoolsCredentialPath(port, directory);

  /** @type {string} */
  let text;

  try {
    text = readPrivateFile(path);
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      return;
    }

    throw error;
  }

  const credential = parseCredential(text, path);

  if (credential.instance !== instance) {
    return;
  }

  try {
    unlinkSync(path);
  } catch (error) {
    if (!isCode(error, 'ENOENT')) {
      throw error;
    }
  }
}

/**
 * Token and instance for the dev server at `pageUrl`. `PAINT_DEVTOOLS_TOKEN`
 * replaces the file's token, but the instance still comes from the file: the
 * bridge confirms it. The file is read only for a loopback URL, and only when
 * `lstat` shows the directory is a real directory owned by this user with mode
 * 0700. `localhost`, `127.0.0.1`, and `[::1]` with the same scheme and port are
 * the same server. Call this on every connection: a token cached at process
 * start goes stale when Vite restarts.
 *
 * @param {string} pageUrl
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [directory]
 * @returns {{ token: string, instance: string, url: string }} `url` is the address the server published, which the
 *   client dials: a `localhost` or `[::1]` alias may not reach an IPv4-only listener.
 */
export function readDevtoolsCredential(pageUrl, env = {}, directory = devtoolsCredentialDirectory()) {
  const override = env.PAINT_DEVTOOLS_TOKEN;
  const tokenOverride = typeof override === 'string' && override.length > 0 ? override : undefined;
  const credential = readLoopbackCredential(pageUrl, directory);

  return { token: tokenOverride ?? credential.token, instance: credential.instance, url: credential.url };
}

/**
 * Token for the dev server at `pageUrl`. `PAINT_DEVTOOLS_TOKEN` wins and does
 * not read the file. Otherwise this is {@link readDevtoolsCredential}'s token.
 *
 * @param {string} pageUrl
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [directory]
 */
export function readDevtoolsToken(pageUrl, env = {}, directory = devtoolsCredentialDirectory()) {
  const override = env.PAINT_DEVTOOLS_TOKEN;

  if (typeof override === 'string' && override.length > 0) {
    return override;
  }

  return readDevtoolsCredential(pageUrl, env, directory).token;
}

/**
 * @param {string} pageUrl
 * @param {string} directory
 */
function readLoopbackCredential(pageUrl, directory) {
  const parsed = new URL(pageUrl);

  if (!isLoopbackUrl(parsed)) {
    throw new Error(
      `Paint DevTools will not read a credential file for ${parsed.origin}. Set PAINT_DEVTOOLS_TOKEN, or use a loopback dev server.`
    );
  }

  assertCredentialDirectory(directory);
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const path = devtoolsCredentialPath(Number(port), directory);
  const text = readPrivateFile(path);
  const credential = parseCredential(text, path);
  const recorded = new URL(credential.url);

  if (!sameDevtoolsOrigin(recorded, parsed)) {
    throw new Error(`Paint DevTools credential at ${path} is for ${credential.url}, not ${parsed.origin}.`);
  }

  if (!pidAlive(credential.pid)) {
    throw new Error(`Paint DevTools credential at ${path} belongs to a dev server that is not running.`);
  }

  return credential;
}

/**
 * Creates `directory` as 0700 when it is missing, then refuses unless `lstat`
 * shows a real directory owned by this user with no group or other bits.
 * An existing directory is not chmodded: a swapped directory must fail closed.
 *
 * @param {string} directory
 */
function ensureCredentialDirectory(directory) {
  let created = false;

  try {
    mkdirSync(directory, { mode: 0o700 });
    created = true;
  } catch (error) {
    if (!isCode(error, 'EEXIST')) {
      throw error;
    }
  }

  if (created) {
    /** @type {number} */
    let fd;

    try {
      fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (error) {
      if (isCode(error, 'ELOOP') || isCode(error, 'ENOTDIR')) {
        throw new Error(`Paint DevTools credential directory ${directory} is not a real directory. Refusing to use it.`);
      }

      throw error;
    }

    try {
      fchmodSync(fd, 0o700);
    } finally {
      closeSync(fd);
    }
  }

  assertCredentialDirectory(directory);
  return directory;
}

/**
 * `lstat` of `directory` itself. A symlink, even one whose target is a private
 * directory, is refused. `O_NOFOLLOW` on the file inside would not see this.
 *
 * @param {string} directory
 */
function assertCredentialDirectory(directory) {
  /** @type {import('node:fs').Stats} */
  let stat;

  try {
    stat = lstatSync(directory);
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      throw Object.assign(new Error(`Paint DevTools credential directory ${directory} is missing. Refusing to use it.`), { code: 'ENOENT' });
    }

    throw error;
  }

  const uid = currentUid();

  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`Paint DevTools credential directory ${directory} is not a real directory. Refusing to use it.`);
  }

  if (stat.uid !== uid) {
    throw new Error(`Paint DevTools credential directory ${directory} is not owned by uid ${uid}. Refusing to use it.`);
  }

  if ((stat.mode & 0o077) !== 0) {
    throw new Error(`Paint DevTools credential directory ${directory} is readable by the group or others. Refusing to use it.`);
  }
}

/**
 * Opens `path` without following a symlink and without blocking on a FIFO.
 * `fstat` must show a regular file owned by this user with mode 0600.
 *
 * @param {string} path
 */
function readPrivateFile(path) {
  /** @type {number | undefined} */
  let fd;

  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      const missing = new Error(
        `Paint DevTools token file not found at ${path}. Start the Paint dev server; PAINT_DEVTOOLS_TOKEN replaces only the token, the file is still required.`
      );
      Object.assign(missing, { code: 'ENOENT' });
      throw missing;
    }

    if (isCode(error, 'ELOOP')) {
      throw new Error(`Paint DevTools credential at ${path} is a symlink. Refusing to read it.`);
    }

    if (isCode(error, 'ENXIO')) {
      throw new Error(`Paint DevTools credential at ${path} is not a regular file. Refusing to read it.`);
    }

    throw error;
  }

  try {
    const stat = fstatSync(fd);
    const uid = currentUid();

    if (!stat.isFile()) {
      throw new Error(`Paint DevTools credential at ${path} is not a regular file. Refusing to read it.`);
    }

    if (stat.uid !== uid) {
      throw new Error(`Paint DevTools credential at ${path} is not owned by uid ${uid}. Refusing to read it.`);
    }

    if ((stat.mode & 0o777) !== 0o600) {
      throw new Error(`Paint DevTools credential at ${path} must be mode 0600. Refusing to read it.`);
    }

    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/**
 * @param {string} text
 * @param {string} path
 */
function parseCredential(text, path) {
  /** @type {unknown} */
  let credential;

  try {
    credential = JSON.parse(text);
  } catch {
    throw new Error(`Paint DevTools token file at ${path} is not valid JSON.`);
  }

  if (!credential || typeof credential !== 'object') {
    throw new Error(`Paint DevTools token file at ${path} has no token.`);
  }

  const token = 'token' in credential ? credential.token : undefined;
  const url = 'url' in credential ? credential.url : undefined;
  const pid = 'pid' in credential ? credential.pid : undefined;
  const instance = 'instance' in credential ? credential.instance : undefined;

  if (typeof token !== 'string' || !token) {
    throw new Error(`Paint DevTools token file at ${path} has no token.`);
  }

  if (typeof url !== 'string' || !url) {
    throw new Error(`Paint DevTools credential at ${path} has no url.`);
  }

  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    throw new Error(`Paint DevTools credential at ${path} has no pid.`);
  }

  if (typeof instance !== 'string' || !protocolToken.test(instance)) {
    throw new Error(`Paint DevTools credential at ${path} has no instance.`);
  }

  const worktreeRoot = 'worktreeRoot' in credential ? credential.worktreeRoot : undefined;
  return { token, url, pid, instance, worktreeRoot };
}

/**
 * `localhost`, `127.0.0.1`, and `[::1]` name this machine. Node reports the
 * IPv6 hostname as `[::1]`; some URL parsers report `::1`.
 *
 * @param {URL} value
 */
function isLoopbackUrl(value) {
  const host = loopbackHostname(value);
  return host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.');
}

/**
 * The published credential is `http://127.0.0.1:<port>`. `--url http://localhost:<port>`
 * and `http://[::1]:<port>` are that same server when the scheme and port match.
 *
 * @param {URL} recorded
 * @param {URL} requested
 */
export function sameDevtoolsOrigin(recorded, requested) {
  if (recorded.origin === requested.origin) {
    return true;
  }

  if (recorded.protocol !== requested.protocol) {
    return false;
  }

  return explicitLoopback(recorded) && explicitLoopback(requested) && urlPort(recorded) === urlPort(requested);
}

/** @param {URL} value */
function explicitLoopback(value) {
  const host = loopbackHostname(value);
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** @param {URL} value */
function loopbackHostname(value) {
  const host = value.hostname.toLowerCase();

  if (host.startsWith('[') && host.endsWith(']')) {
    return host.slice(1, -1);
  }

  return host;
}

/** @param {URL} value */
function urlPort(value) {
  if (value.port) {
    return Number(value.port);
  }

  return value.protocol === 'https:' ? 443 : 80;
}

/** @param {string} instance */
function assertInstance(instance) {
  if (typeof instance !== 'string' || !protocolToken.test(instance)) {
    throw new Error('Paint DevTools credential instance must be a WebSocket protocol token.');
  }
}

/** @param {number} pid */
function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isCode(error, 'EPERM');
  }
}

function currentUid() {
  if (typeof process.getuid !== 'function') {
    throw new Error('Paint DevTools credentials require a POSIX user id.');
  }

  return process.getuid();
}

/** @param {string} path */
function removeQuiet(path) {
  try {
    unlinkSync(path);
  } catch {
    // The temp file is already gone.
  }
}

/**
 * @param {unknown} error
 * @param {string} code
 */
function isCode(error, code) {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}
