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
  type Intersection,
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
import { createEdgeLoops } from './core/curvenet-builder';
import { buildDragon, readBonePose, type AnimationJson, type RigJson } from './core/dragon';
import { anatomicalCurves, curvenetOf, type DesignCurve, type DragonKnot } from './core/dragon-curves';
import { bellyOffset, knotFrame, poseShapedDragon } from './core/dragon-deformer';
import { animationFrame, applyControls, linearBlendSkin, restDragonPose, skinTransforms, type DragonPose } from './core/dragon-rig';
import { createKnotSprings } from './core/jiggle';
import { read } from './core/mesh-build';
import { bindProfileMover, type ProfileMover } from './core/profile-mover';
import { meshVolume } from './core/rig';
import { add, sub, type Vec3 } from './core/vec3';

/**
 * Mounts the dragon demo into `container`: OGL's "Snout" dragon with its own
 * rig and idle animation. A few curves along its edge loops (belly, chest,
 * neck, back, tail, plus any the viewer draws) sculpt its rest shape through
 * the Profile Mover; skinning then poses the sculpted body. Pulling a knot,
 * the belly control and the knots' springs all move curves, and the body
 * follows only near them. Side by side with the untouched model under its
 * own linear blend skinning.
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
  const loops = createEdgeLoops(dragon.body);
  const frames = animation.frames.map(readBonePose);
  const triangles = dragon.weldedTriangles;
  const restVolume = meshVolume(dragon.welded, triangles);
  const rigid = new Set(dragon.rigid);
  const passengerRotations: [number, number, number, number][] = [];
  const state: DragonSettings = {
    pose: { ...restDragonPose },
    mode: 'both',
    twoSided: true,
    showCurves: true,
    wireframe: false,
    jiggle: 0.7,
    animate: true,
    drawing: false
  };

  // The curvenet, rebuilt whenever a curve is added or removed.
  let curves: DesignCurve[] = anatomicalCurves(dragon, loops);
  let knots: DragonKnot[] = [];
  let curveDefs: { closed: boolean; vertices: number[] }[] = [];
  let mover: ProfileMover;
  let offsets: Vec3[] = [];
  let springs = createKnotSprings([]);
  let shaped: Float64Array = Float64Array.from(dragon.body.positions);
  let solvedKnots: Vec3[] = [];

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
  const bodyIndexOfWelded = new Int32Array(dragon.welded.length / 3).fill(-1);
  dragon.bodyToWelded.forEach((w, b) => {
    bodyIndexOfWelded[w] = b;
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

  const curveMaterial = new LineBasicMaterial({ color: 0x22d3ee });
  const knotGeometry = new SphereGeometry(0.035, 14, 10);
  const knotMaterial = new MeshBasicMaterial({ color: 0x1e1b4b });
  const selectedMaterial = new MeshBasicMaterial({ color: 0xf59e0b });
  let curveLines: Line[] = [];
  let knotMeshes: Mesh[] = [];
  const strokeLine = new Line(new BufferGeometry(), new LineBasicMaterial({ color: 0xf59e0b }));
  strokeLine.geometry.setAttribute('position', new BufferAttribute(new Float32Array(MAX_STROKE * 3), 3));
  strokeLine.visible = false;
  curvenetBody.group.add(strokeLine);

  const handle = new Object3D();
  curvenetBody.group.add(handle);
  const gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.setSize(0.7);
  scene.add(gizmo.getHelper());
  let selected = -1;
  /** Posed position and rotation of each knot's rest target, this frame. */
  let knotFrames: { point: Vec3; rotation: number[] }[] = [];

  gizmo.addEventListener('dragging-changed', (event) => {
    orbit.enabled = !event.value && !state.drawing;
  });

  // A drag moves the knot in posed space; its offset is kept at rest, turned
  // back by the knot's rotation, so the change rides along with the pose.
  gizmo.addEventListener('objectChange', () => {
    if (selected >= 0) {
      const frame = knotFrames[selected]!;
      const delta = sub([handle.position.x, handle.position.y, handle.position.z], frame.point);
      offsets[selected] = add(offsets[selected]!, transposeTimes(frame.rotation, delta));
      poseDirty = true;
    }
  });

  const raycaster = new Raycaster();
  const pointer = new Vector2();
  let pressed: { x: number; y: number } | null = null;

  let stroke: Vec3[] | null = null;

  /** Casts a ray from a pointer event into the curvenet view, or returns false when it is outside that view. */
  const aim = (event: PointerEvent) => {
    const rect = renderer.domElement.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const view = viewOf(state.mode === 'both' ? 'curvenet' : 'single');

    if (x < view.x || x > view.x + view.width || state.mode === 'lbs') {
      return false;
    }

    useView(view);
    pointer.set(((x - view.x) / view.width) * 2 - 1, -(y / view.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    return true;
  };

  /** The rest-pose point under the pointer on the body, if any. */
  const restPointUnder = (event: PointerEvent): Vec3 | null => {
    if (!aim(event)) {
      return null;
    }

    const hit = raycaster.intersectObject(curvenetBody.skin)[0];
    return hit ? restPointOf(hit) : null;
  };

  const onPointerDown = (event: PointerEvent) => {
    pressed = { x: event.clientX, y: event.clientY };

    if (state.drawing) {
      const p = restPointUnder(event);
      stroke = p ? [p] : null;
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!stroke || stroke.length >= MAX_STROKE) {
      return;
    }

    const p = restPointUnder(event);

    if (p && Math.hypot(...sub(p, stroke[stroke.length - 1]!)) > 0.02) {
      stroke.push(p);
      drawStroke();
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    const wasClick = pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 4;
    pressed = null;

    if (stroke) {
      const drawn = stroke;
      stroke = null;
      strokeLine.visible = false;

      if (drawn.length > 1) {
        addDrawnCurve(drawn);
      }

      return;
    }

    if (!wasClick || gizmo.dragging || !aim(event)) {
      return;
    }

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
  renderer.domElement.addEventListener('pointermove', onPointerMove);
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

  rebuildCurvenet();
  placeCamera();
  renderer.setAnimationLoop(tick);

  return {
    /** Changes any of the settings. */
    update(patch: Partial<DragonSettings>) {
      Object.assign(state, patch);
      orbit.enabled = !state.drawing;
      poseDirty = true;
      curvenetDirty = true;
    },

    /** Puts every dragged knot back where it was. */
    resetKnots() {
      offsets.forEach((o) => o.fill(0));
      select(-1);
      poseDirty = true;
    },

    /** Removes the curves the viewer drew. */
    removeDrawn() {
      curves = curves.filter((c) => !c.drawn);
      rebuildCurvenet();
    },

    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      gizmo.detach();
      gizmo.dispose();
      orbit.dispose();
      curvenetBody.geometry.dispose();
      lbsBody.geometry.dispose();
      knotGeometry.dispose();
      texture.dispose();
      curveLines.forEach((line) => line.geometry.dispose());
      strokeLine.geometry.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },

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

      if (state.mode !== 'curvenet') {
        const skinned = linearBlendSkin(dragon.skin, transforms, dragon.welded);
        writePositions(lbsBody, skinned);
        lbsVolume = meshVolume(skinned, triangles) / restVolume;
      }
    }

    if (hasCurvenet() && (poseDirty || springsMoving || curvenetDirty)) {
      // Each knot's rest target: where it was, plus the viewer's pull and the
      // belly control. Springs chase where the pose puts that target; how far
      // a knot lags, turned back to rest, sculpts the shape too, so the body
      // wobbles when it moves.
      const bases = knots.map((knot, k) => {
        const rest = read(dragon.body.positions, knot.vertex);
        return add(add(rest, offsets[k]!), bellyOffset(knot, rest, state.pose.belly));
      });
      knotFrames = knots.map((knot, k) => knotFrame(dragon, knot, transforms, bases[k]!));
      springsMoving = springs.step(
        knotFrames.map((f) => f.point),
        dt,
        state.jiggle
      );
      const restKnots = bases.map((base, k) => add(base, transposeTimes(knotFrames[k]!.rotation, sub(springs.positions[k]!, knotFrames[k]!.point))));

      if (curvenetDirty || restKnots.some((p, k) => Math.hypot(...sub(p, solvedKnots[k] ?? [Infinity, 0, 0])) > 1e-5)) {
        const result = mover.deform(restKnots, { twoSided: state.twoSided });
        shaped = result.positions;
        solvedKnots = restKnots;
        solveMs = result.milliseconds;
      }

      const welded = poseShapedDragon(dragon, shaped, transforms, passengerRotations);
      writePositions(curvenetBody, welded);
      curvenetVolume = meshVolume(welded, triangles) / restVolume;
      drawCurvenet(springs.positions, welded);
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
        knots: knots.length,
        curves: curves.length,
        drawn: curves.filter((c) => c.drawn).length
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

  /** Draws each curve along its posed body vertices, lifted off the skin a little so it is not hidden. */
  function drawCurvenet(knotPositions: readonly Vec3[], welded: Float64Array) {
    const visible = state.showCurves || state.drawing;
    const normals = (curvenetBody.geometry.getAttribute('normal') as BufferAttribute).array as Float32Array;

    curveDefs.forEach((curve, c) => {
      const line = curveLines[c]!;
      line.visible = visible;

      if (!visible) {
        return;
      }

      const array = (line.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
      const loop = curve.closed ? [...curve.vertices, curve.vertices[0]!] : curve.vertices;

      loop.forEach((v, i) => {
        const w = dragon.bodyToWelded[v]!;
        const r = renderIndexOfWelded[w]!;

        for (let k = 0; k < 3; k++) {
          array[i * 3 + k] = welded[w * 3 + k]! + normals[r * 3 + k]! * CURVE_LIFT;
        }
      });

      line.geometry.getAttribute('position').needsUpdate = true;
      line.geometry.computeBoundingSphere();
    });

    knotMeshes.forEach((mesh, k) => {
      mesh.visible = visible;
      mesh.position.set(...knotPositions[k]!);
    });

    if (selected >= 0 && !gizmo.dragging) {
      handle.position.set(...knotFrames[selected]!.point);
    }

    if ((!visible || !hasCurvenet()) && selected >= 0) {
      select(-1);
    }
  }

  /** Builds the curvenet from `curves`, binds the solver, and replaces the drawn curves and knots. */
  function rebuildCurvenet() {
    const built = curvenetOf(dragon, curves);
    const previous = new Map(knots.map((k, i) => [k.vertex, offsets[i]!]));
    knots = built.knots;
    curveDefs = built.net.curves;
    mover = bindProfileMover(built.net);
    offsets = knots.map((k) => previous.get(k.vertex) ?? [0, 0, 0]);
    springs = createKnotSprings(knots.map((k) => k.softness));
    solvedKnots = [];
    select(-1);

    curveLines.forEach((line) => {
      line.geometry.dispose();
      line.removeFromParent();
    });
    knotMeshes.forEach((mesh) => mesh.removeFromParent());

    curveLines = curveDefs.map((curve) => {
      const line = new Line(new BufferGeometry(), curveMaterial);
      line.geometry.setAttribute('position', new BufferAttribute(new Float32Array((curve.vertices.length + 1) * 3), 3));
      line.geometry.setDrawRange(0, curve.vertices.length + (curve.closed ? 1 : 0));
      curvenetBody.group.add(line);
      return line;
    });
    knotMeshes = knots.map((_, k) => {
      const mesh = new Mesh(knotGeometry, knotMaterial);
      mesh.userData.knot = k;
      curvenetBody.group.add(mesh);
      return mesh;
    });
    curvenetDirty = true;
  }

  /**
   * Turns a drawn stroke into a curve along the mesh edges nearest it. It may
   * cross existing curves but not run along them, nor over the parts that
   * stay with skinning.
   */
  function addDrawnCurve(points: Vec3[]) {
    const onCurve = new Set(curves.flatMap((c) => c.vertices));
    const path = loops.pathAlong(points, (v) => !rigid.has(v)).filter((v, i, all) => all.indexOf(v) === i);

    // Cut the path where it would run along an existing curve.
    const runs: number[][] = [[]];

    path.forEach((v, i) => {
      if (i > 0 && onCurve.has(v) && onCurve.has(path[i - 1]!)) {
        runs.push([]);
      }

      runs[runs.length - 1]!.push(v);
    });

    const added = runs
      .filter((run) => run.length >= 3)
      .map((run): DesignCurve => ({ name: 'нарисованная', vertices: run, closed: false, softness: 0.6, drawn: true }));

    if (added.length > 0) {
      curves = [...curves, ...added];
      rebuildCurvenet();
    }
  }

  /** The rest-pose point of a hit on the posed body, by the hit's barycentric weights. */
  function restPointOf(hit: Intersection): Vec3 | null {
    if (!hit.face) {
      return null;
    }

    const corners = [hit.face.a, hit.face.b, hit.face.c];
    const position = curvenetBody.geometry.getAttribute('position') as BufferAttribute;
    const local = curvenetBody.group.worldToLocal(hit.point.clone());
    const world = corners.map((r) => new Vector3().fromBufferAttribute(position, r));
    const weights = barycentric(local, world[0]!, world[1]!, world[2]!);
    let p: Vec3 = [0, 0, 0];

    corners.forEach((r, i) => {
      const w = dragon.renderToWelded[r]!;
      const b = bodyIndexOfWelded[w]!;

      if (b >= 0) {
        p = add(p, read(dragon.body.positions, b).map((x) => x * weights[i]!) as Vec3);
      }
    });

    return p;
  }

  function drawStroke() {
    if (!stroke) {
      return;
    }

    const array = (strokeLine.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    const welded = (curvenetBody.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    const pathNow = stroke.map((p) => loops.nearestVertex(p));

    pathNow.forEach((v, i) => {
      const r = renderIndexOfWelded[dragon.bodyToWelded[v]!]!;
      array.set(welded.subarray(r * 3, r * 3 + 3), i * 3);
    });

    strokeLine.geometry.setDrawRange(0, pathNow.length);
    strokeLine.geometry.getAttribute('position').needsUpdate = true;
    strokeLine.geometry.computeBoundingSphere();
    strokeLine.visible = true;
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
    handle.position.set(...(knotFrames[knot]?.point ?? [0, 0, 0]));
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
  /** Dragging on the body draws a new curve instead of turning the camera. */
  drawing: boolean;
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
  /** Curves the viewer drew. */
  drawn: number;
};

export type DragonScene = Awaited<ReturnType<typeof createDragonScene>>;

/** Longest stroke kept, in points. */
const MAX_STROKE = 400;

/** Row-major 3×3 `m` transposed, times `v`: undoes a rotation. */
function transposeTimes(m: number[], v: Vec3): Vec3 {
  return [m[0]! * v[0] + m[3]! * v[1] + m[6]! * v[2], m[1]! * v[0] + m[4]! * v[1] + m[7]! * v[2], m[2]! * v[0] + m[5]! * v[1] + m[8]! * v[2]];
}

/** Barycentric weights of `p` in triangle abc. */
function barycentric(p: Vector3, a: Vector3, b: Vector3, c: Vector3) {
  const v0 = b.clone().sub(a);
  const v1 = c.clone().sub(a);
  const v2 = p.clone().sub(a);
  const d00 = v0.dot(v0);
  const d01 = v0.dot(v1);
  const d11 = v1.dot(v1);
  const d20 = v2.dot(v0);
  const d21 = v2.dot(v1);
  const denominator = d00 * d11 - d01 * d01 || 1;
  const v = (d11 * d20 - d01 * d21) / denominator;
  const w = (d00 * d21 - d01 * d20) / denominator;
  return [1 - v - w, v, w];
}

/** How far curves are drawn above the skin. */
const CURVE_LIFT = 0.01;

/** Width of the panel over the left of the view, in CSS pixels. */
const PANEL_WIDTH = 350;

/** Frames of the baked animation per second. */
const ANIMATION_FPS = 3;

/** Reach and strength of a poke. */
const POKE_RADIUS = 0.7;
const POKE_SPEED = 5;
