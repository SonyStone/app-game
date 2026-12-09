import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
 * Writes `{ url, token, pid }` as mode 0600. The directory is created as 0700
 * and must be a real directory owned by this user with no group or other
 * permissions. The file is exclusive-created under a temp name, then renamed
 * into place. An existing symlink is replaced, not followed.
 *
 * @param {number} port
 * @param {{ url: string, token: string, pid: number }} credential
 * @param {string} [directory]
 */
export function writeDevtoolsCredential(port, credential, directory = devtoolsCredentialDirectory()) {
  const dir = ensureCredentialDirectory(directory);
  const path = devtoolsCredentialPath(port, dir);
  const temp = join(dir, `.${port}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`);
  const payload = `${JSON.stringify({ url: credential.url, token: credential.token, pid: credential.pid })}\n`;
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);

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

/**
 * Removes the credential file. A symlink is unlinked itself and its target is
 * left alone. Missing files are ignored.
 *
 * @param {number} port
 * @param {string} [directory]
 */
export function removeDevtoolsCredential(port, directory = devtoolsCredentialDirectory()) {
  const path = devtoolsCredentialPath(port, directory);

  try {
    unlinkSync(path);
  } catch (error) {
    if (!isCode(error, 'ENOENT')) {
      throw error;
    }
  }
}

/**
 * Token for the dev server at `pageUrl`. `PAINT_DEVTOOLS_TOKEN` wins.
 * Otherwise the file for that URL's port is read, and only when the URL is
 * loopback, the recorded `url` is this origin, and the recorded `pid` is alive.
 * Call this on every connection: a token cached at process start goes stale
 * when Vite restarts.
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

  const parsed = new URL(pageUrl);

  if (!isLoopbackUrl(parsed)) {
    throw new Error(
      `Paint DevTools will not read a credential file for ${parsed.origin}. Set PAINT_DEVTOOLS_TOKEN, or use a loopback dev server.`
    );
  }

  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const path = devtoolsCredentialPath(Number(port), directory);
  const text = readPrivateFile(path);
  const credential = parseCredential(text, path);

  if (new URL(credential.url).origin !== parsed.origin) {
    throw new Error(`Paint DevTools credential at ${path} is for ${credential.url}, not ${parsed.origin}.`);
  }

  if (!pidAlive(credential.pid)) {
    throw new Error(`Paint DevTools credential at ${path} belongs to a dev server that is not running.`);
  }

  return credential.token;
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
    if (created) {
      fchmodSync(fd, 0o700);
    }

    assertPrivateDirectory(fstatSync(fd), directory);
  } finally {
    closeSync(fd);
  }

  return directory;
}

/**
 * @param {import('node:fs').Stats} stat
 * @param {string} directory
 */
function assertPrivateDirectory(stat, directory) {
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
 * Opens `path` without following a symlink and requires a regular file owned
 * by this user with mode 0600.
 *
 * @param {string} path
 */
function readPrivateFile(path) {
  /** @type {number | undefined} */
  let fd;

  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (isCode(error, 'ENOENT')) {
      throw new Error(
        `Paint DevTools token file not found at ${path}. Start the Paint dev server, or set PAINT_DEVTOOLS_TOKEN.`
      );
    }

    if (isCode(error, 'ELOOP')) {
      throw new Error(`Paint DevTools credential at ${path} is a symlink. Refusing to read it.`);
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

  if (typeof token !== 'string' || !token) {
    throw new Error(`Paint DevTools token file at ${path} has no token.`);
  }

  if (typeof url !== 'string' || !url) {
    throw new Error(`Paint DevTools credential at ${path} has no url.`);
  }

  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    throw new Error(`Paint DevTools credential at ${path} has no pid.`);
  }

  return { token, url, pid };
}

/** @param {URL} value */
function isLoopbackUrl(value) {
  const host = value.hostname;
  return host === 'localhost' || host === '::1' || host === '127.0.0.1' || host.startsWith('127.');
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
