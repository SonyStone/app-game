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
  PerspectiveCamera,
  Plane as ThreePlane,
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
import animationUrl from '../../../packages/ogl-examples/skinning/snout-anim.json?url';
import rigUrl from '../../../packages/ogl-examples/skinning/snout-rig.json?url';
import textureUrl from '../../../packages/ogl-examples/skinning/snout.jpg?url';
import { buildDragon, readBonePose, type AnimationJson, type RigJson } from './core/dragon';
import { buildDragonCurvenet, type DragonCurvenet, type DragonKnot } from './core/dragon-curves';
import { assembleDragonFromCurvenet, bellyOffset, pinnedExtremityPose } from './core/dragon-deformer';
import { animationFrame, applyControls, dualQuaternionSkin, linearBlendSkin, restDragonPose, skinTransforms, type DragonPose } from './core/dragon-rig';
import { createKnotSprings } from './core/jiggle';
import { read } from './core/mesh-build';
import { bindProfileMover, type ProfileMover } from './core/profile-mover';
import { meshVolume } from './core/rig';
import { add, length, scale, sub, type Vec3 } from './core/vec3';

/**
 * Mounts the dragon demo into `container`: OGL's "Snout" dragon with its own
 * rig and idle animation, articulated honestly by Pixar's Profile Mover from a
 * clean, symmetric anatomical curvenet cut into the body mesh. Posing, twisting,
 * bending, dragging curves/knots directly in the viewport, belly inflation,
 * drawn curves and spring jiggle all drive the curvenet knots, and the Profile
 * Mover reconstructs the full body mesh from them every frame. Side by side
 * with the untouched model under linear blend skinning.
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
  const frames = animation.frames.map(readBonePose);
  const triangles = dragon.weldedTriangles;
  const restVolume = meshVolume(dragon.welded, triangles);
  const passengerRotations: [number, number, number, number][] = [];
  const state: DragonSettings = {
    pose: { ...restDragonPose },
    mode: 'both',
    twoSided: true,
    showCurves: true,
    wireframe: false,
    jiggle: 0.7,
    animate: true,
    drawing: false,
    dragMode: 'curve'
  };

  // The curvenet, rebuilt whenever a user-drawn curve is added or removed.
  let strokes: Vec3[][] = [];
  let curvenet: DragonCurvenet;
  let knots: DragonKnot[] = [];
  let curveDefs: { closed: boolean; knots: number[]; vertices: number[] }[] = [];
  let mover: ProfileMover;
  let offsets: Vec3[] = [];
  let springs = createKnotSprings([]);
  let solvedPositions: Float64Array = Float64Array.from(dragon.body.positions);
  /** Neighbouring knots connected to each knot along any curve, for soft curve drags. */
  let knotNeighbours: number[][] = [];
  /** Posed target position and bone rotation of each knot on the current frame. */
  let knotFrames: { point: Vec3; rotation: number[] }[] = [];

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
  const hoveredCurveMaterial = new LineBasicMaterial({ color: 0xf59e0b });
  const knotGeometry = new SphereGeometry(0.03, 14, 10);
  const knotMaterial = new MeshBasicMaterial({ color: 0x1e1b4b });
  const hoveredKnotMaterial = new MeshBasicMaterial({ color: 0xf59e0b });
  let curveLines: Line[] = [];
  let knotMeshes: Mesh[] = [];
  const strokeLine = new Line(new BufferGeometry(), new LineBasicMaterial({ color: 0xf59e0b }));
  strokeLine.geometry.setAttribute('position', new BufferAttribute(new Float32Array(MAX_STROKE * 3), 3));
  strokeLine.visible = false;
  curvenetBody.group.add(strokeLine);

  const raycaster = new Raycaster();
  raycaster.params.Line.threshold = 0.065;
  const pointer = new Vector2();
  let pressed: { x: number; y: number } | null = null;

  // Direct drag state for knots and curves in the camera view plane.
  type ActiveDrag = {
    plane: ThreePlane;
    lastWorld: Vector3;
    targets: { knot: number; weight: number }[];
    hoveredKnot: number;
    hoveredCurve: number;
  };
  let activeDrag: ActiveDrag | null = null;
  let hoveredKnot = -1;
  let hoveredCurve = -1;

  let stroke: Vec3[] | null = null;
  let strokeShown: Vec3[] = [];
  let lastHit: Vec3 | null = null;

  /** Casts a ray from a pointer event into the curvenet view, or returns false when outside it. */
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

  /** Picks the closest visible (non-occluded) knot or curve under the pointer, prioritizing knots. */
  const pickControl = (event: PointerEvent): { knot: number; curve: number; point: Vector3 } | null => {
    if (!state.showCurves || !hasCurvenet() || !aim(event)) {
      return null;
    }

    const bodyHit = raycaster.intersectObject(curvenetBody.skin)[0];
    const maxDistance = bodyHit ? bodyHit.distance + 0.08 : Infinity;
    const knotHit = raycaster.intersectObjects(knotMeshes).find((h) => h.distance <= maxDistance);

    if (knotHit) {
      return { knot: knotHit.object.userData.knot as number, curve: -1, point: knotHit.point.clone() };
    }

    const curveHit = raycaster.intersectObjects(curveLines).find((h) => h.distance <= maxDistance);

    if (curveHit) {
      return { knot: -1, curve: curveHit.object.userData.curve as number, point: curveHit.point.clone() };
    }

    return null;
  };

  const applyHover = (knot: number, curve: number) => {
    if (knot === hoveredKnot && curve === hoveredCurve) {
      return;
    }

    hoveredKnot = knot;
    hoveredCurve = curve;
    const highlightedKnots = new Set<number>();

    if (knot >= 0) {
      highlightedKnots.add(knot);

      if (state.dragMode === 'curve') {
        knotNeighbours[knot]?.forEach((n) => highlightedKnots.add(n));
      }
    } else if (curve >= 0) {
      curveDefs[curve]?.knots.forEach((k) => highlightedKnots.add(k));
    }

    knotMeshes.forEach((mesh, k) => {
      const primary = k === knot;
      const lit = highlightedKnots.has(k);
      mesh.material = lit ? hoveredKnotMaterial : knotMaterial;
      mesh.scale.setScalar(primary ? 1.45 : lit ? 1.2 : 1);
    });

    curveLines.forEach((line, c) => {
      const lit = c === curve || (knot >= 0 && state.dragMode === 'curve' && curveDefs[c]!.knots.includes(knot));
      line.material = lit ? hoveredCurveMaterial : curveMaterial;
    });

    if (activeDrag) {
      renderer.domElement.style.cursor = 'grabbing';
    } else if (state.drawing) {
      renderer.domElement.style.cursor = 'crosshair';
    } else if (knot >= 0 || curve >= 0) {
      renderer.domElement.style.cursor = 'grab';
    } else {
      renderer.domElement.style.cursor = '';
    }
  };

  /** The rest-pose point under the pointer on the body, if any. */
  const restPointUnder = (event: PointerEvent): Vec3 | null => {
    if (!aim(event)) {
      return null;
    }

    const hit = raycaster.intersectObject(curvenetBody.skin)[0];

    if (hit) {
      const local = curvenetBody.group.worldToLocal(hit.point.clone());
      lastHit = [local.x, local.y, local.z];
    }

    return hit ? restPointOf(hit) : null;
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) {
      return;
    }

    pressed = { x: event.clientX, y: event.clientY };

    if (state.drawing) {
      const p = restPointUnder(event);
      stroke = p ? [p] : null;
      strokeShown = p ? [lastHit!] : [];
      return;
    }

    const picked = pickControl(event);

    if (!picked) {
      return;
    }

    const targets: { knot: number; weight: number }[] = [];

    if (picked.knot >= 0) {
      targets.push({ knot: picked.knot, weight: 1 });

      if (state.dragMode === 'curve') {
        for (const n of knotNeighbours[picked.knot] ?? []) {
          targets.push({ knot: n, weight: 0.45 });
        }
      }
    } else if (picked.curve >= 0) {
      const hitPos: Vec3 = [picked.point.x, picked.point.y, picked.point.z];
      const curveKnots = curveDefs[picked.curve]!.knots;

      for (const k of curveKnots) {
        const kp = springs.positions[k] ?? knotFrames[k]?.point ?? [0, 0, 0];
        const d = length(sub(kp, hitPos));
        const weight = state.dragMode === 'curve' ? Math.max(0.3, Math.exp(-((d / 0.65) ** 2))) : Math.exp(-((d / 0.28) ** 2));

        if (weight > 0.1) {
          targets.push({ knot: k, weight });
        }
      }
    }

    if (targets.length === 0) {
      return;
    }

    const viewNormal = new Vector3();
    camera.getWorldDirection(viewNormal).negate();
    const plane = new ThreePlane().setFromNormalAndCoplanarPoint(viewNormal, picked.point);
    const startWorld = new Vector3();
    raycaster.ray.intersectPlane(plane, startWorld);
    activeDrag = { plane, lastWorld: startWorld, targets, hoveredKnot: picked.knot, hoveredCurve: picked.curve };
    orbit.enabled = false;
    renderer.domElement.setPointerCapture(event.pointerId);
    applyHover(picked.knot, picked.curve);
    renderer.domElement.style.cursor = 'grabbing';
  };

  const onPointerMove = (event: PointerEvent) => {
    if (activeDrag) {
      if (!aim(event)) {
        return;
      }

      const nextWorld = new Vector3();

      if (!raycaster.ray.intersectPlane(activeDrag.plane, nextWorld)) {
        return;
      }

      const deltaWorld: Vec3 = [
        nextWorld.x - activeDrag.lastWorld.x,
        nextWorld.y - activeDrag.lastWorld.y,
        nextWorld.z - activeDrag.lastWorld.z
      ];
      activeDrag.lastWorld.copy(nextWorld);

      for (const { knot, weight } of activeDrag.targets) {
        const frame = knotFrames[knot];

        if (!frame) {
          continue;
        }

        const weighted = scale(deltaWorld, weight);
        offsets[knot] = add(offsets[knot]!, transposeTimes(frame.rotation, weighted));
        // Keep the spring responsive under the cursor while dragging.
        const sp = springs.positions[knot];

        if (sp) {
          (sp as number[])[0]! += weighted[0];
          (sp as number[])[1]! += weighted[1];
          (sp as number[])[2]! += weighted[2];
        }
      }

      poseDirty = true;
      return;
    }

    if (stroke) {
      if (stroke.length >= MAX_STROKE) {
        return;
      }

      const p = restPointUnder(event);

      if (p && Math.hypot(...sub(p, stroke[stroke.length - 1]!)) > 0.02) {
        stroke.push(p);
        strokeShown.push(lastHit!);
        drawStroke();
      }

      return;
    }

    if (!state.drawing && !pressed) {
      const picked = pickControl(event);
      applyHover(picked?.knot ?? -1, picked?.curve ?? -1);
    }
  };

  const onPointerUp = (event: PointerEvent) => {
    const wasClick = pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 4;
    pressed = null;

    if (activeDrag) {
      activeDrag = null;
      orbit.enabled = !state.drawing;

      if (renderer.domElement.hasPointerCapture(event.pointerId)) {
        renderer.domElement.releasePointerCapture(event.pointerId);
      }

      const picked = pickControl(event);
      applyHover(picked?.knot ?? -1, picked?.curve ?? -1);
      return;
    }

    if (stroke) {
      const drawn = stroke;
      stroke = null;
      strokeLine.visible = false;

      if (drawn.length > 1) {
        addDrawnCurve(drawn);
      }

      return;
    }

    if (!wasClick || !aim(event)) {
      return;
    }

    const bodyHit = hasCurvenet() ? raycaster.intersectObject(curvenetBody.skin)[0] : undefined;

    if (bodyHit && bodyHit.face) {
      poke(curvenetBody.group.worldToLocal(bodyHit.point.clone()), bodyHit.face.normal);
    }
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
      orbit.enabled = !state.drawing && !activeDrag;
      renderer.domElement.style.cursor = state.drawing ? 'crosshair' : '';
      poseDirty = true;
      curvenetDirty = true;
    },

    /** Puts every dragged knot back where it was. */
    resetKnots() {
      offsets.forEach((o) => o.fill(0));
      poseDirty = true;
      curvenetDirty = true;
    },

    /** Removes the curves the viewer drew. */
    removeDrawn() {
      strokes = [];
      rebuildCurvenet();
    },

    dispose() {
      renderer.setAnimationLoop(null);
      resize.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      orbit.dispose();
      curvenetBody.geometry.dispose();
      lbsBody.geometry.dispose();
      knotGeometry.dispose();
      texture.dispose();
      curveLines.forEach((line) => line.geometry.dispose());
      strokeLine.geometry.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    }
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
      // Pose each knot with the rig, adding the viewer's sculpt and belly
      // push in the knot's local rest frame, then let springs wobble them.
      knotFrames = knots.map((knot, k) => {
        const rest = read(curvenet.net.positions, knot.vertex);
        const sculpted = add(add(rest, offsets[k]!), bellyOffset(knot, rest, state.pose.belly));
        return dualQuaternionSkin(curvenet.skin, knot.vertex, transforms, sculpted);
      });
      springsMoving = springs.step(
        knotFrames.map((f) => f.point),
        dt,
        state.jiggle
      );

      // Reconstruct the full posed body directly via Profile Mover (no DQS on
      // the body mesh itself); only the rigid extremities are pinned boundaries.
      const pinnedPose = pinnedExtremityPose(curvenet, transforms);
      const result = mover.deform(springs.positions, { twoSided: state.twoSided }, pinnedPose);
      solvedPositions = result.positions;
      solveMs = result.milliseconds;

      const welded = assembleDragonFromCurvenet(dragon, curvenet, solvedPositions, transforms, passengerRotations);
      writePositions(curvenetBody, welded);
      curvenetVolume = meshVolume(welded, triangles) / restVolume;
      drawCurvenet(springs.positions);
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
        curves: curveDefs.length,
        drawn: strokes.length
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

  /** Draws each curve straight from the Profile Mover's posed cut vertices, lifted slightly off the skin. */
  function drawCurvenet(knotPositions: readonly Vec3[]) {
    const visible = state.showCurves || state.drawing;

    curveDefs.forEach((curve, c) => {
      const line = curveLines[c]!;
      line.visible = visible;

      if (!visible) {
        return;
      }

      const array = (line.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
      const loop = curve.closed ? [...curve.vertices, curve.vertices[0]!] : curve.vertices;

      loop.forEach((v, i) => {
        const px = solvedPositions[v * 3]!;
        const py = solvedPositions[v * 3 + 1]!;
        const pz = solvedPositions[v * 3 + 2]!;
        const { rotation } = dualQuaternionSkin(curvenet.skin, v, transforms, read(curvenet.net.positions, v));
        const n = curvenet.normals[v]!;
        array[i * 3] = px + (rotation[0]! * n[0] + rotation[1]! * n[1] + rotation[2]! * n[2]) * CURVE_LIFT;
        array[i * 3 + 1] = py + (rotation[3]! * n[0] + rotation[4]! * n[1] + rotation[5]! * n[2]) * CURVE_LIFT;
        array[i * 3 + 2] = pz + (rotation[6]! * n[0] + rotation[7]! * n[1] + rotation[8]! * n[2]) * CURVE_LIFT;
      });

      line.geometry.getAttribute('position').needsUpdate = true;
      line.geometry.computeBoundingSphere();
    });

    knotMeshes.forEach((mesh, k) => {
      mesh.visible = visible;
      const p = knotPositions[k]!;
      mesh.position.set(p[0], p[1], p[2]);
    });
  }

  /** Cuts the curvenet with the drawn strokes, binds the solver, and replaces the drawn curves and knots. */
  function rebuildCurvenet() {
    const previousRest = knots.map((k, i) => ({ pos: read(curvenet.net.positions, k.vertex), offset: offsets[i]! }));
    curvenet = buildDragonCurvenet(dragon, strokes);
    knots = curvenet.knots;
    curveDefs = curvenet.net.curves;
    mover = bindProfileMover(curvenet.net);
    solvedPositions = Float64Array.from(curvenet.net.positions);
    offsets = knots.map((k) => {
      const p = read(curvenet.net.positions, k.vertex);
      const match = previousRest.find((prev) => length(sub(prev.pos, p)) < 1e-4);
      return match ? ([...match.offset] as Vec3) : [0, 0, 0];
    });
    springs = createKnotSprings(knots.map((k) => k.softness));

    // Build knot adjacency along curves for soft curve dragging.
    const adj = Array.from({ length: knots.length }, () => new Set<number>());

    for (const curve of curveDefs) {
      const ks = curve.knots;

      for (let i = 0; i < ks.length; i++) {
        const next = i + 1 < ks.length ? ks[i + 1] : curve.closed ? ks[0] : undefined;

        if (next !== undefined && next !== ks[i]) {
          adj[ks[i]!]!.add(next);
          adj[next]!.add(ks[i]!);
        }
      }
    }

    knotNeighbours = adj.map((s) => [...s]);
    hoveredKnot = -1;
    hoveredCurve = -1;
    activeDrag = null;

    curveLines.forEach((line) => {
      line.geometry.dispose();
      line.removeFromParent();
    });
    knotMeshes.forEach((mesh) => mesh.removeFromParent());

    curveLines = curveDefs.map((curve, c) => {
      const line = new Line(new BufferGeometry(), curveMaterial);
      line.geometry.setAttribute('position', new BufferAttribute(new Float32Array((curve.vertices.length + 1) * 3), 3));
      line.geometry.setDrawRange(0, curve.vertices.length + (curve.closed ? 1 : 0));
      line.userData.curve = c;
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

  /** Adds a drawn stroke (rest-pose points) as a curve along the mesh edges nearest it. */
  function addDrawnCurve(points: Vec3[]) {
    strokes = [...strokes, points];
    rebuildCurvenet();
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
    const array = (strokeLine.geometry.getAttribute('position') as BufferAttribute).array as Float32Array;
    strokeShown.forEach((p, i) => array.set(p, i * 3));
    strokeLine.geometry.setDrawRange(0, strokeShown.length);
    strokeLine.geometry.getAttribute('position').needsUpdate = true;
    strokeLine.geometry.computeBoundingSphere();
    strokeLine.visible = true;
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
  /** `curve` pulls the curve and neighbouring knots smoothly; `knot` moves a single knot for sharp creases. */
  dragMode: 'curve' | 'knot';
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
const CURVE_LIFT = 0.012;

/** Width of the panel over the left of the view, in CSS pixels. */
const PANEL_WIDTH = 350;

/** Frames of the baked animation per second. */
const ANIMATION_FPS = 3;

/** Reach and strength of a poke. */
const POKE_RADIUS = 0.7;
const POKE_SPEED = 5;
