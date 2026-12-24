/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Walk mode in the viewport: owns a {@link WalkSession} for as long as the
 * Walk tool is active, steps it every animation frame from the held keys, and
 * writes the eye back to the camera.
 *
 * The camera stays the source of truth for where the user LOOKS (mouse look
 * edits its target); the session is the source of truth for where they
 * STAND. Anything else that moves the camera (zoom, a preset view, framing a
 * selection) is treated as a teleport: the walker is set down again from the
 * new eye, outside if that eye is outside the building (#12224).
 */

import type { Renderer, SceneContents } from '@ifc-lite/renderer';
import { resolve as t } from '@/i18n/registry';
import { assertBoundInPlace, ModelShapesChangedError, ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { WalkCollisionWorld, type WalkGeometrySource } from './walkCollisionWorld.js';
import { prefetchAround } from './walkPrefetch.js';
import { NO_INPUT, WalkSession, type Vec3, type WalkInput, type WalkSpawn } from './walkSession.js';
import { WALK_STAND_EYE } from './walkCharacter.js';
import { walkStatusStore } from './walkStatusStore.js';
import type { WalkStart } from './walkStart.js';
import { combinedWalkSource, hasStoredWalkModels, loadStoredWalkMeshes, storedWalkSignature, type LoadedStoredWalk } from './walkStoredSource.js';
import { flySpeedStore } from '../flySpeedStore.js';
import { flyHeading } from '../flyNavigation.js';

/** Prefetch budget per frame, in ms: a sliver of a 60 Hz frame. */
const PREFETCH_MS = 2;
/** The scene is re-checked for added/removed geometry this often (frames). */
const SCENE_CHECK_FRAMES = 30;
/** Never rebuild the entity index more often than this while a model streams in. */
const MIN_REBUILD_MS = 2000;
/** Camera moves larger than this between frames were not ours: re-spawn. */
const EXTERNAL_MOVE = 0.02;

export interface WalkController {
  setKey(key: string, down: boolean): void;
  queueJump(): void;
  togglePhysics(): void;
  dispose(): void;
}

/** The scene's resident geometry, flat and instanced, as the collision world reads it. */
export function sceneWalkSource(scene: SceneContents, entityType?: (id: number) => string | undefined): WalkGeometrySource {
  return {
    entityIds: () => scene.getAllMeshDataExpressIds(),
    entityType,
    bounds: (id) => {
      // An entity can have flat pieces AND instanced occurrences: cover both.
      const flat = scene.getEntityBoundingBox(id);
      const instanced = scene.isInstancedEntity(id) ? scene.getInstancedEntityBounds(id) : null;
      if (!flat || !instanced) return flat ?? instanced;
      return {
        min: { x: Math.min(flat.min.x, instanced.min.x), y: Math.min(flat.min.y, instanced.min.y), z: Math.min(flat.min.z, instanced.min.z) },
        max: { x: Math.max(flat.max.x, instanced.max.x), y: Math.max(flat.max.y, instanced.max.y), z: Math.max(flat.max.z, instanced.max.z) },
      };
    },
    pieces: (id) => {
      const flat = scene.getMeshDataPieces(id);
      if (!scene.isInstancedEntity(id)) return flat;
      const instanced = scene.getInstancedMeshDataPieces(id);
      return flat && instanced ? [...flat, ...instanced] : flat ?? instanced;
    },
  };
}

/**
 * Changes when geometry is added, removed or edited: mesh counts catch a model
 * streaming in or unloading, `editVersion` catches a moved or reshaped element
 * (which keeps every count and would otherwise leave stale collision bounds).
 */
const sceneSignature = (scene: SceneContents, editVersion: number): string =>
  `${scene.getBatchedMeshes().length}:${scene.getMeshes().length}:${scene.getInstancedEntityCount()}:${editVersion}`;

export function createWalkController(
  renderer: Renderer,
  collidable: (id: number) => boolean,
  editVersion: () => number,
  entityType?: (id: number) => string | undefined,
  /** A spot picked on the model to start at, instead of the current view. */
  start?: WalkStart,
): WalkController {
  const camera = renderer.getCamera();
  const scene = renderer.getScene();
  const keys = new Set<string>();
  let world: WalkCollisionWorld | null = null;
  let session: WalkSession | null = null;
  let pendingJump = false;
  let pendingPhysicsToggle = false;
  let signature = '';
  let lastStoredSig = '';
  let inFlightStoredSig = '';
  let storedData: LoadedStoredWalk | null = null;
  let storedLoadSeq = 0;
  let storedLoading = false;
  let storedLoadFailed = false;
  let hasSpawned = false;
  let builtAt = -Infinity;
  let lastEye: Vec3 | null = null;
  let lastSpawn: { outcome: WalkSpawn | 'float'; eye: Vec3; look: Vec3 } | null = null;
  /** While someone else moves the camera: where it was last frame. */
  let movingFrom: Vec3 | null = null;
  let lastTime = performance.now();
  let frame = 0;
  let raf = 0;
  let disposed = false;

  const look = (): Vec3 => {
    const p = camera.getPosition();
    const t = camera.getTarget();
    return { x: t.x - p.x, y: t.y - p.y, z: t.z - p.z };
  };

  /** Set the walker down from the camera's current eye, levelling the view. */
  const spawn = (): void => {
    if (!session) return;
    const eye = camera.getPosition();
    const dir = look();
    if (!session.physics) {
      // Floating: go where the camera went, no floor search, view untouched.
      session.resume(eye.x, eye.y - WALK_STAND_EYE, eye.z);
      lastSpawn = { outcome: 'float', eye: { ...eye }, look: dir };
      lastEye = { ...eye };
      return;
    }
    lastSpawn = { outcome: session.spawn(eye, dir), eye: { ...eye }, look: dir };
    standLevel(session, dir);
  };

  /** Stand at a spot picked on the model, facing the way the pick looked. */
  const spawnPlaced = (placed: WalkStart): void => {
    if (!session) return;
    const outcome = session.spawnAt(placed.point, placed.normal);
    standLevel(session, placed.look);
    lastSpawn = { outcome, eye: { ...camera.getPosition() }, look: placed.look };
  };

  /** Put the eye where the walker stands, looking level along `dir`'s heading. */
  const standLevel = (session: WalkSession, dir: Vec3): void => {
    // Straight down from a top preset (#9501) the heading is the screen's up,
    // and the levelled view needs world Y up again.
    const { x: hx, z: hz } = flyHeading(dir, camera.getUp());
    camera.setUp(0, 1, 0);
    const distance = Math.min(20, Math.max(2, Math.hypot(dir.x, dir.y, dir.z)));
    lastEye = null;
    apply(session.frame(0, NO_INPUT, dir), { x: hx * distance, y: 0, z: hz * distance });
  };

  const currentSignature = (): string => `${sceneSignature(scene, editVersion())}|${storedWalkSignature()}`;

  const build = (): void => {
    const startMs = performance.now();
    const base = sceneWalkSource(scene, entityType);
    const source = storedData ? combinedWalkSource(base, storedData) : base;
    world = new WalkCollisionWorld(source, { collidable });
    const previous = session;
    session = new WalkSession(world);
    if (previous) {
      // A re-index keeps the walker where it stands (and the view as it is).
      session.physics = previous.physics;
      const c = previous.character;
      session.resume(c.feetX, c.feetY, c.feetZ, c.crouching);
    }
    signature = currentSignature();
    lastStoredSig = storedWalkSignature();
    builtAt = performance.now();
    console.log(`[Walk] indexed ${world.stats.entities} entities in ${(builtAt - startMs).toFixed(1)} ms`);
  };

  const finishInitialSpawn = (): void => {
    if (start) spawnPlaced(start);
    else spawn();
    if (session && pendingPhysicsToggle) {
      pendingPhysicsToggle = false;
      session.physics = false;
      walkStatusStore.set({ physics: false });
    }
    if (session && pendingJump) {
      pendingJump = false;
      session.queueJump();
    }
  };

  const startStoredLoad = (retries = 1): void => {
    const seq = ++storedLoadSeq;
    const targetSig = currentSignature();
    const targetStoredSig = storedWalkSignature();
    inFlightStoredSig = targetStoredSig;
    storedLoading = true;
    storedLoadFailed = false;
    walkStatusStore.set({ loading: true, error: null });
    void loadStoredWalkMeshes(scene).then((loaded) => {
      if (disposed || seq !== storedLoadSeq) return;
      if (loaded) assertBoundInPlace(loaded.bound);
      storedLoading = false;
      storedData = loaded;
      walkStatusStore.set({ loading: false, error: null });
      build();
      if (!hasSpawned) {
        hasSpawned = true;
        finishInitialSpawn();
      }
    }).catch((error: unknown) => {
      if (disposed || seq !== storedLoadSeq) return;
      if (error instanceof ModelShapesChangedError && retries > 0) {
        startStoredLoad(retries - 1);
        return;
      }
      storedLoading = false;
      storedLoadFailed = true;
      storedData = null;
      world = null;
      session = null;
      signature = targetSig;
      lastStoredSig = targetStoredSig;
      const message = error instanceof ModelShapesUnreadableError
        ? error.message
        : t('sheetsPdf.pdfView.releasedUnavailable');
      if (!(error instanceof ModelShapesUnreadableError)) {
        console.error('[Walk] Stored geometry could not be read back', error);
      }
      walkStatusStore.set({ loading: false, error: message });
    });
  };

  /** Move the camera to the eye, keeping the look direction (or using `dir`). */
  const apply = (eye: Vec3, dir: Vec3 = look()): void => {
    if (lastEye && Math.abs(eye.x - lastEye.x) + Math.abs(eye.y - lastEye.y) + Math.abs(eye.z - lastEye.z) < 1e-6) return;
    camera.setPosition(eye.x, eye.y, eye.z);
    camera.setTarget(eye.x + dir.x, eye.y + dir.y, eye.z + dir.z);
    lastEye = { ...eye };
    renderer.requestRender();
  };

  const input = (): WalkInput => ({
    forward: (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0),
    right: (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0),
    run: keys.has('shift'),
    jump: keys.has(' '),
    crouch: keys.has('z') || keys.has('c'),
  });

  const tick = (now: number): void => {
    if (disposed) return;
    raf = requestAnimationFrame(tick);
    const elapsed = Math.min(0.1, (now - lastTime) / 1000);
    lastTime = now;
    frame++;

    // A right-button flight owns the camera (#4868): stand down entirely (no
    // spawn, no re-index), and set the walker down wherever the flight ends
    // (the external-move check below).
    if (flySpeedStore.get().active) return;

    const storedSig = storedWalkSignature();
    if (!world) {
      if (hasStoredWalkModels()) {
        if (!storedLoading && (!storedLoadFailed || storedSig !== lastStoredSig || currentSignature() !== signature)) {
          startStoredLoad();
        }
        return;
      }
      storedData = null;
      storedLoadFailed = false;
      walkStatusStore.set({ loading: false, error: null });
      build();
      // `world` stays set until dispose, so this branch runs once.
      hasSpawned = true;
      finishInitialSpawn();
    } else if (storedSig !== lastStoredSig) {
      if (hasStoredWalkModels()) {
        if (!storedLoading || storedSig !== inFlightStoredSig) startStoredLoad();
        return;
      }
      storedData = null;
      storedLoadFailed = false;
      walkStatusStore.set({ loading: false, error: null });
      build();
    } else if (frame % SCENE_CHECK_FRAMES === 0 && now - builtAt > MIN_REBUILD_MS && currentSignature() !== signature) {
      // Geometry was added, removed or edited: re-index in place.
      if (hasStoredWalkModels()) {
        if (!storedLoading) startStoredLoad();
        return;
      }
      build();
    }
    if (!session || !world) return;

    const eye = camera.getPosition();
    if (lastEye && Math.hypot(eye.x - lastEye.x, eye.y - lastEye.y, eye.z - lastEye.z) > EXTERNAL_MOVE) {
      // Someone else moved the camera: a zoom, a preset view, a framing tween,
      // leftover inertia. Wait until it holds still for a frame, then set the
      // walker down there once (not once per frame of a tween).
      const settled = movingFrom !== null
        && Math.hypot(eye.x - movingFrom.x, eye.y - movingFrom.y, eye.z - movingFrom.z) < 1e-4;
      movingFrom = { ...eye };
      if (!settled) return;
      movingFrom = null;
      spawn();
    }

    const current = input();
    if (!session.moves(current) && session.isSettled() && lastEye) return;
    apply(session.frame(elapsed, current, look(), camera.getUp()));
    prefetchAround(world, session.character, PREFETCH_MS);
    walkStatusStore.set({ crouching: session.character.crouching });
  };

  // Orbit/zoom inertia from before walk mode would otherwise read as a camera move.
  camera.stopInertia();
  const clearKeys = (): void => keys.clear();
  window.addEventListener('blur', clearKeys);
  // Read-only evidence for browser E2E, beside the viewport's `__ifc_lite_*` hooks.
  const host = globalThis as Record<string, unknown>;
  host.__ifc_lite_walk__ = () => {
    const c = session?.character;
    const status = walkStatusStore.get();
    return {
      eye: camera.getPosition(),
      feet: c ? { x: c.feetX, y: c.feetY, z: c.feetZ } : null,
      grounded: c?.grounded ?? false,
      physics: session?.physics ?? true,
      loading: status.loading,
      error: status.error,
      world: world ? { ...world.stats, bounds: world.bounds } : null,
      spawn: lastSpawn,
    };
  };
  walkStatusStore.set({ active: true, physics: true, crouching: false, loading: hasStoredWalkModels(), error: null });
  raf = requestAnimationFrame(tick);

  return {
    setKey(key, down) {
      if (down) keys.add(key); else keys.delete(key);
    },
    queueJump() {
      if (session) session.queueJump();
      else pendingJump = true;
    },
    togglePhysics() {
      if (!session) {
        pendingPhysicsToggle = !pendingPhysicsToggle;
        walkStatusStore.set({ physics: !pendingPhysicsToggle });
        return;
      }
      session.physics = !session.physics;
      // Re-landing from a float puts the walker on whatever is below.
      if (session.physics) spawn();
      walkStatusStore.set({ physics: session.physics });
    },
    dispose() {
      disposed = true;
      storedLoadSeq++;
      storedLoading = false;
      storedLoadFailed = false;
      storedData = null;
      cancelAnimationFrame(raf);
      window.removeEventListener('blur', clearKeys);
      delete host.__ifc_lite_walk__;
      keys.clear();
      world = null;
      session = null;
      walkStatusStore.set({ active: false, crouching: false, loading: false, error: null });
    },
  };
}
