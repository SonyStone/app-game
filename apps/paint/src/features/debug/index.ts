// Paint diagnostics: the debug API and its host flag, the trace of editor traffic, captured page errors, frame
// breadcrumbs and the dev-server devtools connection.
export { capturePaintErrors } from './capturePaintErrors';
export { loadDevtoolsConnector } from './loadDevtoolsConnector';
export { paintFrameBreadcrumbsEnabled } from './paintBreadcrumbs';
export { installPaintDebug, PaintDebugHost } from './paintDebug';
export { createPaintTrace } from './paintTrace';
