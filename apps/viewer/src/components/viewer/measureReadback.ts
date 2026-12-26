/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The eager half of measure readback (#10264, #10880), kept minimal: the entry
 * chunk carries only this. A resident scene answers at once and loads nothing;
 * a released one loads `measureReadbackGate`, which owns every read and its
 * lifetimes. Every call `.then`s the same import, so calls (cancels included)
 * still run in the order they were made.
 */

import { useViewerStore } from '@/store';
import { sceneNeedsMeasureReadback } from '@/lib/geometry-backing/scene-released';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';

export type ReadbackKind = 'hover' | 'drag' | 'place' | 'finish';
type Gate = typeof import('./measureReadbackGate.js');
let gate: Promise<Gate> | undefined;
let acting = false;
let importGate: () => Promise<Gate> = () => import('./measureReadbackGate.js');
/** TEST ONLY: replace how the gate chunk loads (e.g. one that fails); `null` restores it and forgets the loaded one. */
export function setMeasureReadbackGateLoaderForTest(loader: (() => Promise<Gate>) | null): void {
  importGate = loader ?? (() => import('./measureReadbackGate.js'));
  gate = undefined;
}

/**
 * The gate chunk, loaded once. A failed load is forgotten, so the next measure action retries it instead of
 * every later action awaiting the same rejected import (measuring would otherwise stop until a reload).
 */
function loadGate(): Promise<Gate> {
  gate ??= importGate().catch((error: unknown) => { gate = undefined; throw error; });
  return gate;
}

/**
 * A released scene routes `act` through the gate and returns true; a resident one (or the gate acting on a
 * read it finished) returns false: act now. The scope a placement is dropped by is captured here, now.
 */
export function viaReadback(ctx: MouseHandlerContext, kind: ReadbackKind, act: () => void, x = 0, y = 0): boolean {
  const sceneRead = storedSceneRead();
  if (acting || (!sceneRead && !sceneNeedsMeasureReadback(ctx.renderer))) return false;
  // A placement's (x, y) names a surface only under the view and the visibility it was clicked in: keep both.
  const place = kind === 'place';
  const scope = { tool: ctx.activeToolRef.current, gesture: useViewerStore.getState().measureGestureEpoch,
    view: place ? viewOf(ctx) : undefined, shown: place ? shownOf(ctx) : undefined, sceneRead };
  // A gate that fails to load acts on nothing (a released scene cannot raycast without its readback) and says so.
  void loadGate().then(
    (loaded) => loaded.route(ctx, kind, act, x, y, scope, actNow, useViewerStore.getState, () => viewOf(ctx), () => shownOf(ctx)),
    (error: unknown) => console.error('[Measure] Geometry readback did not load; the action was not run', error),
  );
  return true;
}

/**
 * What a pixel names a surface under: the view-projection matrix (a copy) plus the renderer's pick-geometry
 * revision (a renderer-side model move, setModelTranslation/Rotation, bumps it with no store change) and its
 * pick-clip revision (a section cut that changes exposes other surfaces at the same pixel), and the canvas's CSS
 * size (a proportional resize keeps the matrix but moves the ray a CSS pixel names; a drawing-buffer-only
 * resize, as in Point mode, changes nothing here). Undefined when the renderer has no camera to ask.
 */
export function viewOf(ctx: Pick<MouseHandlerContext, 'renderer'> & { canvas?: MouseHandlerContext['canvas'] }): readonly number[] | undefined {
  const renderer = ctx.renderer as {
    getCamera?: () => { getViewProjMatrix?: () => { m: ArrayLike<number> } };
    getPickGeometryRevision?: () => number;
    getPickClipRevision?: () => number;
  };
  const m = renderer.getCamera?.()?.getViewProjMatrix?.().m;
  if (!m) return undefined;
  const revisions = [renderer.getPickGeometryRevision?.(), renderer.getPickClipRevision?.()]
    .filter((revision): revision is number => revision !== undefined);
  const canvas = ctx.canvas as { clientWidth?: number; clientHeight?: number } | undefined;
  return [...Array.from(m), ...revisions, canvas?.clientWidth ?? 0, canvas?.clientHeight ?? 0];
}

/**
 * The hide and isolate sets a pick is made under (the store replaces them on every change, so their identities
 * say whether what is shown at a pixel can have changed), plus Snap, which changes what the pick returns.
 * With `viewOf` this is the same staleness key Point mode uses (`sameMeasureCameraPose`).
 */
export function shownOf(ctx: MouseHandlerContext): readonly [unknown, unknown, unknown] {
  return [ctx.hiddenEntitiesRef.current, ctx.isolatedEntitiesRef.current, ctx.snapEnabledRef.current];
}

/** The gate acting on a finished read: a handler re-entered from here runs its resident path. */
export function actNow(act: () => void): void {
  acting = true;
  try { act(); } finally { acting = false; }
}

/** A press, release or preview cancel. Nothing is pending unless the gate was ever loaded. */
export function cancelMeasureReadbacks(): void {
  // A gate that failed to load has nothing pending.
  void gate?.then((loaded) => loaded.invalidatePendingMeasureReadbacks(), () => undefined);
}

export interface SurfaceReadbackHost {
  renderer: MouseHandlerContext['renderer'];
  canvas?: MouseHandlerContext['canvas'];
  visibility: () => { hiddenIds?: ReadonlySet<number>; isolatedIds?: ReadonlySet<number> | null };
}

/** Non-Measure CPU raycast action routed on demand through the shared lazy readback gate. */
export function viaSurfaceReadback(
  host: SurfaceReadbackHost, x: number, y: number, stillValid: () => boolean, act: () => void, skipped?: () => void,
): boolean {
  const sceneRead = storedSceneRead();
  if (acting || (!sceneRead && !sceneNeedsMeasureReadback(host.renderer))) return false;
  const view = viewOf(host), initial = host.visibility();
  void loadGate().then(
    (g) => g.routeSurface(host, x, y, initial, view, () => viewOf(host), () => actNow(act), stillValid, skipped, sceneRead),
    (e: unknown) => { console.error('[Readback] Geometry readback did not load', e); skipped?.(); },
  );
  return true;
}

/** Non-Measure CPU raycast hover preview routed through the shared lazy readback gate. */
export function viaSurfaceHoverReadback(
  host: SurfaceReadbackHost, x: number, y: number, stillValid: () => boolean, run: () => void, clear: () => void,
): boolean {
  const sceneRead = storedSceneRead();
  if (acting || (!sceneRead && !sceneNeedsMeasureReadback(host.renderer))) return false;
  void loadGate().then(
    (g) => g.hoverWithReadback(host.renderer, x, y, host.visibility(), () => actNow(run), stillValid, clear, sceneRead),
    (e: unknown) => { console.error('[Readback] Geometry readback did not load', e); clear(); },
  );
  return true;
}

/** Run `act` after queued surface readbacks on a reopened/released scene; false on resident scenes. */
export function afterSurfaceReadbacks(
  renderer: MouseHandlerContext['renderer'], stillValid: () => boolean, act: () => void,
): boolean {
  const sceneRead = storedSceneRead();
  if (acting || (!sceneRead && !sceneNeedsMeasureReadback(renderer))) return false;
  void loadGate().then(
    (g) => g.afterPlacements(renderer, () => actNow(act), stillValid, sceneRead),
    (e: unknown) => console.error('[Readback] Geometry readback did not load', e),
  );
  return true;
}
