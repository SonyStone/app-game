import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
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
  SphereGeometry,
  Vector2,
  WebGLRenderer
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { evalCatmullRom, spanCount } from './core/catmull-rom';
import { createLimb } from './core/limb';
import { bindProfileMover } from './core/profile-mover';
import { meshVolume, poseKnots, skinMesh, type LimbPose } from './core/rig';
import { sub, type Vec3 } from './core/vec3';

/**
 * Mounts the curvenet demo into `container`: a ridged limb deformed either by
 * the Profile Mover from its posed curvenet or by linear blend skinning, with
 * draggable knots. Rebuilds the surface only when an input changes.
 *
 * @param onStats Called after every rebuild with the volume relative to rest
 *   and the solve time.
 * @returns Controls for the panel and `dispose`, which removes the canvas and
 *   frees GPU resources.
 */
export function createCurvenetScene(container: HTMLElement, onStats: (stats: SceneStats) => void) {
  const limb = createLimb();
  const mover = bindProfileMover(limb);
  const restVolume = meshVolume(limb.positions, limb.triangles);
  const offsets: Vec3[] = limb.knotVertices.map(() => [0, 0, 0]);
  const state: SceneSettings = {
    pose: { bend: 0, twist: 0, bulge: 0 },
    mode: 'curvenet',
    twoSided: true,
    showCurves: true,
    wireframe: false
  };

  const renderer = new WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  container.append(renderer.domElement);

  const scene = new Scene();
  scene.background = new Color(0xe9e6df);
  scene.add(new HemisphereLight(0xffffff, 0x8a7f74, 1.6));
  const sun = new DirectionalLight(0xffffff, 2.2);
  sun.position.set(2, 3, 4);
  scene.add(sun);

  const camera = new PerspectiveCamera(35, 1, 0.05, 50);
  camera.position.set(-0.2, 0.7, 5.6);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.target.set(-0.9, 0.3, 0);
  orbit.enableDamping = true;

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(limb.positions), 3));
  geometry.setIndex(new BufferAttribute(limb.triangles, 1));
  const skin = new Mesh(geometry, new MeshStandardMaterial({ color: 0xd69a74, roughness: 0.55, metalness: 0 }));
  const wire = new Mesh(geometry, new MeshBasicMaterial({ color: 0x3b2a20, wireframe: true, transparent: true, opacity: 0.18 }));
  scene.add(skin, wire);

  const curveMaterial = new LineBasicMaterial({ color: 0x1d1d1f });
  const curveLines = limb.curves.map((curve) => {
    const count = spanCount(curve.knots.length, curve.closed) * CURVE_STEPS + 1;
    const line = new Line(new BufferGeometry(), curveMaterial);
    line.geometry.setAttribute('position', new BufferAttribute(new Float32Array(count * 3), 3));
    line.renderOrder = 1;
    scene.add(line);
    return line;
  });

  const knotGeometry = new SphereGeometry(0.028, 16, 12);
  const knotMaterial = new MeshBasicMaterial({ color: 0x7c3aed });
  const selectedMaterial = new MeshBasicMaterial({ color: 0xf59e0b });
  const knotMeshes = limb.knotVertices.map((_, k) => {
    const mesh = new Mesh(knotGeometry, knotMaterial);
    mesh.userData.knot = k;
    scene.add(mesh);
    return mesh;
  });

  const handle = new Object3D();
  scene.add(handle);
  const gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.setSize(0.7);
  scene.add(gizmo.getHelper());
  let selected = -1;
  let rigged: Vec3[] = [];

  gizmo.addEventListener('dragging-changed', (event) => {
    orbit.enabled = !event.value;
  });

  gizmo.addEventListener('objectChange', () => {
    if (selected >= 0) {
      offsets[selected] = sub([handle.position.x, handle.position.y, handle.position.z], rigged[selected]!);
      rebuild();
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
    pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(state.showCurves ? knotMeshes : [])[0];
    select(hit ? (hit.object.userData.knot as number) : -1);
  };

  renderer.domElement.addEventListener('pointerdown', onPointerDown);
  renderer.domElement.addEventListener('pointerup', onPointerUp);

  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = container;
    renderer.setSize(w, h);
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
  });
  resize.observe(container);

  renderer.setAnimationLoop(() => {
    orbit.update();
    renderer.render(scene, camera);
  });

  rebuild();

  return {
    /** Changes any of the settings and rebuilds the surface. */
    update(patch: Partial<SceneSettings>) {
      Object.assign(state, patch);
      rebuild();
    },

    /** Puts every dragged knot back where the rig places it. */
    resetKnots() {
      offsets.forEach((o) => o.fill(0));
      select(-1);
      rebuild();
    },

    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      gizmo.detach();
      gizmo.dispose();
      orbit.dispose();
      geometry.dispose();
      knotGeometry.dispose();
      curveLines.forEach((line) => line.geometry.dispose());
      renderer.dispose();
      renderer.domElement.remove();
    }
  };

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
    handle.position.copy(knotMeshes[knot]!.position);
    gizmo.attach(handle);
  }

  function rebuild() {
    rigged = poseKnots(limb, state.pose, limb.knotVertices.map(() => [0, 0, 0]));
    const knots = rigged.map((p, k): Vec3 => [p[0] + offsets[k]![0], p[1] + offsets[k]![1], p[2] + offsets[k]![2]]);
    let milliseconds = 0;
    let positions: Float64Array;

    if (state.mode === 'curvenet') {
      const result = mover.deform(knots, { twoSided: state.twoSided });
      positions = result.positions;
      milliseconds = result.milliseconds;
    } else {
      positions = skinMesh(limb, state.pose);
    }

    const attribute = geometry.getAttribute('position') as BufferAttribute;
    (attribute.array as Float32Array).set(positions);
    attribute.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    wire.visible = state.wireframe;

    limb.curves.forEach((curve, c) => {
      const line = curveLines[c]!;
      const points = curve.knots.map((k) => knots[k]!);
      const array = (line.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
      const count = array.length / 3;

      for (let i = 0; i < count; i++) {
        array.set(evalCatmullRom(points, curve.closed, i / CURVE_STEPS), i * 3);
      }

      line.geometry.getAttribute('position').needsUpdate = true;
      line.geometry.computeBoundingSphere();
      line.visible = state.showCurves && state.mode === 'curvenet';
    });

    knotMeshes.forEach((mesh, k) => {
      mesh.position.set(...knots[k]!);
      mesh.visible = state.showCurves && state.mode === 'curvenet';
    });

    if (selected >= 0 && !gizmo.dragging) {
      handle.position.copy(knotMeshes[selected]!.position);
    }

    if (state.mode !== 'curvenet' && selected >= 0) {
      select(-1);
    }

    onStats({
      volume: meshVolume(positions, limb.triangles) / restVolume,
      milliseconds,
      vertices: mover.vertexCount,
      free: mover.freeCount,
      knots: limb.knotVertices.length
    });
  }
}

/** What the panel can change. */
export type SceneSettings = {
  pose: LimbPose;
  /** `curvenet` deforms through the Profile Mover, `lbs` skins every vertex directly. */
  mode: 'curvenet' | 'lbs';
  /** Keep separate deformation gradients on each side of a curve (paper Fig. 11). */
  twoSided: boolean;
  showCurves: boolean;
  wireframe: boolean;
};

/** Figures reported after every rebuild. */
export type SceneStats = {
  /** Enclosed volume divided by the rest volume. */
  volume: number;
  /** Profile Mover solve time; 0 in LBS mode. */
  milliseconds: number;
  vertices: number;
  /** Vertices solved for, i.e. not on the curvenet. */
  free: number;
  knots: number;
};

export type CurvenetScene = ReturnType<typeof createCurvenetScene>;

/** Line samples per spline span when drawing the curvenet. */
const CURVE_STEPS = 24;
