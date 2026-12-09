import { paintDebugEnabled } from '@app-game/paint-core/paintDebugEnabled';
import { render } from '@solidjs/web';
import { lazy } from 'solid-js';
import 'uno.css';
import { PaintDebugHost } from './features/debug/paintDebug';
import { PaintApp } from './app/PaintApp';

/** Standalone entry: mounts the same editor that the playground embeds at /paint/lego, plus the PWA shell. */
const element = document.getElementById('app');
if (!element) {
  throw new Error('Missing application mount element.');
}

const PartsShowcase = lazy(() =>
  import('./variants/lego/PartsShowcase').then(({ PartsShowcase }) => ({ default: PartsShowcase }))
);

// Dev-only. Production builds drop this import, and the connector module with it.
// The connector opens a socket only while the Paint debug host is mounted, so a
// route without one (the parts showcase) does not register a tab.
if (import.meta.env.DEV) {
  void import('./features/debug/devtoolsConnector').then(({ connectPaintDevtools }) => {
    connectPaintDevtools();
  });
}

render(() => {
  if (/^\/paint\/lego\/parts\/?$/.test(location.pathname)) {
    return <PartsShowcase />;
  }

  if (paintDebugEnabled) {
    return (
      <PaintDebugHost value={true}>
        <PaintApp />
      </PaintDebugHost>
    );
  }

  return <PaintApp />;
}, element);
document.body.classList.add('app-utilities');
