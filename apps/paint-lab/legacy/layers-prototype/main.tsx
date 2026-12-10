import { render } from '@solidjs/web';
import { LayersPrototype } from './LayersPrototype';

/** Mounts the standalone Paint Lab page at /layers-prototype.html. */
const element = document.getElementById('app');
if (!element) {
  throw new Error('Missing application mount element.');
}

render(() => <LayersPrototype />, element);
