/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host of a hosted placement (charter #6232, A1): the wall or slab under the
 * cursor, and what the gesture needs to know about it.
 *
 * The candidates are the semantic snap source's walls: the session storey's
 * wall axes (`storeyWallAxes`, the same reader the snap engine and the plan
 * use). What the pointer is on names the host: in 3D the wall its ray hit, in
 * plan the wall whose body it is inside. A snapped wall comes after both, because
 * at a T-junction the joining wall's axis runs through to the far face, so its
 * end is a snap target on a wall it does not belong to (#15206). The order in
 * full is at `hostUnderCursor`.
 *
 * A host is read in its own frame, like the builders write it: `x` runs along
 * the wall from its placement origin, `y` across it, `z` up. Reads are cached
 * per loaded model, host and edit (`mutationVersion`), not per pointer move.
 */

import { AnchorEntityReader } from '../../../../../../../packages/create/src/in-store/resolve-anchor.js';
import { inLayeredProfile } from '../../../../../../../packages/create/src/in-store/wall-profile.js';
import { wallSectionAcross, type PlanRing, type WallSection } from '../../../../../../../packages/create/src/in-store/wall-section.js';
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
import { inConvexOutline, inRing, wallOutline } from './hosted-wall-outline.js';
import { slabReader } from './shared-slab-reader.js';

/** A wall for any hosted fill, or a horizontal slab for a bare opening; metres. */
export interface HostHit {
  readonly expressId: number;
  readonly hostKind: 'wall' | 'slab';
  /** Slab outline in the host placement frame, metres. */
  readonly footprint?: readonly Vec2[];
  /** Metres per length unit of the model. */
  readonly unitScale: number;
  /** The wall's placement origin, storey-local (z: above the storey). */
  readonly origin: Vec3;
  /** Its local +X on the storey plane (unit). */
  readonly axisX: Vec2;
  /** Its body's extent in its own frame: along, across and up. */
  readonly x: readonly [number, number];
  readonly y: readonly [number, number];
  readonly z: readonly [number, number];
  /** The wall's plan outlines in its own frame, metres; missing when only its extent is known. */
  readonly outlines?: readonly PlanRing[];
}

/** The wall across the stretch `[from, to]` of its length, metres, or why it has no single section there (#15251). */
export function sectionOf(host: HostHit, from: number, to: number): WallSection {
  return (host.outlines && wallSectionAcross(host.outlines, from, to, 1)) ?? host.y;
}

/** How far off a wall's axis a cursor may be and still pick it, beyond half its thickness. */
const REACH = 0.05;
/** Rounding on "inside a body": a pointer exactly on a wall's face is on that wall. */
const FACE_EPS = 1e-6;
/** Walls whose axis is farther than this from the point are not read, metres, except the `NEAREST` ones. */
const MAX_AXIS_DISTANCE = 5;
/** So many nearest walls are read at any distance: a body can lie far from its axis. */
const NEAREST = 4;

/**
 * Per loaded model: its parsed store is the cache key, so a model that is
 * unloaded or replaced (even under the same id, at the same
 * `mutationVersion`) never reads another's walls; entries die with the store.
 */
interface ModelCache { axes: { key: string; axes: readonly WallAxis[] } | null; hosts: HostCache; slabs?: { key: string; hosts: readonly HostHit[] }; cold?: ModelEditTarget }
/** Hosts, and the wall outlines asked for, as of one `mutationVersion`. */
interface HostCache { version: number; hosts: Map<number, HostHit | null>; outlines: Map<number, readonly Vec2[] | null> }
const caches = new WeakMap<IfcDataStore, ModelCache>();

const emptyHosts = (version: number): HostCache => ({ version, hosts: new Map(), outlines: new Map() });

function cacheFor(store: IfcDataStore): ModelCache {
  let cache = caches.get(store);
  if (!cache) caches.set(store, cache = { axes: null, hosts: emptyHosts(-1) });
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

// A reconstructed room indexes containment in the hierarchy. The STEP byte
// index used by the snap source is empty, so read the same host frames and
// body spans the placement tool uses for fit checks.
function sharedWallAxes(s: ViewerState, modelId: string, store: IfcDataStore, view: ModelEditTarget['view'], storeyId: number): WallAxis[] {
  const reader = new AnchorEntityReader(store, view);
  const axes: WallAxis[] = [];
  for (const type of ['IFCWALL', 'IFCWALLSTANDARDCASE', 'IFCWALLELEMENTEDCASE']) {
    for (const id of reader.ids(type)) {
      // @raw-entity-enumeration-ok ids come from the effective reader; a joined room holds containment only here, and authored walls are registered in it
      if (store.spatialHierarchy?.elementToStorey.get(id) !== storeyId) continue;
      const host = readHost(s, modelId, id);
      if (host) axes.push({ expressId: id, a: fromHostLocal(host, [host.x[0], 0]), b: fromHostLocal(host, [host.x[1], 0]) });
    }
  }
  return axes;
}

function storeyAxes(s: ViewerState, modelId: string, storeyId: number): readonly WallAxis[] {
  const store = s.models.get(modelId)?.ifcDataStore;
  const view = readTarget(s, modelId)?.view;
  if (!store || !view) return [];
  const cache = cacheFor(store);
  const key = `${storeyId}:${s.mutationVersion}`;
  if (cache.axes?.key === key) return cache.axes.axes;
  const axes = store.sharedFile
    ? sharedWallAxes(s, modelId, store, view, storeyId)
    : storeyWallAxes(store, view, storeyId);
  cache.axes = { key, axes };
  return axes;
}

/** The product `expressId` as a host, or null when it cannot take one (no placement or readable body). */
export function readHost(s: ViewerState, modelId: string, expressId: number): HostHit | null {
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return null;
  const { hosts } = hostCache(s, store);
  if (hosts.has(expressId)) return hosts.get(expressId)!;
  const host = readHostUncached(s, modelId, expressId);
  hosts.set(expressId, host);
  return host;
}

function hostCache(s: ViewerState, store: IfcDataStore): HostCache {
  const cache = cacheFor(store);
  if (cache.hosts.version !== s.mutationVersion) cache.hosts = emptyHosts(s.mutationVersion);
  return cache.hosts;
}

/** The host's plan outline in its own frame, or null when it has none that says what is in the wall; read when first asked for. */
function outlineOf(s: ViewerState, modelId: string, host: HostHit): readonly Vec2[] | null {
  const store = s.models.get(modelId)?.ifcDataStore;
  if (!store) return null;
  const { outlines } = hostCache(s, store);
  let outline = outlines.get(host.expressId);
  if (outline === undefined) {
    outline = wallOutline(store, readTarget(s, modelId)?.view ?? null, host.expressId, host.unitScale);
    outlines.set(host.expressId, outline);
  }
  return outline;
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
    if (!view || !target) return null;
    const editor = slabReader(store, target.editor);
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
  const outlines = anchor.hostOutlines?.map((ring): PlanRing => ring.map(([x, y]) => [x * k, y * k]));
  return { expressId, hostKind: anchor.hostKind, footprint, outlines, unitScale: k, origin: frame.origin, axisX: frame.axisX, x: span(0), y: span(1), z: span(2) };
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

/** Whether `p` is over the host's body in plan (its footprint, grown by `reach`). */
function over(host: HostHit, p: Vec2, reach: number): boolean {
  const [u, v] = toHostLocal(host, p);
  return u >= host.x[0] - reach && u <= host.x[1] + reach && v >= host.y[0] - reach && v <= host.y[1] + reach;
}

/** Whether `p` is surely in the wall's body in plan, up to rounding; never for a wall that has neither a convex outline nor known ones. */
function inBody(s: ViewerState, modelId: string, host: HostHit, p: Vec2): boolean {
  if (!over(host, p, FACE_EPS)) return false;
  const local = toHostLocal(host, p);
  // A convex hull can bridge a gap even when every vertex lies on its boundary.
  if (host.outlines?.length) {
    return host.outlines.some((ring) => inRing(ring, local, FACE_EPS)) || inLayeredProfile(host.outlines, local, 1);
  }
  const outline = outlineOf(s, modelId, host);
  return outline !== null && inConvexOutline(outline, local, FACE_EPS);
}

function slabCandidates(ctx: Pick<CommandContext, 'get' | 'modelId' | 'storeyId'>, state: ViewerState, s: SnapResult): HostHit[] {
  const store = state.models.get(ctx.modelId)?.ifcDataStore;
  const view = readTarget(state, ctx.modelId)?.view;
  if (!store || !view) return [];
  const cache = cacheFor(store), key = `${ctx.storeyId}:${state.mutationVersion}`;
  if (cache.slabs?.key !== key) {
    const reader = new AnchorEntityReader(store, view);
    const hosts: HostHit[] = [];
    // As for the walls above, a joined room holds containment only in the hierarchy.
    const spatial = store.sharedFile ? null : effectiveSpatialContext(store, view);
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
 * The host under the pointer on the session storey, first match wins:
 *   1. with `slabs`, a slab the point snapped to (#9296);
 *   2. the wall (or slab, with `slabs`) the 3D ray hit;
 *   3. the wall whose body the unsnapped cursor is inside, also when the ray hit
 *      something in it that is no host, like a window; where bodies overlap at a
 *      corner, the snapped one, else the nearest axis;
 *   4. the wall the point snapped to;
 *   5. a wall within `REACH` of the solved point, then a slab under it.
 */
export function hostUnderCursor(ctx: Pick<CommandContext, 'get' | 'modelId' | 'storeyId'>, s: SnapResult, slabs = false): HostHit | null {
  if (ctx.storeyId === null) return null;
  const state = ctx.get();
  const axes = storeyAxes(state, ctx.modelId, ctx.storeyId);
  let slabsRead: readonly HostHit[] | undefined;
  /** The slabs under the point; the storey's slabs are read only when a slab can be the answer. */
  const slabsHere = () => slabsRead ??= slabs ? slabCandidates(ctx, state, s) : [];
  const isWall = (expressId: number) => axes.some((w) => w.expressId === expressId);
  const wallOf = (entity: SnapResult['pointed']): HostHit | null =>
    entity?.modelId === ctx.modelId && isWall(entity.expressId) ? readHost(state, ctx.modelId, entity.expressId) : null;
  const slabOf = (entity: SnapResult['pointed']): HostHit | null =>
    (entity?.modelId === ctx.modelId && !isWall(entity.expressId) && slabsHere().find((slab) => slab.expressId === entity.expressId)) || null;
  /** The first wall, nearest axis first, that passes `accepts`; no further wall is read. */
  const nearestWall = (p: Vec2, accepts: (host: HostHit) => boolean): HostHit | null => {
    const near = axes.map((w) => ({ id: w.expressId, d: distanceToAxis(p, w) }))
      .sort((a, b) => a.d - b.d).filter(({ d }, i) => i < NEAREST || d <= MAX_AXIS_DISTANCE);
    for (const { id } of near) {
      const host = readHost(state, ctx.modelId, id);
      if (host && accepts(host)) return host;
    }
    return null;
  };

  const snappedTo = s.winner?.entity;
  const named = slabOf(snappedTo) ?? wallOf(s.pointed) ?? slabOf(s.pointed);
  if (named) return named;
  const snapped = wallOf(snappedTo);
  const { cursor } = s;
  const holdsCursor = (host: HostHit) => cursor !== undefined && inBody(state, ctx.modelId, host, cursor);
  if (snapped && holdsCursor(snapped)) return snapped;
  return (cursor && nearestWall(cursor, holdsCursor))
    ?? snapped ?? nearestWall(s.local, (host) => over(host, s.local, REACH)) ?? slabsHere()[0] ?? null;
}
