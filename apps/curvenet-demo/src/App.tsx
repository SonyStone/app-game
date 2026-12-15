import { createSignal } from 'solid-js';
import DragonDemo from './DragonDemo';
import LimbDemo from './LimbDemo';
import type { Model } from './controls';

/** Curvenet demo page: the dragon by default, the limb on the second tab. */
export default function App() {
  const [model, setModel] = createSignal<Model>('dragon');
  return <>{model() === 'dragon' ? <DragonDemo onModel={setModel} /> : <LimbDemo onModel={setModel} />}</>;
}
