/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where storey floors really are (#15348): the world Z of a storey's composed
 * `IfcLocalPlacement` chain, in metres, with this session's edits applied.
 * That is the frame the storey's elements are placed and drawn in.
 *
 * `IfcBuildingStorey.Elevation` is a label. It is relative to the building's
 * own reference height, so it misses the height of a site or building placed
 * at 400 m, and some files write it above sea level while the placements stay
 * relative. Show it, but measure with these heights.
 *
 * One case cannot be measured: files that leave every storey of a building at
 * the same origin and tell the storeys apart by `Elevation` alone. Such a storey
 * is a placeholder, and its height is its Elevation over the shared datum.
 * Which storeys are placeholders is read from the file as parsed, among storeys
 * of one spatial parent on one parent placement. Equal heights or offsets alone
 * prove nothing: another building can stand as high, and a storey with a
 * placement of its own is where that placement puts it. This session's moves
 * are added on top, so placeholders follow the building they stand on.
 *
 * A storey without a readable placement states only its Elevation. That is no
 * world height, so what it counts from is read from the placed storeys of the
 * same building, or else from the placement of the building itself
 * (`statedHeight`). Another building says nothing about it.
 *
 * Cold boot imports this module. It therefore applies the few edits that can
 * touch a placement itself instead of using `readEffectiveEntity`, which pulls
 * in the IFC schema tables.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolveProductPlacementMeters, type ProductPlacement } from './product-origin';

/** Heights closer than this are the same height (metres). */
const SAME_HEIGHT = 1e-3;
const same = (a: number, b: number) => Math.abs(a - b) <= SAME_HEIGHT;

/** Attribute slots of the records a placement chain is made of; the same in every IFC schema. */
const PLACEMENT_SLOTS: Readonly<Record<string, readonly string[]>> = {
  IFCLOCALPLACEMENT: ['PlacementRelTo', 'RelativePlacement'],
  IFCAXIS2PLACEMENT2D: ['Location', 'RefDirection'],
  IFCAXIS2PLACEMENT3D: ['Location', 'Axis', 'RefDirection'],
  IFCCARTESIANPOINT: ['Coordinates'],
  IFCDIRECTION: ['DirectionRatios'],
};
const OBJECT_PLACEMENT = 5;

/** `store`, but reading placement records as the session holds them; a positional edit wins over a named one, as on export. */
function withPlacementEdits(store: IfcDataStore, view: MutablePropertyView): IfcDataStore {
  const getEntity: IfcDataStore['getEntity'] = (id) => {
    if (view.isDeleted(id)) return null;
    const entity = view.readNewEntity(id) ?? store.getEntity(id);
    const named = view.getAttributeMutationsForEntity(id), positional = view.getPositionalMutationsForEntity(id);
    if (!entity || (named.length === 0 && !positional?.size)) return entity;
    const attributes = [...entity.attributes];
    const slots = PLACEMENT_SLOTS[entity.type.toUpperCase()];
    for (const { name, value } of named) {
      const slot = slots ? slots.indexOf(name) : name === 'ObjectPlacement' ? OBJECT_PLACEMENT : -1;
      if (slot >= 0) attributes[slot] = value;
    }
    for (const [slot, value] of positional ?? []) attributes[slot] = value;
    return { ...entity, attributes };
  };
  // Inherit the rest: spreading a store would run its lazy getters.
  return Object.create(store, { getEntity: { value: getEntity } }) as IfcDataStore;
}

interface ParsedStorey {
  /** The building (or other spatial element) the storey is part of; undefined when the file does not say. */
  readonly spatialParent: number | undefined;
  readonly elevation: number;
  readonly placement: ProductPlacement;
  /** Set on a placeholder: what its Elevation counts from, so height = elevation − datum. */
  datum?: number;
}

type ParsedStoreys = ReadonlyMap<number, ParsedStorey>;
interface ParsedFile {
  /** The storeys with a readable placement. */
  readonly found: ParsedStoreys;
  /** Elevation of each storey without one. */
  readonly unplaced: ReadonlyMap<number, number>;
  /** Spatial parent of every element of the spatial tree. */
  readonly parents: ReadonlyMap<number, number>;
}
type SpatialRoot = NonNullable<IfcDataStore['spatialHierarchy']>['project'];
const NO_STOREYS: ParsedFile = { found: new Map(), unplaced: new Map(), parents: new Map() };
const parsedFiles = new WeakMap<IfcDataStore, { root: SpatialRoot | undefined; inputs: readonly number[]; file: ParsedFile }>();

