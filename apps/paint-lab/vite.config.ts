import UnoCSS from '@unocss/vite';
import { fileURLToPath } from 'node:url';
import typegpu from 'unplugin-typegpu/vite';
import { defineConfig } from 'vite';
import solid from 'vite-plugin-solid';
import { recordingBridge } from '../../packages/vite-plugin-paint-recordings/src';
import { choicesBridge } from './choicesBridge';
import { layoutsBridge } from './layoutsBridge';

/** Experimental Paint shells, component canvas and mockups, built separately from the production editor. */
export default defineConfig({
  plugins: [
    solid(),
    typegpu(),
    UnoCSS({ configFile: fileURLToPath(new URL('../../uno.config.ts', import.meta.url)) }),
    recordingBridge(),
    choicesBridge(),
    layoutsBridge()
  ],
  server: { host: '0.0.0.0' },
  worker: { format: 'es', plugins: () => [solid(), typegpu()] },
  build: {
    target: 'esnext',
    outDir: fileURLToPath(new URL('./dist', import.meta.url)),
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        variants: fileURLToPath(new URL('./variants.html', import.meta.url)),
        layersPrototype: fileURLToPath(new URL('./layers-prototype.html', import.meta.url)),
        mockup: fileURLToPath(new URL('./mockup.html', import.meta.url)),
        puckGallery: fileURLToPath(new URL('./puck-gallery.html', import.meta.url))
      }
    }
  }
});
