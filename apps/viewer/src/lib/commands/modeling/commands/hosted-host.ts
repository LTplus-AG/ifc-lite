/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host of a hosted placement (charter #6232, A1): the wall or slab under the
 * cursor, and what the gesture needs to know about it.
 *
 * The candidates are the semantic snap source's walls: the session storey's
 * wall axes (`storeyWallAxes`, the same reader the snap engine and the plan
 * use). A snap onto a wall's axis, end or middle names that wall; otherwise
 * the wall whose body the cursor is over (in 3D, the pointer lands on a
 * wall face, which is within half its thickness of the axis) is the host.
 *
 * A host is read in its own frame, like the builders write it: `x` runs along
 * the wall from its placement origin, `y` across it, `z` up. Reads are cached
 * per loaded model, host and edit (`mutationVersion`), not per pointer move.
 */

import { AnchorEntityReader } from '../../../../../../../packages/create/src/in-store/resolve-anchor.js';
import { slabExtrusionFrame } from '@/lib/slab-edit-frame';
import { readAttributes, resolvePlacementChain } from '@/lib/placement-core';
import { resolveSlabEditChain } from '@/lib/slab-edit';
import { readModelEditTarget, type ModelEditTarget } from '@/store/slices/mutation-modelling-records';
import { effectiveSpatialContext } from '@/lib/effective-storey';
import type { Point2D } from '@/lib/polygon-clip';
import { hostPlanFrame, pointInPolygon, resolveHostAnchor } from '@ifc-lite/create';
import { effectiveStoreyId, type IfcDataStore } from '@ifc-lite/parser';
import type { SnapResult, Vec2 } from '@/lib/snap/types';
import { storeyWallAxes } from '@/lib/snap/sources/semantic-walls';
import type { WallAxis } from '@/lib/snap/sources/semantic';
import type { ViewerState } from '@/store';
import type { CommandContext, Vec3 } from '../types.js';

/** A wall for any hosted fill, or a horizontal slab for a bare opening; metres. */
export interface HostHit {
  readonly expressId: number;
  readonly hostKind: 'wall' | 'slab';
  /** Slab outline in the host placement frame, metres. */
  readonly footprint?: readonly Vec2[];
  /** The wall's placement origin, storey-local (z: above the storey). */
  readonly origin: Vec3;
  /** Its local +X on the storey plane (unit). */
  readonly axisX: Vec2;
  /** Its body's extent in its own frame: along, across and up. */
  readonly x: readonly [number, number];
  readonly y: readonly [number, number];
  readonly z: readonly [number, number];
}

/** How far off a wall's axis a cursor may be and still pick it, beyond half its thickness. */
const REACH = 0.05;

/**
 * Per loaded model: its parsed store is the cache key, so a model that is
 * unloaded or replaced (even under the same id, at the same
 * `mutationVersion`) never reads another's walls; entries die with the store.
 */
interface ModelCache { axes: { key: string; axes: readonly WallAxis[] } | null; hosts: Map<string, HostHit | null>; slabs?: { key: string; hosts: readonly HostHit[] }; cold?: ModelEditTarget }
const caches = new WeakMap<IfcDataStore, ModelCache>();

function cacheFor(store: IfcDataStore): ModelCache {
  let cache = caches.get(store);
  if (!cache) caches.set(store, cache = { axes: null, hosts: new Map() });
  return cache;
}

/**
 * The model's registered edit target, or, on a model nothing has edited or
 * selected yet (no registered mutation view, #15004), a cold read target that
 * is kept here and never registered: pointing at a wall must not mark the
 * model as edited (#8947). The first commit registers the live view.
 */
function readTarget(s: ViewerState, modelId: string): ModelEditTarget | null {
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return null;
  if (s.mutationViews.has(modelId)) return readModelEditTarget(s, modelId);
  const cache = cacheFor(store);
  if (!cache.cold) {
    const cold = readModelEditTarget(s, modelId);
    if (!cold) return null;
    cache.cold = cold;
  }
  return cache.cold;
}

function storeyAxes(s: ViewerState, modelId: string, storeyId: number): readonly WallAxis[] {
  const store = s.models.get(modelId)?.ifcDataStore;
  const view = readTarget(s, modelId)?.view;
  if (!store || !view) return [];
  const cache = cacheFor(store);
  const key = `${storeyId}:${s.mutationVersion}`;
  if (cache.axes?.key === key) return cache.axes.axes;
  const axes = storeyWallAxes(store, view, storeyId);
  cache.axes = { key, axes };
  return axes;
}

/** The product `expressId` as a host, or null when it cannot take one (no placement or readable body). */
export function readHost(s: ViewerState, modelId: string, expressId: number): HostHit | null {
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return null;
  const hosts = cacheFor(store).hosts;
  const key = `${expressId}:${s.mutationVersion}`;
  if (hosts.has(key)) return hosts.get(key)!;
  if (hosts.size > 64) hosts.clear();
  const host = readHostUncached(s, modelId, expressId);
  hosts.set(key, host);
  return host;
}

function readHostUncached(s: ViewerState, modelId: string, expressId: number): HostHit | null {
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return null;
  const target = readTarget(s, modelId);
  const view = target?.view ?? null;
  let anchor: ReturnType<typeof resolveHostAnchor>;
  try {
    anchor = resolveHostAnchor(store, expressId, view);
  } catch (error) {
    // No placement or containing storey: the cursor keeps looking.
    console.debug(`[modeling] #${expressId} cannot host an opening`, error);
    return null;
  }
  const frame = hostPlanFrame(store, expressId, anchor.storeyId, view);
  const bounds = anchor.hostBounds;
  if (!frame || !bounds) return null;
  const k = anchor.lengthUnitScale ?? 1;
  const span = (i: number) => [bounds.min[i] * k, bounds.max[i] * k] as const;
  let footprint: Vec2[] | undefined;
  if (anchor.hostKind === 'slab') {
    const editor = target?.editor;
    if (!view || !editor) return null;
    const chain = resolveSlabEditChain(store, view, editor, expressId, k);
    if (!chain) return null;
    if (chain.baseElevation === null) {
      // The split reader refuses plan turns because splitting writes in storey
      // axes. A shaft stays in the host frame, so permit yaw through the same
      // canonical vertical-extrusion check while still refusing tilted slabs.
      const placement = resolvePlacementChain(store, view, editor, expressId);
      const solid = readAttributes(store, view, editor, chain.extrudedSolidId);
      if (!placement || !solid || !slabExtrusionFrame(store, view, editor, placement.axisPlacementId, solid, chain.thickness / k, true)) return null;
    }
    // The slab reader adds the placement translation to its solid/profile
    // outline, but does not apply the product's yaw. Removing that translation
    // leaves host-local XY, the same frame as toHostLocal's cursor.

    footprint = chain.footprint.map(p => [p[0] - chain.placementOrigin[0], p[1] - chain.placementOrigin[1]]);
  }
  return { expressId, hostKind: anchor.hostKind, footprint, origin: frame.origin, axisX: frame.axisX, x: span(0), y: span(1), z: span(2) };
}

/** A storey-local point in the host's own frame: [along, across]. */
export function toHostLocal(host: HostHit, p: Vec2): Vec2 {
  const dx = p[0] - host.origin[0], dy = p[1] - host.origin[1];
  const [ax, ay] = host.axisX;
  return [dx * ax + dy * ay, -dx * ay + dy * ax];
}

/** A point of the host's own frame on the storey plane. */
export function fromHostLocal(host: HostHit, p: Vec2): Vec2 {
  const [ax, ay] = host.axisX;
  return [host.origin[0] + p[0] * ax - p[1] * ay, host.origin[1] + p[0] * ay + p[1] * ax];
}

function distanceToAxis(p: Vec2, w: WallAxis): number {
  const dx = w.b[0] - w.a[0], dy = w.b[1] - w.a[1];
  const len2 = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - w.a[0]) * dx + (p[1] - w.a[1]) * dy) / len2));
  return Math.hypot(p[0] - (w.a[0] + t * dx), p[1] - (w.a[1] + t * dy));
}

