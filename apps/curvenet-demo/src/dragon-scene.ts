import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  DirectionalLight,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  PerspectiveCamera,
  Raycaster,
  Scene,
  ShadowMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  Vector3,
  WebGLRenderer
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import animationUrl from '../../../packages/ogl-examples/skinning/snout-anim.json?url';
import rigUrl from '../../../packages/ogl-examples/skinning/snout-rig.json?url';
import textureUrl from '../../../packages/ogl-examples/skinning/snout.jpg?url';
import { buildDragon, readBonePose, type AnimationJson, type RigJson } from './core/dragon';
import { assembleCurvenetDragon, pinnedPose, rigKnots } from './core/dragon-deformer';
import { animationFrame, applyControls, linearBlendSkin, restDragonPose, skinTransforms, type DragonPose } from './core/dragon-rig';
import { createKnotSprings } from './core/jiggle';
import { read } from './core/mesh-build';
import { bindProfileMover } from './core/profile-mover';
import { meshVolume } from './core/rig';
import { sub, type Vec3 } from './core/vec3';

/**
 * Mounts the dragon demo into `container`: OGL's "Snout" dragon with its own
 * rig and idle animation, its body deformed by the Profile Mover from a
 * curvenet, by the model's linear blend skinning, or both side by side.
 * Curvenet knots hang on damped springs, so the belly and tail wobble when
 * the pose changes or when the body is poked.
 *
 * @param onStats Called a few times a second with volumes and solve time.
 * @returns Controls for the panel and `dispose`.
 */
