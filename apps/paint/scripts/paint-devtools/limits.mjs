/**
 * Shared DevTools limits. The Vite bridge, the stdio MCP server, and the router
 * all use these numbers. `devtoolsRouter.ts` imports `maxBridgeTimeoutMs`.
 */

/** Longest call the bridge will wait for a tab. Keep the router on this value. */
export const maxBridgeTimeoutMs = 10 * 60 * 1000;

/** Extra wait in the MCP process after the timeout it sent the bridge. */
export const bridgeClientGraceMs = 2_000;

/** Extra wait the tool adds so the bridge outlives the editor's own timeout. */
export const toolGraceMs = 5_000;

/**
 * Node clamps `setTimeout` to a signed 32-bit delay. Anything larger overflows
 * and the timer fires immediately.
 */
export const maxTimerDelayMs = 2_147_483_647;

/**
 * Largest editor timeout a tool accepts. Both grace periods still fit under the
 * bridge cap, and the client timer stays inside {@link maxTimerDelayMs}.
 */
export const maxEditorTimeoutMs = maxBridgeTimeoutMs - toolGraceMs - bridgeClientGraceMs;

/** Explicit `ws` maxPayload on the bridge and on the MCP client. */
export const maxPayloadBytes = 100 * 1024 * 1024;

/** Room for the JSON envelope around a base64 pixel payload. */
export const pixelFrameOverheadBytes = 64 * 1024;

/** Maximum raw bytes for a base64 artifact carried on the local bridge. */
export const maxArtifactBytes = Math.floor((maxPayloadBytes - pixelFrameOverheadBytes) / 4) * 3;

/** Number of breadcrumb events retained for each Paint tab. */
export const breadcrumbCapacity = 128;

/** Subprotocol prefix. The rest of the value is the per-server token. */
export const devtoolsClientProtocolPrefix = 'paint-devtools.';

/**
 * Subprotocol prefix for the server instance id. It does not start with
 * {@link devtoolsClientProtocolPrefix}, so the token parser does not treat it as a token.
 */
export const devtoolsInstanceProtocolPrefix = 'paint-devtools-instance.';

/**
 * Base64 length of a pixel rect. Non-finite or negative dimensions do not fit.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} [channels] RGBA is 4. A mask readout is 1.
 */
export function encodedPixelBytes(width, height, channels = 4) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    return Number.POSITIVE_INFINITY;
  }

  if (!Number.isFinite(channels) || channels <= 0) {
    return Number.POSITIVE_INFINITY;
  }

  const raw = width * height * channels;

  if (!Number.isFinite(raw)) {
    return Number.POSITIVE_INFINITY;
  }

  return Math.ceil(raw / 3) * 4;
}

/**
 * Whether a rect's base64 form stays under the socket budget.
 *
 * @param {number} width
 * @param {number} height
 * @param {number} [channels]
 */
export function pixelRectFits(width, height, channels = 4) {
  return encodedPixelBytes(width, height, channels) <= maxPayloadBytes - pixelFrameOverheadBytes;
}

/**
 * Delay passed to `setTimeout` for a bridge call. Adds the client grace, then
 * clamps so the timer cannot overflow.
 *
 * @param {number} timeoutMs
 */
export function clientTimerDelay(timeoutMs) {
  const delay = timeoutMs + bridgeClientGraceMs;

  if (!Number.isFinite(delay)) {
    return maxTimerDelayMs;
  }

  return Math.min(Math.max(1, delay), maxTimerDelayMs);
}

/** Marks an authenticated connection that keeps a launched Vite server alive. */
export const launchLeaseProtocol = 'paint-launch-lease';

/** Total startup budget for Vite, Chrome, navigation, and editor readiness. */
export const sessionStartupMs = 180_000;