/** Whether `p` is over the host's body in plan (its footprint, grown by `REACH`). */
function over(host: HostHit, p: Vec2): boolean {
  const [u, v] = toHostLocal(host, p);
  return u >= host.x[0] - REACH && u <= host.x[1] + REACH && v >= host.y[0] - REACH && v <= host.y[1] + REACH;
}

function slabCandidates(ctx: Pick<CommandContext, 'get' | 'modelId' | 'storeyId'>, state: ViewerState, s: SnapResult): HostHit[] {
  const store = state.models.get(ctx.modelId)?.ifcDataStore;
  const view = readTarget(state, ctx.modelId)?.view;
  if (!store || !view) return [];
  const cache = cacheFor(store), key = `${ctx.storeyId}:${state.mutationVersion}`;
  if (cache.slabs?.key !== key) {
    const reader = new AnchorEntityReader(store, view);
    const hosts: HostHit[] = [];
    const spatial = effectiveSpatialContext(store, view);
    const ids = ['IFCSLAB', 'IFCSLABSTANDARDCASE', 'IFCSLABELEMENTEDCASE'].flatMap(type => [...reader.ids(type)]);
    for (const id of ids) {
      if (effectiveStoreyId(store, id, spatial) !== ctx.storeyId) continue;
      const host = readHost(state, ctx.modelId, id);
      if (host?.footprint) hosts.push(host);
    }
    cache.slabs = { key, hosts };
  }
  const candidates = cache.slabs.hosts.filter(host => host.footprint && pointInPolygon(...toHostLocal(host, s.local), host.footprint.map<Point2D>(p => [p[0], p[1]])));
  const height = state.session?.workplane?.kind === 'storey' ? state.session.workplane.offset : 0;
  candidates.sort((a,b) => Math.abs(a.origin[2]+a.z[1]-height)-Math.abs(b.origin[2]+b.z[1]-height));
  return candidates;
}

/**
 * The host under the solved cursor on the session storey. An explicit
 * wall/slab snap wins before nearby wall-axis and slab-footprint fallbacks.
 */
export function hostUnderCursor(ctx: Pick<CommandContext, 'get' | 'modelId' | 'storeyId'>, s: SnapResult, slabs = false): HostHit | null {
  if (ctx.storeyId === null) return null;
  const state = ctx.get();
  const axes = storeyAxes(state, ctx.modelId, ctx.storeyId);
  const snapped = s.winner?.entity?.modelId === ctx.modelId ? s.winner.entity.expressId : null;
  if (snapped !== null && axes.some((w) => w.expressId === snapped)) {
    const host = readHost(state, ctx.modelId, snapped);
    if (host) return host;
  }
  const candidates = slabs ? slabCandidates(ctx, state, s) : [];
  const snappedSlab = candidates.find(host => host.expressId === snapped);
  if (snappedSlab) return snappedSlab;
  const ranked = axes
    .map((w) => ({ id: w.expressId, d: distanceToAxis(s.local, w) }))
    .sort((a, b) => a.d - b.d);
  for (const { id } of ranked.slice(0, 4)) {
    const host = readHost(state, ctx.modelId, id);
    if (host && over(host, s.local)) return host;
  }

  return candidates[0] ?? null;
}
