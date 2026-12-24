import type { z } from 'zod';

/** The fields accepted by a layer property address. */
export type LayerPropertyField = z.infer<typeof layerPropertyFieldSchema>;

/** Address of an actual value. A layer ID is captured and stays fixed throughout an interaction. */
export type ConcretePropertyAddress = Readonly<z.infer<typeof concretePropertyAddressSchema>>;

/** Structured address on the wire. A null layer ID describes the family before it is bound. */
export type PropertyAddress = ConcretePropertyAddress |
  (Omit<Extract<ConcretePropertyAddress, { kind: 'layer' }>, 'layerId'> & { readonly layerId: null });

/** Fields shared by live layer addresses and unbound layer templates. */
export const layerPropertyFieldSchema: z.ZodEnum<{
  name: 'name'; visible: 'visible'; opacity: 'opacity'; fill: 'fill'; blend: 'blend'; alphaLock: 'alphaLock'; clipping: 'clipping';
}>;
/** The concrete addresses accepted by the editor and the MCP server. */
export const concretePropertyAddressSchema: z.ZodDiscriminatedUnion<[
  z.ZodObject<{ kind: z.ZodLiteral<'scalar'>; key: z.ZodString }>,
  z.ZodObject<{ kind: z.ZodLiteral<'layer'>; layerId: z.ZodString; field: typeof layerPropertyFieldSchema }>,
  z.ZodObject<{ kind: z.ZodLiteral<'brush-setting'>; settingId: z.ZodString }>
]>;
