/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pointer routing for a running modeling command (charter #6232, WP2). The
 * viewport's mouse handlers hand the canvas point here while the active tool
 * is `'command'`; this resolves it to a `SnapResult` and feeds the runtime.
 *
 * Resolution, on the session workplane:
 *   1. the cursor: the geometry under it (mapped onto the plane), else the
 *      cursor ray ∩ the plane. A gesture that aims at a region of the plane
 *      (`aimsAtRegion`) always takes the ray ∩ the plane, and does not snap.
 *      So does any pointer with snapping suspended (Alt or the toggle), past
 *      whatever stands in front (#9201), unless the command picks an element
 *      from the point (`aimsAtElement`); see `pointerAim`;
 *   2. the shared solver (`snap-solve.ts`, also the plan's): the command's anchor, chain and typed
 *      locks, Shift (angle step) / Alt (suspend snapping), and — while
 *      snapping is on — the WP3 sources: the mesh source over the renderer's
 *      magnetic pick, and the semantic source over the session storey's
 *      wall axes (endpoints, midpoints, bodies, and lines for extensions);
 *   3. `render` = the solved point on the plane.
 * Moves are coalesced to one resolve per animation frame, using the LATEST
 * cursor position and modifiers of that frame.
 */

import type { SnapResult, SnapSource, Vec2 } from '@/lib/snap/types';
import {
  commandDoubleClick,
  commandPointerDown,
  commandPointerMissed,
  commandPointerMove,
  commandPointerUp,
  commandPressDrag,
  commandPressGrabs,
  getCommandRuntime,
  type CommandRuntimeState,
} from '@/lib/commands/modeling/runtime';
import type { ModelingCommand, Vec3, Workplane } from '@/lib/commands/modeling/types';
import { commandGhostId } from '@/lib/commands/modeling/ghost';
import {
  NO_MODIFIERS, modelSnapSources, pointerAim, solveCommandSnap, type PointerModifiers,
} from '@/lib/commands/modeling/snap-solve';
import { rememberCommandPointer } from '@/lib/commands/modeling/pointer-replay';
import { useViewerStore } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { createMeshSource, type MeshPick } from '@/lib/snap/sources/mesh';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import { cancelMeasureRaycast } from './measureHandlers.js';
import { viaSurfaceHoverReadback, viaSurfaceReadback } from './measureReadback.js';
import { isGeometryHeld } from '@/lib/pick-gating';
import { alignCornerHighlight, screenCornerSnapConfig } from '@/lib/snap/corner-assist';

/** Ghost ids a command preview may use (`ghost.ts` allocates from `commandGhostId`). */
const GHOST_PICK_GUARD = 4;
const latest = new WeakMap<MouseHandlerContext, { x: number; y: number; mods: PointerModifiers; runtime: CommandRuntimeState; stillValid: () => boolean }>();

/**
 * Discard a coalesced preview before a press, release, cancellation or teardown.
 * Only the shared frame cancel: Point mode's trailing hover (`cancelQueuedHover`)
 * belongs to Measure and is not the command tool's to drop.
 */
export function cancelCommandPointer(ctx: MouseHandlerContext): void {
  latest.delete(ctx);
  cancelMeasureRaycast(ctx);
}

/** The cursor ray in render space, from CSS-pixel canvas coordinates. */
function cursorRay(ctx: MouseHandlerContext, x: number, y: number): { origin: Vec3; direction: Vec3 } | null {
  const camera = ctx.renderer.getCamera();
  const canvas = ctx.renderer.getCanvas();
  if (!camera || !canvas) return null;
  // `unprojectToRay` takes drawing-buffer pixels, which differ from CSS by DPR.
  const rect = canvas.getBoundingClientRect();
  const sx = rect.width > 0 ? (x / rect.width) * canvas.width : x;
  const sy = rect.height > 0 ? (y / rect.height) * canvas.height : y;
  const ray = camera.unprojectToRay(sx, sy, canvas.width, canvas.height);
  if (!ray) return null;
  return { origin: [ray.origin.x, ray.origin.y, ray.origin.z], direction: [ray.direction.x, ray.direction.y, ray.direction.z] };
}

function onPlane(ctx: MouseHandlerContext, plane: Workplane, x: number, y: number): Vec2 | null {
  const ray = cursorRay(ctx, x, y);
  return ray ? plane.intersectRay(ray)?.local ?? null : null;
}

// The idle corner grid keys visibility by set identity. Reuse the combined mask
// while the host visibility and the command's few extra exclusions are unchanged.
const commandMasks = new WeakMap<MouseHandlerContext, {
  members: number[]; extra: number[]; hidden: Set<number>;
}>();

/** Pick options that never hit the command's own ghost preview. */
function pickOptions(ctx: MouseHandlerContext, command: ModelingCommand, spaces: readonly number[] = []) {
  const options = ctx.getPickOptions();
  const excluded = command.pickExclusions?.(getCommandRuntime().gesture) ?? [];
  if (!command.ghost && !excluded.length && !spaces.length) return options;
  const state = useViewerStore.getState();
  const extra = excluded.map(ref => toGlobalIdFromModels(state.models, ref.modelId, ref.expressId));
  extra.push(...spaces);
  if (command.ghost) {
    const first = commandGhostId(state);
    for (let i = 0; i < GHOST_PICK_GUARD; i++) extra.push(first + i);
  }
  const cached = commandMasks.get(ctx);
  if (cached && cached.members.length === options.hiddenIds.size
    && cached.members.every(id => options.hiddenIds.has(id))
    && cached.extra.length === extra.length && extra.every((id, i) => id === cached.extra[i])) {
    return { ...options, hiddenIds: cached.hidden };
  }
  const hiddenIds = new Set(options.hiddenIds);
  for (const id of extra) hiddenIds.add(id);
  commandMasks.set(ctx, { members: [...options.hiddenIds], extra, hidden: hiddenIds });
  return { ...options, hiddenIds };
}

// Keep recently rejected volumes in the initial mask, so successive moves observe
// the same grid. Recheck their types: a model replacement or retype can reuse an ID.
const MAX_SPACE_ATTEMPTS = 16;
const retrySpaces = new WeakMap<MouseHandlerContext, readonly number[]>();
function isConstructionSpace(id: number): boolean {
  const state = useViewerStore.getState();
  const ref = state.resolveGlobalIdFromModels(id);
  if (!ref) return false;
  const view = state.mutationViews.get(ref.modelId);
  const type = view?.getEntityTypeMutation(ref.expressId)?.newType ?? view?.getNewEntity(ref.expressId)?.type
    ?? state.models.get(ref.modelId)?.ifcDataStore?.entities.getTypeName(ref.expressId);
  return type?.toUpperCase() === 'IFCSPACE';
}

/** The renderer's magnetic pick at the cursor, given the held edge lock. */
function magneticPick(ctx: MouseHandlerContext, command: ModelingCommand, x: number, y: number): MeshPick | null {
  const lock = ctx.edgeLockStateRef.current;
  const construction = command.id.endsWith('.place') && command.aimsAtElement?.(getCommandRuntime().gesture) !== true;
  const spaces = construction ? (retrySpaces.get(ctx) ?? []).filter(isConstructionSpace) : [];
  let options = pickOptions(ctx, command, spaces);
  // Spatial volumes may extend through the next floor. They are not physical
  // construction references. Bound retries even if a renderer ignores exclusions.
  for (let attempt = 0; attempt < MAX_SPACE_ATTEMPTS; attempt++) {
    const pick = ctx.renderer.raycastSceneMagnetic(x, y, {
      edge: lock.edge, meshExpressId: lock.meshExpressId, lockStrength: lock.lockStrength,
    }, { ...options, snapOptions: { snapToVertices: true, snapToEdges: true, snapToFaces: true, screenSnapRadius: 40, screenCornerSnap: screenCornerSnapConfig(false) } }) as MeshPick;
    if (!pick || !construction) return pick;
    const id = pick.snapTarget?.expressId ?? pick.intersection?.expressId;
    if (id === undefined || !isConstructionSpace(id)) return pick;
    if (options.hiddenIds.has(id)) break;
    spaces.push(id);
    retrySpaces.set(ctx, spaces.slice(-MAX_SPACE_ATTEMPTS));
    options = pickOptions(ctx, command, spaces);
  }
  return { snapTarget: null, intersection: null, edgeLock: { shouldLock: false, shouldRelease: true, edge: null, meshExpressId: null, edgeT: 0, isCorner: false, cornerValence: 0 } };
}

function resolveCommandSnap(
  ctx: MouseHandlerContext,
  runtime: CommandRuntimeState,
  x: number,
  y: number,
  mods: PointerModifiers = NO_MODIFIERS,
): SnapResult | null {
  const { command, ctx: commandCtx } = runtime;
  if (!command || !commandCtx) return null;
  const plane = commandCtx.workplane;
  if (!plane) {
    ctx.renderer.cornerMarkers?.set(null);
    const hit = ctx.renderer.raycastScene(x, y, pickOptions(ctx, command))?.intersection;
    if (!hit) return null;
    return { local: [hit.point.x, -hit.point.z], render: [hit.point.x, hit.point.y, hit.point.z], winner: null, guides: [], locked: false };
  }
  const aim = pointerAim(command, runtime.gesture, plane, ctx.snapEnabledRef.current, mods.altKey);
  const pick = aim === 'snap' ? magneticPick(ctx, command, x, y) : null;
  if (!pick) ctx.renderer.cornerMarkers?.set(null);
  const section = plane.spec.kind === 'section';
  const hit = pick ? pick.intersection : aim === 'surface' && !section ? ctx.renderer.raycastScene(x, y, pickOptions(ctx, command))?.intersection : null;
  const toLocal = (p: { x: number; y: number; z: number }) => {
    const l = plane.renderToLocal([p.x, p.y, p.z]);
    return { local: [l[0], l[1]] as Vec2, elevation: l[2] };
  };
  const cursor = section || !hit ? onPlane(ctx, plane, x, y) : toLocal(hit.point).local;
  if (!cursor) {
    ctx.renderer.cornerMarkers?.set(null);
    ctx.setSnapTarget(null);
    return null;
  }
  const beside = onPlane(ctx, plane, x + 1, y);
  const here = onPlane(ctx, plane, x, y);
  const metresPerPixel = here && beside ? Math.hypot(beside[0] - here[0], beside[1] - here[1]) : 0;
  const sources: SnapSource[] = pick ? [
    createMeshSource({
      pick: () => pick,
      lock: { get: () => ctx.edgeLockStateRef.current, set: ctx.setEdgeLock, clear: ctx.clearEdgeLock },
      toLocal,
      entityOf: (id) => useViewerStore.getState().resolveGlobalIdFromModels(id),
      suppressSurfacePoints: command.id.endsWith('.place') && command.aimsAtElement?.(runtime.gesture) !== true,
    }),
  ] : [];
  if (aim === 'snap' && plane.spec.kind !== 'section') sources.push(...modelSnapSources(commandCtx.modelId));
  ctx.setSnapTarget(pick?.snapTarget ?? null);
  const pointed = hit && !section ? useViewerStore.getState().resolveGlobalIdFromModels(hit.expressId) : null;
  const solved = solveCommandSnap(runtime, plane, { cursor, metresPerPixel, sources, mods, aim, pointed });
  if (solved && pointed && hit?.normal) {
    const { point: p, normal: n } = hit;
    const end = toLocal({ x: p.x + n.x, y: p.y + n.y, z: p.z + n.z }).local;
    solved.faceNormal = [end[0] - cursor[0], end[1] - cursor[1]];
  }
  alignCornerHighlight(ctx.renderer, solved?.render);
  return solved;
}

/** A press or a release lands where it is: a preview still queued for this frame is dropped first. */
function pressSnap(ctx: MouseHandlerContext, runtime: CommandRuntimeState, x: number, y: number, mods: PointerModifiers): SnapResult | null {
  cancelCommandPointer(ctx);
  return resolveCommandSnap(ctx, runtime, x, y, mods);
}

/**
 * A touch press at the point it landed (#9092): `drag` presses there when the
 * press grabs something (`commandPressDrag`), else only asks whether it would
 * (`commandPressGrabs`). True when it grabs.
 */
export function routeCommandPressDrag(ctx: MouseHandlerContext, x: number, y: number, mods: PointerModifiers, drag: boolean): boolean {
  const runtime = getCommandRuntime();
  if (!runtime.command?.pressDrags || !runtime.ctx) return false;
  if (isGeometryHeld(useViewerStore.getState())) return false;
  const snap = pressSnap(ctx, runtime, x, y, mods);
  return snap !== null && (drag ? commandPressDrag : commandPressGrabs)(snap);
}

function commandNeedsMeshRaycast(ctx: MouseHandlerContext, runtime: CommandRuntimeState, mods: PointerModifiers): boolean {
  const { command, ctx: commandCtx } = runtime;
  if (!command || !commandCtx) return false;
  const plane = commandCtx.workplane;
  if (!plane) return true;
  const aim = pointerAim(command, runtime.gesture, plane, ctx.snapEnabledRef.current, mods.altKey);
  return aim === 'snap' || (aim === 'surface' && plane.spec.kind !== 'section');
}

/** True when a command is running and took the event. */
export function routeCommandPointer(
  ctx: MouseHandlerContext,
  kind: 'move' | 'down' | 'up',
  x: number,
  y: number,
  mods: PointerModifiers = NO_MODIFIERS,
  stillValid: () => boolean = () => true,
): boolean {
  const runtime = getCommandRuntime();
  if (!runtime.command || !runtime.ctx) return false;
  // The click path queues the command's discrete placement after release. Do
  // not let press/move plumbing raycast partial geometry or report a miss.
  if (isGeometryHeld(useViewerStore.getState())) return true;
  const savedMods: PointerModifiers = { shiftKey: mods.shiftKey, altKey: mods.altKey, detail: mods.detail };
  rememberCommandPointer((keys) => { routeCommandPointer(ctx, 'move', x, y, keys); }, savedMods);
  if (kind !== 'move') {
    cancelCommandPointer(ctx);
    const dispatchPress = () => {
      const current = getCommandRuntime();
      if (!stillValid() || current.command !== runtime.command || current.ctx !== runtime.ctx || isGeometryHeld(useViewerStore.getState())) return;
      const snap = resolveCommandSnap(ctx, current, x, y, savedMods);
      if (snap) (kind === 'up' ? commandPointerUp : (savedMods.detail ?? 1) >= 2 ? commandDoubleClick : commandPointerDown)(snap);
      else commandPointerMissed();
    };
    if (commandNeedsMeshRaycast(ctx, runtime, savedMods) && viaSurfaceReadback(
      { renderer: ctx.renderer, canvas: ctx.canvas, visibility: () => ctx.getPickOptions() },
      x, y,
      () => {
        const current = getCommandRuntime();
        return stillValid() && ctx.activeToolRef.current === 'command' && current.command === runtime.command && current.ctx === runtime.ctx && !isGeometryHeld(useViewerStore.getState());
      },
      dispatchPress,
    )) return true;
    dispatchPress();
    return true;
  }
  latest.set(ctx, { x, y, mods: savedMods, runtime, stillValid });
  if (ctx.measureRaycastPendingRef.current) return true;
  ctx.measureRaycastPendingRef.current = true;
  ctx.measureRaycastFrameRef.current = requestAnimationFrame(() => {
    ctx.measureRaycastPendingRef.current = false;
    ctx.measureRaycastFrameRef.current = null;
    const at = latest.get(ctx);
    latest.delete(ctx);
    if (!at || !at.stillValid() || isGeometryHeld(useViewerStore.getState())) return;
    const current = getCommandRuntime();
    if (current.command !== at.runtime.command || current.ctx !== at.runtime.ctx) return;
    const dispatchMove = () => {
      const live = getCommandRuntime();
      if (!at.stillValid() || live.command !== at.runtime.command || live.ctx !== at.runtime.ctx || isGeometryHeld(useViewerStore.getState())) return;
      const snap = resolveCommandSnap(ctx, live, at.x, at.y, at.mods);
      if (snap) commandPointerMove(snap);
      else commandPointerMissed();
    };
    if (commandNeedsMeshRaycast(ctx, current, at.mods) && viaSurfaceHoverReadback(
      { renderer: ctx.renderer, canvas: ctx.canvas, visibility: () => ctx.getPickOptions() },
      at.x, at.y,
      () => {
        const live = getCommandRuntime();
        return at.stillValid() && ctx.activeToolRef.current === 'command' && live.command === at.runtime.command && live.ctx === at.runtime.ctx && !isGeometryHeld(useViewerStore.getState());
      },
      dispatchMove,
      () => { ctx.renderer.cornerMarkers?.set(null); ctx.setSnapTarget(null); },
    )) return;
    dispatchMove();
  });
  return true;
}
