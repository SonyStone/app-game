import { createSignal, onSettled } from 'solid-js';
import { restDragonPose, type DragonPose } from './core/dragon-rig';
import { createDragonScene, type DragonScene, type DragonSettings, type DragonStats } from './dragon-scene';
import { ModelTabs, Slider, type Model } from './controls';
import s from './App.module.css';

type Settings = Omit<DragonSettings, 'pose'>;

/** Poses where linear blend skinning visibly loses shape. */
const POSES: [string, Partial<DragonPose>][] = [
  ['Хвост узлом', { tailCurl: 1, tailSwing: 90 }],
  ['Голова назад', { headTurn: 70, headNod: -35, lean: -25 }],
  ['Руки вверх', { armsUp: 90, lean: 30 }],
  ['Шаг', { step: 40, lean: 20 }]
];

/**
 * The dragon demo: OGL's "Snout" dragon with a few curves along its edge
 * loops that sculpt its shape on top of its own skinning, pulled by hand, by
 * the belly control, by their springs or drawn anew; next to the untouched
 * model under linear blend skinning.
 */
export default function DragonDemo(props: { onModel: (model: Model) => void }) {
  const view = (<div class={s.view} />) as HTMLDivElement;
  const [stats, setStats] = createSignal<DragonStats | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [settings, setSettings] = createSignal<Settings>({
    mode: 'both',
    twoSided: true,
    showCurves: true,
    wireframe: false,
    jiggle: 0.7,
    animate: true,
    drawing: false
  });
  const [pose, setPose] = createSignal<DragonPose>({ ...restDragonPose });
  let scene: DragonScene | undefined;

  onSettled(() => {
    let disposed = false;

    createDragonScene(view, setStats).then(
      (created) => {
        if (disposed) {
          created.dispose();
          return;
        }

        scene = created;
        scene.update({ ...settings(), pose: pose() });
      },
      (reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason))
    );

    return () => {
      disposed = true;
      scene?.dispose();
    };
  });

  const changePose = (patch: Partial<DragonPose>) => {
    const next = { ...pose(), ...patch };
    setPose(next);
    scene?.update({ pose: next });
  };

  const changeSettings = (patch: Partial<Settings>) => {
    setSettings({ ...settings(), ...patch });
    scene?.update(patch);
  };

  const mode = (value: Settings['mode'], label: string) => (
    <button class={s.segment} aria-pressed={settings().mode === value ? 'true' : 'false'} onClick={() => changeSettings({ mode: value })}>
      {label}
    </button>
  );

  const percent = (x: number) => `${(x * 100).toFixed(1)} %`;

  return (
    <div class={s.page}>
      {view}
      {stats() ? null : <div class={s.loading}>{error() ?? 'Загружаю дракона и строю его сетку кривых…'}</div>}
      {settings().mode === 'both' && stats() ? (
        <div class={s.labels}>
          <span>Curvenet</span>
          <span>Скиннинг (LBS)</span>
        </div>
      ) : null}

      <aside class={s.panel}>
        <ModelTabs model="dragon" onModel={props.onModel} />
        <p class={s.lead}>
          Сетка кривых как у Pixar: кольца вокруг туловища, шеи, морды, хвоста и лап, линии вдоль них и овал на пузе —{' '}
          {stats()?.curves ?? '…'} кривых, {stats()?.knots ?? '…'} узлов на пересечениях. Она лепит форму поверх скиннинга: потяни узел
          или нарисуй свою кривую.
        </p>

        <div class={`${s.segmented} ${s.segmented3}`} role="radiogroup" aria-label="Деформер">
          {mode('curvenet', 'Curvenet')}
          {mode('both', 'Рядом')}
          {mode('lbs', 'LBS')}
        </div>

        <section class={s.group}>
          <h2 class={s.groupTitle}>Кривые</h2>
          <button
            class={s.reset}
            aria-pressed={settings().drawing ? 'true' : 'false'}
            onClick={() => changeSettings({ drawing: !settings().drawing, mode: settings().mode === 'lbs' ? 'both' : settings().mode })}
          >
            {settings().drawing ? 'Готово, вращать камеру' : 'Нарисовать кривую'}
          </button>
          <div class={s.buttons}>
            <button class={s.reset} disabled={!stats()?.drawn} onClick={() => scene?.removeDrawn()}>
              Убрать нарисованные
            </button>
            <button class={s.reset} onClick={() => scene?.resetKnots()}>
              Вернуть узлы
            </button>
          </div>
        </section>

        <section class={s.group}>
          <h2 class={s.groupTitle}>Крайние позы</h2>
          <div class={s.buttons}>
            {POSES.map(([label, patch]) => (
              <button class={s.reset} onClick={() => changePose({ ...restDragonPose, belly: pose().belly, ...patch })}>
                {label}
              </button>
            ))}
          </div>
        </section>

        <section class={s.group}>
          <h2 class={s.groupTitle}>Поза</h2>
          <label class={s.check}>
            <input type="checkbox" checked={settings().animate} onChange={(e) => changeSettings({ animate: e.currentTarget.checked })} />
            Анимация из примера OGL
          </label>
          <Slider label="Наклон корпуса" unit="°" min={-30} max={45} value={pose().lean} onInput={(lean) => changePose({ lean })} />
          <Slider label="Поворот головы" unit="°" min={-70} max={70} value={pose().headTurn} onInput={(headTurn) => changePose({ headTurn })} />
          <Slider label="Кивок" unit="°" min={-35} max={35} value={pose().headNod} onInput={(headNod) => changePose({ headNod })} />
          <Slider label="Руки вверх" unit="°" min={-70} max={90} value={pose().armsUp} onInput={(armsUp) => changePose({ armsUp })} />
          <Slider
            label="Хвост вверх"
            unit="%"
            min={-100}
            max={100}
            value={Math.round(pose().tailCurl * 100)}
            onInput={(v) => changePose({ tailCurl: v / 100 })}
          />
          <Slider label="Хвост вбок" unit="°" min={-90} max={90} value={pose().tailSwing} onInput={(tailSwing) => changePose({ tailSwing })} />
          <Slider label="Шаг" unit="°" min={-40} max={40} value={pose().step} onInput={(step) => changePose({ step })} />
        </section>

        <section class={s.group}>
          <h2 class={s.groupTitle}>Только кривыми</h2>
          <Slider
            label="Пузо"
            unit="%"
            min={0}
            max={100}
            value={Math.round(pose().belly * 100)}
            onInput={(v) => changePose({ belly: v / 100 })}
          />
          <Slider
            label="Желе"
            unit="%"
            min={0}
            max={100}
            value={Math.round(settings().jiggle * 100)}
            onInput={(v) => changeSettings({ jiggle: v / 100 })}
          />
        </section>

        <section class={s.group}>
          <label class={s.check}>
            <input
              type="checkbox"
              checked={settings().showCurves}
              onChange={(e) => changeSettings({ showCurves: e.currentTarget.checked })}
            />
            Показать кривые и узлы
          </label>
          <label class={s.check}>
            <input type="checkbox" checked={settings().twoSided} onChange={(e) => changeSettings({ twoSided: e.currentTarget.checked })} />
            Две стороны у кривой
          </label>
          <label class={s.check}>
            <input type="checkbox" checked={settings().wireframe} onChange={(e) => changeSettings({ wireframe: e.currentTarget.checked })} />
            Сетка меша
          </label>
          <button class={s.reset} onClick={() => changePose({ ...restDragonPose })}>
            Сбросить позу
          </button>
        </section>

        <dl class={s.stats}>
          <dt>Объём, curvenet</dt>
          <dd>{stats() && settings().mode !== 'lbs' ? percent(stats()!.curvenetVolume) : '—'}</dd>
          <dt>Объём, LBS</dt>
          <dd>{stats() && settings().mode !== 'curvenet' ? percent(stats()!.lbsVolume) : '—'}</dd>
          <dt>Решение</dt>
          <dd>{stats() && settings().mode !== 'lbs' ? `${stats()!.milliseconds.toFixed(1)} мс` : '—'}</dd>
          <dt>Узлов / вершин</dt>
          <dd>{stats() ? `${stats()!.knots} узлов двигают ${stats()!.free} вершин` : '—'}</dd>
        </dl>

        <p class={s.hint}>
          Клик по узлу — стрелки, тяни прямо во время анимации. «Нарисовать кривую» — проведи линию по дракону, она ляжет на
          ближайшие рёбра, и за её узлы тоже можно тянуть. Клик по телу — тычок. Модель и анимация — пример skinning из OGL.
        </p>
      </aside>
    </div>
  );
}
