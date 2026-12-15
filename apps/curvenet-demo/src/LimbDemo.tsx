import { createSignal, onSettled } from 'solid-js';
import { createCurvenetScene, type CurvenetScene, type SceneSettings, type SceneStats } from './scene';
import s from './App.module.css';
import { ModelTabs, Slider, type Model } from './controls';

/**
 * The limb demo: a ridged capsule bent and twisted at its middle, with the
 * deformer switch (Profile Mover or linear blend skinning) and live volume and timing.
 */
export default function LimbDemo(props: { onModel: (model: Model) => void }) {
  const view = (<div class={s.view} />) as HTMLDivElement;
  const [stats, setStats] = createSignal<SceneStats | null>(null);
  const [settings, setSettings] = createSignal<Omit<SceneSettings, 'pose'>>({
    mode: 'curvenet',
    twoSided: true,
    showCurves: true,
    wireframe: false
  });
  const [pose, setPose] = createSignal({ bend: 0, twist: 0, bulge: 0 });
  let scene: CurvenetScene | undefined;

  onSettled(() => {
    scene = createCurvenetScene(view, setStats);
    return () => scene?.dispose();
  });

  const changePose = (patch: Partial<SceneSettings['pose']>) => {
    const next = { ...pose(), ...patch };
    setPose(next);
    scene?.update({ pose: next });
  };

  const changeSettings = (patch: Partial<Omit<SceneSettings, 'pose'>>) => {
    setSettings({ ...settings(), ...patch });
    scene?.update(patch);
  };

  return (
    <div class={s.page}>
      {view}
      <aside class={s.panel}>
        <ModelTabs model="limb" onModel={props.onModel} />
        <p class={s.lead}>
          Форму задают 42 узла сетки кривых, поверхность достраивается двумя решениями Лапласа (de Goes и др., SIGGRAPH
          2022). Сравните с обычным скиннингом тех же костей.
        </p>

        <div class={s.segmented} role="radiogroup" aria-label="Деформер">
          <button
            class={s.segment}
            aria-pressed={settings().mode === 'curvenet' ? 'true' : 'false'}
            onClick={() => changeSettings({ mode: 'curvenet' })}
          >
            Curvenet
          </button>
          <button
            class={s.segment}
            aria-pressed={settings().mode === 'lbs' ? 'true' : 'false'}
            onClick={() => changeSettings({ mode: 'lbs' })}
          >
            Скиннинг (LBS)
          </button>
        </div>

        <Slider label="Сгиб в локте" unit="°" min={0} max={150} value={pose().bend} onInput={(bend) => changePose({ bend })} />
        <Slider label="Скручивание" unit="°" min={-180} max={180} value={pose().twist} onInput={(twist) => changePose({ twist })} />
        <Slider
          label="Мышца"
          unit="%"
          min={0}
          max={100}
          value={Math.round(pose().bulge * 100)}
          onInput={(bulge) => changePose({ bulge: bulge / 100 })}
        />

        <label class={s.check}>
          <input
            type="checkbox"
            checked={settings().twoSided}
            disabled={settings().mode !== 'curvenet'}
            onChange={(e) => changeSettings({ twoSided: e.currentTarget.checked })}
          />
          Две стороны у кривой
        </label>
        <label class={s.check}>
          <input
            type="checkbox"
            checked={settings().showCurves}
            onChange={(e) => changeSettings({ showCurves: e.currentTarget.checked })}
          />
          Показать кривые и узлы
        </label>
        <label class={s.check}>
          <input
            type="checkbox"
            checked={settings().wireframe}
            onChange={(e) => changeSettings({ wireframe: e.currentTarget.checked })}
          />
          Сетка меша
        </label>

        <button class={s.reset} onClick={() => scene?.resetKnots()}>
          Вернуть узлы на место
        </button>

        <dl class={s.stats}>
          <dt>Объём</dt>
          <dd>{stats() ? `${(stats()!.volume * 100).toFixed(1)} %` : '—'}</dd>
          <dt>Решение</dt>
          <dd>{stats() && settings().mode === 'curvenet' ? `${stats()!.milliseconds.toFixed(1)} мс` : '—'}</dd>
          <dt>Вершин</dt>
          <dd>{stats() ? `${stats()!.vertices}, из них решаются ${stats()!.free}` : '—'}</dd>
        </dl>

        <p class={s.hint}>Клик по узлу — стрелки для перетаскивания. Колесо и перетаскивание фона — камера.</p>
      </aside>
    </div>
  );
}
