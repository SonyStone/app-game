import type { z } from 'zod';

export type LayerPropertyField = 'name' | 'visible' | 'opacity' | 'blend' | 'alphaLock' | 'clipping';

/** Address of an actual value. A layer ID is captured and stays fixed throughout an interaction. */
export type ConcretePropertyAddress =
  | { readonly kind: 'scalar'; readonly key: string }
  | { readonly kind: 'layer'; readonly layerId: string; readonly field: LayerPropertyField }
  | { readonly kind: 'brush-setting'; readonly settingId: string };

/** Structured address on the wire. A null layer ID describes the family before it is bound. */
export type PropertyAddress = ConcretePropertyAddress |
  { readonly kind: 'layer'; readonly layerId: null; readonly field: LayerPropertyField };

export const layerPropertyFieldSchema: z.ZodType<LayerPropertyField>;
export const concretePropertyAddressSchema: z.ZodType<ConcretePropertyAddress>;