/** World height of the frame a storey is placed in. */
const anchorZ = ({ origin, localZ }: ProductPlacement) => origin.z - localZ;
const sameSpot = (a: ProductPlacement, b: ProductPlacement) =>
  a.parentId === b.parentId && same(a.local.x, b.local.x) && same(a.local.y, b.local.y);

function spatialParents(root: SpatialRoot | undefined): Map<number, number> {
  const parents = new Map<number, number>(), open = root ? [root] : [];
  for (let node = open.pop(); node; node = open.pop()) {
    for (const child of node.children) {
      if (parents.has(child.expressId)) continue;
      parents.set(child.expressId, node.expressId);
      open.push(child);
    }
  }
  return parents;
}

/** The storeys of the parsed file, with the placeholders marked. */
function parsedFileOf(store: IfcDataStore): ParsedFile {
  const elevations = store.spatialHierarchy?.storeyElevations, root = store.spatialHierarchy?.project;
  if (!elevations || elevations.size === 0) return NO_STOREYS;
  // The elevations are filled in while the model loads, so they say whether the last answer still holds.
  const inputs = [...elevations].flat(), last = parsedFiles.get(store);
  if (last && last.root === root && last.inputs.length === inputs.length
    && last.inputs.every((value, i) => Object.is(value, inputs[i]))) return last.file;

  const found = new Map<number, ParsedStorey>(), unplaced = new Map<number, number>(), parents = spatialParents(root);
  for (const [id, elevation] of elevations) {
    const placement = resolveProductPlacementMeters(store, id);
    if (placement) found.set(id, { spatialParent: parents.get(id), elevation, placement });
    else unplaced.set(id, elevation);
  }
  // Storeys can only share an origin inside one building, on one parent placement.
  const scopes = new Map<string, ParsedStorey[]>();
  for (const storey of found.values()) {
    if (storey.spatialParent === undefined) continue;
    const key = `${storey.spatialParent}/${storey.placement.parentId}`, scope = scopes.get(key);
    if (scope) scope.push(storey);
    else scopes.set(key, [storey]);
  }
  for (const scope of scopes.values()) markPlaceholders(scope);
  const file: ParsedFile = { found, unplaced, parents };
  parsedFiles.set(store, { root, inputs, file });
  return file;
}

/** Mark the storeys of one scope that sit on one origin although their Elevations differ. */
function markPlaceholders(scope: readonly ParsedStorey[]): void {
  // Only a storey that adds no height of its own can be a placeholder.
  const level = scope.filter(({ placement }) => same(placement.localZ, 0));
  const placed = scope.filter((storey) => !level.includes(storey));
  for (const storey of level) {
    const group = level.filter((other) => sameSpot(other.placement, storey.placement));
    if (group.every((other) => same(other.elevation, storey.elevation))) continue;
    storey.datum = datumOfGroup(group.map((other) => other.elevation), storey.placement.origin.z, placed);
  }
}

/** What `Elevation` counts from in a group of placeholders that all sit at world height `z`. */
function datumOfGroup(elevations: readonly number[], z: number, placed: readonly ParsedStorey[]): number {
  // The storey at Elevation 0 stands on the shared origin.
  if (elevations.some((elevation) => same(elevation, 0))) return -z;
  // Elevations written as world heights already.
  if (elevations.some((elevation) => same(elevation, z))) return 0;
  // Otherwise the placed storeys of the same building show the datum, if they agree on one.
  const [datum, ...rest] = placed.map((storey) => storey.elevation - storey.placement.origin.z);
  return datum !== undefined && rest.every((other) => same(other, datum)) ? datum : -z;
}

/** Height of a placeholder now: where the file puts it, plus what this session moved. */
function placeholderHeight(parsed: ParsedStorey, datum: number, now: ProductPlacement, elevation: number): number {
  // A re-level writes the same step to the placement and the Elevation: count it once.
  const own = same(elevation, parsed.elevation) ? now.localZ - parsed.placement.localZ : elevation - parsed.elevation;
  return parsed.elevation - datum + own + anchorZ(now) - anchorZ(parsed.placement);
}

/**
 * Height of a storey added in this session. It copies the placement of the
 * storey it was added next to and lifts it by the Elevation step, so next to a
 * placeholder it is off by the same amount. When the storeys it can have been
 * copied from disagree, its own placement decides.
 */
