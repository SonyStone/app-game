import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Credential file for one dev-server port. It lives under the OS temp directory,
 * outside Vite's served tree, so a page cannot fetch the token.
 *
 * @param {number} port
 */
export function devtoolsCredentialPath(port) {
  return join(tmpdir(), 'paint-devtools', `${port}.json`);
}

/**
 * Writes `{ url, token, pid }` with mode 0600. Replaces a file left by a previous
 * server on the same port.
 *
 * @param {number} port
 * @param {{ url: string, token: string, pid: number }} credential
 */
export function writeDevtoolsCredential(port, credential) {
  const path = devtoolsCredentialPath(port);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ url: credential.url, token: credential.token, pid: credential.pid })}\n`, {
    mode: 0o600
  });
  chmodSync(path, 0o600);
  return path;
}

/** Removes the credential file. Missing files are ignored. @param {number} port */
export function removeDevtoolsCredential(port) {
  try {
    unlinkSync(devtoolsCredentialPath(port));
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw error;
    }
  }
}

/**
 * Token for the dev server at `pageUrl`. `PAINT_DEVTOOLS_TOKEN` wins. Otherwise
 * the file written for that URL's port is read.
 *
 * @param {string} pageUrl
 * @param {Record<string, string | undefined>} [env]
 */
export function readDevtoolsToken(pageUrl, env = {}) {
  const override = env.PAINT_DEVTOOLS_TOKEN;

  if (typeof override === 'string' && override.length > 0) {
    return override;
  }

  const parsed = new URL(pageUrl);
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const path = devtoolsCredentialPath(Number(port));
  /** @type {string} */
  let text;

  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      throw new Error(
        `Paint DevTools token file not found at ${path}. Start the Paint dev server on port ${port}, or set PAINT_DEVTOOLS_TOKEN.`
      );
    }

    throw error;
  }

  /** @type {unknown} */
  let credential;

  try {
    credential = JSON.parse(text);
  } catch {
    throw new Error(`Paint DevTools token file at ${path} is not valid JSON.`);
  }

  if (!credential || typeof credential !== 'object' || !('token' in credential) || typeof credential.token !== 'string' || !credential.token) {
    throw new Error(`Paint DevTools token file at ${path} has no token.`);
  }

  return credential.token;
}
