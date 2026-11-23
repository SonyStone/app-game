import { createRouter } from '@solidjs/router';
import { render } from '@solidjs/web';
import { standaloneCurvenetRoutes } from './routes';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Curvenet demo root element was not found.');
}

const Router = createRouter({ routes: [standaloneCurvenetRoutes] });

render(() => <Router />, root);
