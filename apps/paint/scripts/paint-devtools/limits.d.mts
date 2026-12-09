export const maxBridgeTimeoutMs: number;
export const bridgeClientGraceMs: number;
export const toolGraceMs: number;
export const maxTimerDelayMs: number;
export const maxEditorTimeoutMs: number;
export const maxPayloadBytes: number;
export const pixelFrameOverheadBytes: number;
export const maxArtifactBytes: number;
export const breadcrumbCapacity: number;
export const devtoolsClientProtocolPrefix: string;
export const devtoolsInstanceProtocolPrefix: string;

export function encodedPixelBytes(width: number, height: number, channels?: number): number;
export function pixelRectFits(width: number, height: number, channels?: number): boolean;
export function clientTimerDelay(timeoutMs: number): number;