export async function createDragonScene(container: HTMLElement, onStats: (stats: DragonStats) => void) {
  const [rig, animation] = await Promise.all([
    fetch(rigUrl).then((r) => r.json() as Promise<RigJson>),
    fetch(animationUrl).then((r) => r.json() as Promise<AnimationJson>)
  ]);
  const dragon = buildDragon(rig);
  const mover = bindProfileMover(dragon.body);
  const frames = animation.frames.map(readBonePose);
  const triangles = dragon.weldedTriangles;
  const restVolume = meshVolume(dragon.welded, triangles);
  const offsets: Vec3[] = dragon.knots.map(() => [0, 0, 0]);
  const springs = createKnotSprings(dragon.knots.map((k) => k.softness));
  const passengerRotations: [number, number, number, number][] = [];
  const state: DragonSettings = {
    pose: { ...restDragonPose },
    mode: 'both',
    twoSided: true,
    showCurves: false,
    wireframe: false,
    jiggle: 0.7,
    animate: true
  };

  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  container.append(renderer.domElement);

  const scene = new Scene();
  scene.background = new Color(0xf4f1ec);
  scene.add(new HemisphereLight(0xffffff, 0x8f8379, 2.2));
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(3, 6, 5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 5, bottom: -3 });
  scene.add(sun);
  const floor = new Mesh(new CircleGeometry(9, 64), new ShadowMaterial({ opacity: 0.16 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const camera = new PerspectiveCamera(32, 1, 0.05, 80);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;

  const texture = new TextureLoader().load(textureUrl);
  texture.colorSpace = SRGBColorSpace;
  const material = new MeshStandardMaterial({ map: texture, roughness: 0.75, metalness: 0 });
  const wireMaterial = new MeshBasicMaterial({ color: 0x2a1020, wireframe: true, transparent: true, opacity: 0.2 });
  const renderCount = dragon.renderToWelded.length;
  // One drawn vertex for each welded vertex, to read its normal back.
  const renderIndexOfWelded = new Int32Array(dragon.welded.length / 3);
  dragon.renderToWelded.forEach((w, r) => {
    renderIndexOfWelded[w] = r;
  });

  const makeBody = () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(renderCount * 3), 3));
    geometry.setAttribute('normal', new BufferAttribute(new Float32Array(renderCount * 3), 3));
    geometry.setAttribute('uv', new BufferAttribute(dragon.uv, 2));
    const group = new Group();
    const skin = new Mesh(geometry, material);
    skin.castShadow = true;
    const wire = new Mesh(geometry, wireMaterial);
    group.add(skin, wire);
    scene.add(group);
    return { group, geometry, skin, wire };
  };

  const curvenetBody = makeBody();
  const lbsBody = makeBody();

  const curveMaterial = new LineBasicMaterial({ color: 0x14141a });
  const curveLines = dragon.body.curves.map((curve) => {
    const line = new Line(new BufferGeometry(), curveMaterial);
    line.geometry.setAttribute('position', new BufferAttribute(new Float32Array((curve.vertices.length + 1) * 3), 3));
    line.geometry.setDrawRange(0, curve.vertices.length + (curve.closed ? 1 : 0));
    curvenetBody.group.add(line);
    return line;
  });

  const knotGeometry = new SphereGeometry(0.035, 14, 10);
  const knotMaterial = new MeshBasicMaterial({ color: 0x7c3aed });
  const selectedMaterial = new MeshBasicMaterial({ color: 0xf59e0b });
  const knotMeshes = dragon.knots.map((_, k) => {
    const mesh = new Mesh(knotGeometry, knotMaterial);
    mesh.userData.knot = k;
    curvenetBody.group.add(mesh);
    return mesh;
  });

  const handle = new Object3D();
  curvenetBody.group.add(handle);
  const gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.setSize(0.7);
  scene.add(gizmo.getHelper());
  let selected = -1;
  let targets: Vec3[] = [];
  let rigged: Vec3[] = [];

  gizmo.addEventListener('dragging-changed', (event) => {
    orbit.enabled = !event.value;
  });

  gizmo.addEventListener('objectChange', () => {
    if (selected >= 0) {
      offsets[selected] = sub([handle.position.x, handle.position.y, handle.position.z], rigged[selected]!);
      poseDirty = true;
    }
  });

  const raycaster = new Raycaster();
  const pointer = new Vector2();
  let pressed: { x: number; y: number } | null = null;

  const onPointerDown = (event: PointerEvent) => {
    pressed = { x: event.clientX, y: event.clientY };
  };

  const onPointerUp = (event: PointerEvent) => {
    const wasClick = pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 4;
    pressed = null;

    if (!wasClick || gizmo.dragging) {
      return;
    }

    const rect = renderer.domElement.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const view = viewOf(state.mode === 'both' ? 'curvenet' : 'single');

    if (x < view.x || x > view.x + view.width) {
      return;
    }

    useView(view);
    pointer.set(((x - view.x) / view.width) * 2 - 1, -(y / view.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const knotHit = state.showCurves && hasCurvenet() ? raycaster.intersectObjects(knotMeshes)[0] : undefined;

    if (knotHit) {
      select(knotHit.object.userData.knot as number);
      return;
    }

    const bodyHit = hasCurvenet() ? raycaster.intersectObject(curvenetBody.skin)[0] : undefined;

    if (bodyHit && bodyHit.face) {
      poke(curvenetBody.group.worldToLocal(bodyHit.point.clone()), bodyHit.face.normal);
      return;
    }

    select(-1);
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  const resize = new ResizeObserver(() => {
    renderer.setSize(container.clientWidth, container.clientHeight);
  });
  resize.observe(container);

  let poseDirty = true;
  let curvenetDirty = true;
  let springsMoving = false;
  let lastTime = performance.now();
  let frame = 0;
  let lastStats = 0;
  let solveMs = 0;
  let curvenetVolume = 1;
  let lbsVolume = 1;
  let transforms = skinTransforms(dragon.bindPose, dragon.bindPose);

  placeCamera();
  renderer.setAnimationLoop(tick);

  return {
    /** Changes any of the settings. */
    update(patch: Partial<DragonSettings>) {
      Object.assign(state, patch);
      poseDirty = true;
      curvenetDirty = true;
    },

    /** Puts every dragged knot back where the rig places it. */
    resetKnots() {
      offsets.forEach((o) => o.fill(0));
      select(-1);
      poseDirty = true;
    },

    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      gizmo.detach();
      gizmo.dispose();
      orbit.dispose();
      curvenetBody.geometry.dispose();
      lbsBody.geometry.dispose();
      knotGeometry.dispose();
      texture.dispose();
      curveLines.forEach((line) => line.geometry.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    },

    stats: { knots: dragon.knots.length, curves: dragon.body.curves.length }
  };

  function hasCurvenet() {
    return state.mode !== 'lbs';
  }

  function placeCamera() {
    orbit.target.set(0, 1.2, 0);
    camera.position.set(4.5, 2.6, 7.5);
  }

  /**
   * Where a body is drawn, in CSS pixels of the canvas. Wide screens keep the
   * panel on the left, so the views share the space to its right; side by
   * side, each dragon gets half of it, seen through the same camera.
   */
  function viewOf(which: 'single' | 'curvenet' | 'lbs') {
    const { clientWidth: w, clientHeight: h } = container;
    const panel = w > 760 ? PANEL_WIDTH : 0;

    if (which === 'single') {
      return { x: panel, y: 0, width: w - panel, height: h };
    }

    const half = (w - panel) / 2;
    return { x: which === 'curvenet' ? panel : panel + half, y: 0, width: half, height: h };
  }

  function useView(view: ReturnType<typeof viewOf>) {
    camera.aspect = view.width / Math.max(view.height, 1);
    camera.updateProjectionMatrix();
  }

  function render() {
    const { clientHeight: h } = container;
    const bodies =
      state.mode === 'both'
        ? ([
            [curvenetBody, viewOf('curvenet')],
            [lbsBody, viewOf('lbs')]
          ] as const)
        : ([[state.mode === 'lbs' ? lbsBody : curvenetBody, viewOf('single')]] as const);

    renderer.setScissorTest(true);
    renderer.setViewport(0, 0, container.clientWidth, h);
    renderer.setScissor(0, 0, container.clientWidth, h);
    renderer.clear();

    for (const [body, view] of bodies) {
      curvenetBody.group.visible = body === curvenetBody;
      lbsBody.group.visible = body === lbsBody;
      gizmo.getHelper().visible = body === curvenetBody && selected >= 0;
      useView(view);
      renderer.setViewport(view.x, h - view.y - view.height, view.width, view.height);
      renderer.setScissor(view.x, h - view.y - view.height, view.width, view.height);
      renderer.render(scene, camera);
    }

    renderer.setScissorTest(false);
  }

  function tick() {
    const now = performance.now();
    const dt = Math.min((now - lastTime) / 1000, 1 / 20);
    lastTime = now;

    if (state.animate) {
      frame += dt * ANIMATION_FPS;
      poseDirty = true;
    }

    if (poseDirty) {
      const world = applyControls(dragon, animationFrame(frames, frame), state.pose);
      transforms = skinTransforms(world, dragon.bindPose);
      rigged = rigKnots(dragon, transforms, state.pose);
      targets = rigged.map((p, k) => [p[0] + offsets[k]![0], p[1] + offsets[k]![1], p[2] + offsets[k]![2]]);

      if (state.mode !== 'curvenet') {
        const skinned = linearBlendSkin(dragon.skin, transforms, dragon.welded);
        writePositions(lbsBody, skinned);
        lbsVolume = meshVolume(skinned, triangles) / restVolume;
      }
    }

    if (hasCurvenet() && (poseDirty || springsMoving || curvenetDirty)) {
      springsMoving = springs.step(targets, dt, state.jiggle);
      const knots = springs.positions;
      const result = mover.deform(knots, { twoSided: state.twoSided }, pinnedPose(dragon, transforms));
      solveMs = result.milliseconds;
      const welded = assembleCurvenetDragon(dragon, result.positions, transforms, passengerRotations);
      writePositions(curvenetBody, welded);
      curvenetVolume = meshVolume(welded, triangles) / restVolume;
      drawCurvenet(knots, result.positions);
    }

    poseDirty = false;
    curvenetDirty = false;
    curvenetBody.wire.visible = state.wireframe;
    lbsBody.wire.visible = state.wireframe;

    if (now - lastStats > 120) {
      lastStats = now;
      onStats({
        curvenetVolume,
        lbsVolume,
        milliseconds: solveMs,
        vertices: mover.vertexCount,
        free: mover.freeCount,
        knots: dragon.knots.length,
        curves: dragon.body.curves.length
      });
    }

    orbit.update();
    render();
  }

  /** Writes welded positions into the drawn triangle soup, with smooth normals from the welded mesh. */
  function writePositions(body: ReturnType<typeof makeBody>, welded: Float64Array) {
    const normals = weldedNormals(welded);
    const position = body.geometry.getAttribute('position') as BufferAttribute;
    const normal = body.geometry.getAttribute('normal') as BufferAttribute;
    const p = position.array as Float32Array;
    const n = normal.array as Float32Array;

    for (let i = 0; i < renderCount; i++) {
      const w = dragon.renderToWelded[i]!;

      for (let k = 0; k < 3; k++) {
        p[i * 3 + k] = welded[w * 3 + k]!;
        n[i * 3 + k] = normals[w * 3 + k]!;
      }
    }

    position.needsUpdate = true;
    normal.needsUpdate = true;
    body.geometry.computeBoundingSphere();
  }

  function weldedNormals(positions: Float64Array) {
    const normals = new Float32Array(positions.length);

    for (let i = 0; i < triangles.length; i += 3) {
      const a = triangles[i]! * 3;
      const b = triangles[i + 1]! * 3;
      const c = triangles[i + 2]! * 3;
      const ux = positions[b]! - positions[a]!;
      const uy = positions[b + 1]! - positions[a + 1]!;
      const uz = positions[b + 2]! - positions[a + 2]!;
      const vx = positions[c]! - positions[a]!;
      const vy = positions[c + 1]! - positions[a + 1]!;
      const vz = positions[c + 2]! - positions[a + 2]!;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;

      for (const v of [a, b, c]) {
        normals[v]! += nx;
        normals[v + 1]! += ny;
        normals[v + 2]! += nz;
      }
    }

    for (let v = 0; v < normals.length; v += 3) {
      const l = Math.hypot(normals[v]!, normals[v + 1]!, normals[v + 2]!) || 1;
      normals[v]! /= l;
      normals[v + 1]! /= l;
      normals[v + 2]! /= l;
    }

    return normals;
  }

  /** Draws each curve along its body vertices, lifted off the skin a little so it is not hidden. */
  function drawCurvenet(knots: readonly Vec3[], body: Float64Array) {
    const visible = state.showCurves;
    const normals = (curvenetBody.geometry.getAttribute('normal') as BufferAttribute).array as Float32Array;
    const normalOfBody = (b: number): Vec3 => {
      const w = dragon.bodyToWelded[b]!;
      const r = renderIndexOfWelded[w]!;
      return [normals[r * 3]!, normals[r * 3 + 1]!, normals[r * 3 + 2]!];
    };

    dragon.body.curves.forEach((curve, c) => {
      const line = curveLines[c]!;
      line.visible = visible;

      if (!visible) {
        return;
      }

      const array = (line.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
      const loop = curve.closed ? [...curve.vertices, curve.vertices[0]!] : curve.vertices;

      loop.forEach((v, i) => {
        const p = read(body, v);
        const n = normalOfBody(v);

        for (let k = 0; k < 3; k++) {
          array[i * 3 + k] = p[k]! + n[k]! * CURVE_LIFT;
        }
      });

      line.geometry.getAttribute('position').needsUpdate = true;
      line.geometry.computeBoundingSphere();
    });

    knotMeshes.forEach((mesh, k) => {
      mesh.visible = visible;
      mesh.position.set(...knots[k]!);
    });

    if (selected >= 0 && !gizmo.dragging) {
      handle.position.set(...targets[selected]!);
    }

    if ((!visible || !hasCurvenet()) && selected >= 0) {
      select(-1);
    }
  }

  function select(knot: number) {
    if (selected >= 0) {
      knotMeshes[selected]!.material = knotMaterial;
    }

    selected = knot;

    if (knot < 0) {
      gizmo.detach();
      return;
    }

    knotMeshes[knot]!.material = selectedMaterial;
    handle.position.set(...targets[knot]!);
    gizmo.attach(handle);
  }

  /** Pushes the knots near a clicked point inwards, so the soft parts wobble. */
  function poke(point: Vector3, normal: Vector3) {
    springs.positions.forEach((p, k) => {
      const d = Math.hypot(p[0] - point.x, p[1] - point.y, p[2] - point.z);

      if (d < POKE_RADIUS) {
        const s = -POKE_SPEED * (1 - d / POKE_RADIUS) ** 2;
        springs.poke(k, [normal.x * s, normal.y * s, normal.z * s]);
      }
    });

    springsMoving = true;
  }
}

/** What the panel can change. */
export type DragonSettings = {
  pose: DragonPose;
  /** `both` shows the curvenet result on the left and skinning on the right. */
  mode: 'curvenet' | 'lbs' | 'both';
  /** Keep separate deformation gradients on each side of a curve (paper Fig. 11). */
  twoSided: boolean;
  showCurves: boolean;
  wireframe: boolean;
  /** Softness of the knot springs, 0 (none) to 1. */
  jiggle: number;
  /** Plays the model's own idle animation under the sliders. */
  animate: boolean;
};

/** Figures reported a few times a second. */
export type DragonStats = {
  /** Enclosed volume over rest volume, for each deformer. */
  curvenetVolume: number;
  lbsVolume: number;
  /** Last Profile Mover solve. */
  milliseconds: number;
  vertices: number;
  free: number;
  knots: number;
  curves: number;
};

export type DragonScene = Awaited<ReturnType<typeof createDragonScene>>;

/** How far curves are drawn above the skin. */
const CURVE_LIFT = 0.01;

/** Width of the panel over the left of the view, in CSS pixels. */
const PANEL_WIDTH = 350;

/** Frames of the baked animation per second. */
const ANIMATION_FPS = 3;

/** Reach and strength of a poke. */
const POKE_RADIUS = 0.7;
const POKE_SPEED = 5;
