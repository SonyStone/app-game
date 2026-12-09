/**
 * Loads the dev-server devtools connector (`connectPaintDevtools`). Call it only behind `import.meta.env.DEV`, so a
 * production build drops the call and the connector module with it.
 */
export function loadDevtoolsConnector() {
  return import('./devtoolsConnector');
}
