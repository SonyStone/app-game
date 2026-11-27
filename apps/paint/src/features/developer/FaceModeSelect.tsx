import type { DeveloperSettings } from './createDeveloperSettings';

/** Selects how the drawing engine presents LEGO part faces on this device. */
export function FaceModeSelect(props: { settings: Pick<DeveloperSettings, 'faceMode' | 'setFaceMode'> }) {
  return (
    <label>
      Part rendering{' '}
      <select
        value={props.settings.faceMode()}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === 'dom' || value === 'gpu-canvas' || value === 'gpu-overlay') {
            props.settings.setFaceMode(value);
          }
        }}
      >
        <option value="dom">DOM</option>
        <option value="gpu-canvas">GPU canvas per face</option>
        <option value="gpu-overlay">Shared GPU overlay</option>
      </select>
    </label>
  );
}
