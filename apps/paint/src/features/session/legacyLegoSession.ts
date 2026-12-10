import { createPaintSession, type PaintSessionOptions } from './createPaintSession';

/** LEGO's flat session projection. Temporary, removed by Phase 3 lane 2. */
export function createLegacyLegoSession(options?: PaintSessionOptions) {
  const session = createPaintSession(options);
  const { current: brush, loaded: brushesLoaded, settings: brushSettings, brushTools: tools, ...toolControls } = session.tools;
  const { input: canvasInput, ...canvasTools } = session.canvas;
  return {
    session, ...session.host, ...session.document, ...toolControls, ...canvasTools, ...session.commands,
    tools, brush, brushesLoaded, brushSettings, canvasInput
  };
}

/** Session shape consumed by LEGO until its parts migrate to the subsystems. */
export type LegacyLegoSession = ReturnType<typeof createLegacyLegoSession>;
