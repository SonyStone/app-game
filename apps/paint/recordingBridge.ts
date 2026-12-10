/**
 * Forwards to the shared recording plugin so existing Vite configs that import it from Paint keep working. New
 * callers import `recordingBridge` from `packages/vite-plugin-paint-recordings` instead.
 */
export { recordingBridge } from '../../packages/vite-plugin-paint-recordings/src';
