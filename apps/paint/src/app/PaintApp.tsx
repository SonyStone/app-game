import { registerSW } from 'virtual:pwa-register';
import { createPwa, PwaControls } from '../features/pwa';
import { LegoStudio } from '../variants/lego/LegoStudio';
import styles from './PaintApp.module.css';

/** Registers the standalone app's service worker and supplies its File menu controls. */
export function PaintApp() {
  const pwa = createPwa(registerSW);
  return (
    <LegoStudio
      applicationControls={
        <PwaControls pwa={pwa} classes={{ panelNote: styles.panelNote!, buildInfo: styles.buildInfo! }} />
      }
    />
  );
}
