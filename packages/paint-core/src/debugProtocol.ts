/** Integer, half-open pixel rectangle. Each probe specifies its coordinate space. */
export type PixelRect = { x: number; y: number; width: number; height: number };

/** Base64 row-major bytes with no row padding. `nonZero` counts nonzero RGBA alpha or mask coverage pixels. */
export type PixelReadout = PixelRect & { channels: 4 | 1; data: string; nonZero: number };

/** The failure to trigger on the editor's actual renderer or storage. */
export type PaintDebugFault = 'device-lost' | 'renderer-error' | 'storage-error';

/** Per raster layer ID and mask ID, a map from tile key to canonical content hash. */
export type LayerTileHashes = Record<string, Record<string, string>>;

/** The runtime stage a settlement probe is waiting for. */
export type DebugProbePhase = 'draw' | 'overview' | 'observers' | 'gpu' | 'checkpoint';

/** Operations serialized with ordinary drawing commands. */
export type DebugProbe =
  | { kind: 'settle'; persisted: boolean }
  | { kind: 'document-hash' }
  | { kind: 'layer-tile-hashes' }
  | { kind: 'presented-pixels'; rect?: PixelRect }
  | { kind: 'layer-pixels'; layerId: string; rect?: PixelRect; target: 'pixels' | 'mask' }
  | { kind: 'inject-fault'; fault: PaintDebugFault };

/** Successful probe results, discriminated by the operation that produced them. */
export type DebugProbeReply =
  | { kind: 'settle'; drawing: boolean; pendingSaves: number }
  | { kind: 'document-hash'; hash: string }
  | { kind: 'layer-tile-hashes'; hashes: LayerTileHashes }
  | { kind: 'presented-pixels'; pixels: PixelReadout }
  | { kind: 'layer-pixels'; pixels: PixelReadout }
  | { kind: 'inject-fault' };