function addedHeight(parsed: ParsedStoreys, now: ProductPlacement, elevation: number): number {
  let height: number | undefined;
  for (const { elevation: stated, placement, datum } of parsed.values()) {
    if (!sameSpot(placement, now) || !same(stated - placement.localZ, elevation - now.localZ)) continue;
    const answer = datum === undefined ? now.origin.z : elevation - datum + anchorZ(now) - anchorZ(placement);
    if (height !== undefined && !same(height, answer)) return now.origin.z;
    height = answer;
  }
  return height ?? now.origin.z;
}

/**
 * What the Elevations of a building without a placed storey count from, with the
 * building at world height `z`. IFC counts them from the building, some files
 * write world heights. The building's storeys stand near it, so the reading that
 * puts the closest of them nearer to it holds; between two as close, that of IFC.
 */
function datumOnBuilding(elevations: readonly number[], z: number): number {
  const gap = (from: number) => Math.min(...elevations.map((elevation) => Math.abs(elevation - from)));
  return gap(z) < gap(0) ? 0 : -z;
}

/** What the Elevation counts from at the placed storey that states the closest one; the lower of two as close. */
function nearestDatum(placed: Iterable<ParsedStorey>, elevation: number): number | undefined {
  let best: ParsedStorey | undefined;
  for (const storey of placed) {
    const step = best ? Math.abs(storey.elevation - elevation) - Math.abs(best.elevation - elevation) : -1;
    if (step < 0 || (best && step === 0 && storey.elevation < best.elevation)) best = storey;
  }
  return best && (best.datum ?? best.elevation - best.placement.origin.z);
}

/** The closest spatial ancestor of a storey that has a readable placement, and its height in the file. */
function frameOf(store: IfcDataStore, parents: ReadonlyMap<number, number>, id: number): { id: number; z: number } | undefined {
  // Counted down, so a spatial tree with a loop ends too.
  for (let at = parents.get(id), left = parents.size; at !== undefined && left > 0; at = parents.get(at), left--) {
    const z = resolveProductPlacementMeters(store, at)?.origin.z;
    if (z !== undefined && Number.isFinite(z)) return { id: at, z };
  }
  return undefined;
}

/**
 * Height of a storey without a readable placement: its Elevation over what the
 * file counts Elevations from, plus what this session moved the building. That
 * is chosen by the Elevation in the file: an edit of it moves the storey by the
 * step, and never to what another storey counts from. Undefined when neither a
 * storey of the building nor anything above them is placed.
 */
function statedHeight(store: IfcDataStore, live: IfcDataStore, { found, unplaced, parents }: ParsedFile, id: number, elevation: number): number | undefined {
  const parent = parents.get(id), frame = frameOf(store, parents, id);
  const siblings = parent === undefined ? [] : [...found.values()].filter((storey) => storey.spatialParent === parent);
  let datum = nearestDatum(siblings, unplaced.get(id) ?? found.get(id)?.elevation ?? elevation);
  if (datum === undefined && frame) {
    datum = datumOnBuilding([...unplaced].filter(([other]) => parents.get(other) === parent).map(([, stated]) => stated), frame.z);
  }
  if (datum === undefined) return undefined;
  const now = frame && resolveProductPlacementMeters(live, frame.id)?.origin.z;
  return elevation - datum + (frame && now !== undefined && Number.isFinite(now) ? now - frame.z : 0);
}

/**
 * World height in metres of each storey floor in `elevations` (its live
 * Elevation, metres), all in one frame. A storey is left out when no storey of
 * its building and nothing above it has a readable placement: then callers
 * fall back to its Elevation.
 *
 * World means before the renderer's offsets: subtract all of
 * `totalYupOffset(coordinateInfo).y` to draw at one.
 */
export function placedStoreyHeights(
  store: IfcDataStore,
  view: MutablePropertyView | null | undefined,
  elevations: ReadonlyMap<number, number>,
): Map<number, number> {
  const out = new Map<number, number>();
  if (typeof store.getEntity !== 'function') return out;
  const live = view ? withPlacementEdits(store, view) : store, file = parsedFileOf(store);
  for (const [id, elevation] of elevations) {
    const now = resolveProductPlacementMeters(live, id), storey = file.found.get(id);
    if (!now || !Number.isFinite(now.origin.z)) {
      const height = statedHeight(store, live, file, id, elevation);
      if (height !== undefined) out.set(id, height);
    } else if (storey?.datum !== undefined) out.set(id, placeholderHeight(storey, storey.datum, now, elevation));
    else out.set(id, !storey && view?.readNewEntity(id) ? addedHeight(file.found, now, elevation) : now.origin.z);
  }
  return out;
}
