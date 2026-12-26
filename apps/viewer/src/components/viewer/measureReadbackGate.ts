/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Readback for measure actions over released CPU geometry (#10264). A released
 * scene answers a raycast only from pieces read back for that exact point, so a
 * drag, polyline, radius or angle point that no hover prepared reads its own
 * point back first, then acts. Resident scenes act synchronously, as before.
 *
 * - Reads run one after another, so actions land in the order they were asked.
 * - Two lifetimes. A preview (hover, drag) is fenced by `invalidatePendingMeasureReadbacks`
 *   (any press, release or cancel of the preview frame). A placement (a polyline, radius or angle
 *   point) is a user action: a later press never drops it; only its own `stillValid` (a gesture
 *   reset: Esc, a mode or tool switch, a model reposition) does.
 * - An action runs only on `fed` or `no-hit`. A `cancelled` read (a newer read
 *   took the feeder) is retried (a placement up to 8 times); an `unavailable` one (an unbacked front
 *   surface, an instanced occurrence) never acts: a raycast past it could
 *   measure or snap to whatever is behind, a point cloud included.
 */

import type { Renderer } from '@ifc-lite/renderer';
import { sceneNeedsMeasureReadback } from '@/lib/geometry-backing/scene-released';
import type { MouseHandlerContext } from './mouseHandlerTypes.js';
import type { ReadbackKind } from './measureReadback.js';

type Visibility = { hiddenIds?: ReadonlySet<number>; isolatedIds?: ReadonlySet<number> | null };
type Feed = (renderer: Renderer, x: number, y: number, visibility: Visibility) => Promise<string>;
type ReadbackModule = typeof import('@/lib/geometry-backing/readback-measure');
let readbackModule: ReadbackModule | undefined;
const realFeed: Feed = async (...args) => {
  readbackModule ??= await import('@/lib/geometry-backing/readback-measure');
  return readbackModule.feedReadbackAt(...args);
};
let feed: Feed = realFeed;
/** TEST ONLY: drive the gate's read step; `null` restores the real feeder. */
export function setMeasureReadbackFeedForTest(next: Feed | null): void { feed = next ?? realFeed; }

/** Synchronously verify that a resolved feed outcome has not been cleared before acting. */
function stillCurrent(renderer: Renderer, outcome: string): boolean {
  if (feed !== realFeed) return true;
  if (outcome === 'fed' || outcome === 'resident') {
    return readbackModule?.readbackStillCurrent(renderer, outcome) === true;
  }
  return true;
}

const PLACEMENT_RETRIES = 8;
let epoch = 0;
let chain: Promise<void> = Promise.resolve();
/** The newest hover read: an older one that resolves later, or one a press cancelled, never acts. */
let hoverRead = 0;

/** A press, release or preview cancel: no PREVIEW queued or in flight before it may act, hover included. */
export function invalidatePendingMeasureReadbacks(): void { epoch++; hoverRead++; }

/** Whether a read outcome may be acted on as a real answer for that point. */
export const answered = (outcome: string): boolean => outcome === 'fed' || outcome === 'no-hit' || outcome === 'resident';

/** Run `action` now (resident), or after reading (x, y) back. Returns true if deferred. */
export function runWithReadback(renderer: Renderer, x: number, y: number, visibility: Visibility, action: () => void,
  stillValid: () => boolean = () => true, kind: 'preview' | 'placement' = 'preview', skipped: () => void = () => {},
  sceneRead?: Promise<unknown>): boolean {
  if (!sceneRead && !sceneNeedsMeasureReadback(renderer)) {
    if (stillValid()) action(); else skipped();
    return false;
  }
  const mine = epoch;
  const valid = () => (kind === 'placement' || mine === epoch) && stillValid();
  chain = chain.then(async () => {
    if (!valid()) { skipped(); return; }
    if (sceneRead) {
      try { await sceneRead; } catch { skipped(); return; }
      if (!valid()) { skipped(); return; }
      if (!sceneNeedsMeasureReadback(renderer)) { action(); return; }
    }
    // A newer read (a moving hover) took the feeder: read again. A preview retries once; a placement keeps
    // retrying while it is valid (bounded), so a click is never dropped because the pointer kept moving.
    let outcome = await feed(renderer, x, y, visibility);
    if (!stillCurrent(renderer, outcome)) outcome = 'cancelled';
    for (let tries = kind === 'placement' ? PLACEMENT_RETRIES : 1; outcome === 'cancelled' && valid() && tries > 0; tries--) {
      outcome = await feed(renderer, x, y, visibility);
      if (!stillCurrent(renderer, outcome)) outcome = 'cancelled';
    }
    if (outcome === 'cancelled' && kind === 'placement' && valid()) console.warn('[Measure] Point not placed: geometry readback kept being superseded');
    if (valid() && answered(outcome)) action(); else skipped();
  }).catch((error: unknown) => { console.error('[Measure] Geometry readback failed', error); skipped(); });
  return true;
}

/**
 * A hover preview: `run` now (resident), else after its own read, latest wins. It acts only on an answered
 * read; an `unavailable` one (never raycast past an unbacked front: it could snap to a point cloud behind)
 * clears the preview via `clear`. A `cancelled` one was superseded by a newer read, which acts instead.
 */
export function hoverWithReadback(renderer: Renderer, x: number, y: number, visibility: Visibility, run: () => void,
  stillValid: () => boolean, clear: () => void, sceneRead?: Promise<unknown>): void {
  if (!sceneRead && !sceneNeedsMeasureReadback(renderer)) { if (stillValid()) run(); return; }
  const mine = ++hoverRead;
  void (async () => {
    if (sceneRead) {
      try { await sceneRead; } catch { if (mine === hoverRead && stillValid()) clear(); return; }
      if (mine !== hoverRead || !stillValid()) return;
      if (!sceneNeedsMeasureReadback(renderer)) { run(); return; }
    }
    let outcome = await feed(renderer, x, y, visibility);
    if (mine !== hoverRead || !stillValid()) return;
    if (!stillCurrent(renderer, outcome)) {
      outcome = await feed(renderer, x, y, visibility);
      if (mine !== hoverRead || !stillValid()) return;
      if (!stillCurrent(renderer, outcome)) return;
    }
    if (answered(outcome)) run(); else if (outcome === 'unavailable') clear();
  })().catch((error: unknown) => console.error('[Measure] Geometry readback failed', error));
}

/**
 * Run `action` after every placement already queued (resident: now), still fenced by `stillValid`. A
 * double-click finish must see the points of the clicks before it, which a released scene places later.
 */
export function afterPlacements(renderer: Renderer, action: () => void, stillValid: () => boolean,
  sceneRead?: Promise<unknown>): void {
  if (!sceneRead && !sceneNeedsMeasureReadback(renderer)) { if (stillValid()) action(); return; }
  chain = chain.then(async () => {
    if (sceneRead) {
      try { await sceneRead; } catch { return; }
    }
    if (stillValid()) action();
  }).catch((error: unknown) => console.error('[Measure] Finish failed', error));
}

/** Settles once every queued read has run (tests). */
export function measureReadbacksIdle(): Promise<void> { return chain; }

// The handlers' readback paths, loaded only for a released scene (`measureReadback.ts` is the eager half).

/**
 * What a click captured when it happened: the reset that drops its placement is any change of these. `view`
 * (a placement's view-projection matrix at the click): its (x, y) names a surface only under that view, so a
 * placement whose view changed before its read ran (an orbit, pan or zoom) is dropped, never placed on
 * whatever is now under those pixels. `shown` (the hide and isolate sets at the click, compared by identity:
 * the store replaces them on every change): a hide or isolate before the read can expose another surface at
 * the same pixel, so that drops the placement too.
 */
export interface PlacementScope { tool: string; gesture: number; view?: readonly number[]; shown?: readonly unknown[]; sceneRead?: Promise<unknown> }

/** Whether the hide and isolate sets are still the ones a click captured (no capture: treated as unchanged). */
export function sameShown(then: readonly unknown[] | undefined, now: readonly unknown[] | undefined): boolean {
  if (!then || !now) return true;
  return then.length === now.length && then.every((v, i) => v === now[i]);
}

/** Whether `now` is the view `then` was captured in (no capture: nothing to compare, treated as unchanged). */
export function sameView(then: readonly number[] | undefined, now: readonly number[] | undefined): boolean {
  if (!then || !now) return true;
  return then.length === now.length && then.every((v, i) => v === now[i]);
}

/** One entry for every handler: a hover or drag preview, a placement, or a double-click finish. */
/** The store state the readback paths read, handed in by the eager half. */
export type GateStore = () => { measureGestureEpoch: number; setMeasurePointLive: (point: null) => void; resetMeasureGesture: () => void };

// `actNow`, `viewNow`, `shownNow` and the store come from the eager half, never by static import: that cycle would merge
// this module into the entry chunk, and a store import lists its whole graph as this chunk's preload dependencies.
export function route(ctx: MouseHandlerContext, kind: ReadbackKind, act: () => void, x: number, y: number, scope: PlacementScope,
  actNow: (act: () => void) => void, store: GateStore, viewNow: () => readonly number[] | undefined = () => undefined,
  shownNow: () => readonly unknown[] | undefined = () => undefined): void {
  const visibility: Visibility = { hiddenIds: ctx.hiddenEntitiesRef.current, isolatedIds: ctx.isolatedEntitiesRef.current };
  const measuring = () => ctx.activeToolRef.current === 'measure';
  const inScope = () => ctx.activeToolRef.current === scope.tool && store().measureGestureEpoch === scope.gesture;
  if (kind === 'hover') {
    // A refused hover (unavailable) leaves no preview residue.
    hoverWithReadback(ctx.renderer, x, y, visibility, () => actNow(act), measuring, () => {
      ctx.setSnapTarget(null); ctx.setSnapVisualization(null); ctx.clearEdgeLock(); store().setMeasurePointLive(null);
    }, scope.sceneRead);
  } else if (kind === 'drag') runWithReadback(ctx.renderer, x, y, visibility, () => actNow(act), measuring, 'preview', () => {}, scope.sceneRead);
  else if (kind === 'place') {
    let warned = false;
    const placeable = () => {
      if (!inScope()) return false;
      if (sameView(scope.view, viewNow()) && sameShown(scope.shown, shownNow())) return true;
      if (!warned) { warned = true; console.warn('[Measure] Point not placed: the view or what it shows changed before its geometry was read back'); }
      return false;
    };
    // A point that cannot land (refused, stale or failed readback) discards the measurement it belonged to, so a
    // later finish never records the others as a complete measurement with a point missing. A point whose
    // gesture was already reset (Esc, a mode or tool switch) has nothing left to discard.
    const discard = () => {
      if (store().measureGestureEpoch !== scope.gesture) return;
      console.warn('[Measure] A point could not be read back; the measurement in progress was discarded');
      store().resetMeasureGesture();
    };
    runWithReadback(ctx.renderer, x, y, visibility, () => actNow(act), placeable, 'placement', discard, scope.sceneRead);
  }
  // A double-click finish runs after every placement already queued in its gesture.
  else afterPlacements(ctx.renderer, () => actNow(act), () => scope.tool === 'measure' && inScope(), scope.sceneRead);
}

/** Non-Measure surface raycast placement/click routed through the shared readback chain. */
export function routeSurface(
  host: { renderer: Renderer; visibility: () => Visibility },
  x: number,
  y: number,
  initial: Visibility,
  view: readonly number[] | undefined,
  viewNow: () => readonly number[] | undefined,
  action: () => void,
  stillValid: () => boolean,
  skipped: () => void = () => {},
  sceneRead?: Promise<unknown>,
): void {
  const shown = [initial.hiddenIds, initial.isolatedIds ?? null] as const;
  runWithReadback(
    host.renderer, x, y, initial, action,
    () => {
      if (!stillValid()) return false;
      const now = host.visibility();
      return sameView(view, viewNow()) && sameShown(shown, [now.hiddenIds, now.isolatedIds ?? null]);
    },
    'placement', skipped, sceneRead,
  );
}
