import { z } from 'zod';

/** Fields shared by live layer addresses and unbound layer templates. */
export const layerPropertyFieldSchema = z.enum(['name', 'visible', 'opacity', 'fill', 'blend', 'alphaLock', 'clipping']);
const id = z.string().min(1);

/** The concrete addresses accepted by the editor and the MCP server. Descriptors also allow a null layer ID. */
export const concretePropertyAddressSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('scalar'), key: id }),
  z.strictObject({ kind: z.literal('layer'), layerId: id, field: layerPropertyFieldSchema }),
  z.strictObject({ kind: z.literal('brush-setting'), settingId: id })
]);
