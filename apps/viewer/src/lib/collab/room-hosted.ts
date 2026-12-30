/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';
import type { Mutation } from '@ifc-lite/mutations';
import { deletedRoomEntity } from './deleted-room-entities';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as translate } from '@/i18n/registry';
import type { RoomEntityResolver } from './mutation-bridge';
import { entityForPath, pathForEntity, registerEntityPath } from './entity-paths';
import { remoteEntityDefinition } from './remote-entity-definition';
import { fitsBetweenEnds, PROP, ref, wallEnds, type RoomEntities as Entities, type WallEnds } from './room-hosted-ends';

const HOST = 'ifc-lite::wallHost';
/** The elements that a joiner can place an opening in: their placement and body are shared too. */
export const OPENING_HOST_CLASS = /^Ifc(Wall|Slab)(StandardCase|ElementedCase)?$/i;
/** Whether a room path is that of a record of the file without a GlobalId, and not of one drawn in the room. */
export const isFileRecordPath = (path: string): boolean => path.slice(path.lastIndexOf('/') + 1).startsWith('ifc-lite-ref-');
type Row = { get(key: string): unknown };
export interface WallDependency {
  /** The path of the wall, or of the slab that has the opening. */
  wall: string;
  placement: string;
  body: string;
  shape?: string;
  /** In a wall: its body without the ends that a join changes, its two faces, and the path of the opening. */
  sides?: { shape: string; faces: [number, number]; opening: string };
  product: string;
  name: string;
}

// Capture the body itself, not only the path to its root. A change to
// IfcExtrudedAreaSolid.Depth can leave every path intact. Encode values
// iteratively, in a stable order, and store the comparison once per product.
// Contexts and the host's placement are outside the shape. `without` leaves
// out references to these records: one in a list as if it were not there.
function bodySnapshot(entities: Entities, body: string, observed?: Set<string>, without?: ReadonlySet<string>): string | null {
  const pending = new Set([body]), tokens: string[] = [];
  let remaining = 131_072, work = 32_768;
  for (const path of pending) {
    if (pending.size > 1_000) return null;
    observed?.add(path);
    const row = remoteEntityDefinition(entities.get(path));
    if (!row) return null;
    const values = Object.entries(row.attributes)
      .filter(([key]) => key.startsWith(PROP) && key !== PROP + 'ContextOfItems')
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, value]) => [key, !without ? value : Array.isArray(value) ? value.filter(item => !without.has(ref(item) ?? ''))
        : without.has(ref(value) ?? '') ? 'replaced' : value]);
    const stack: unknown[] = [[path, row.ifcClass, values]];
    while (stack.length) {
      if (--work < 0) return null;
      const value = stack.pop();
      if (Array.isArray(value)) {
        if (value.length > work - stack.length) return null;
        tokens.push('[' + value.length);
        for (let i = value.length - 1; i >= 0; i--) stack.push(value[i]);
      } else if (value && typeof value === 'object') {
        const target = ref(value);
        if (target) pending.add(target);
        tokens.push('{');
        stack.push(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]]));
      } else {
        const token = JSON.stringify(value) ?? 'undefined';
        remaining -= token.length;
        if (remaining < 0) return null;
        tokens.push(token);
      }
    }
  }
  return tokens.join(' ');
}

export function hostedRecordMeta(host: WallDependency | undefined, path: string) {
  if (!host) return {};
  const { shape, sides, ...link } = host;
  return { [HOST]: path === host.product ? { ...link, shape, ...(sides ? { sides } : {}) } : link };
}

/** The graph is one edit. Tag its private rows, never the wall or any
 * existing room record. A move changes the transform, not these paths. */
export function wallDependency(
  entities: Entities, types: readonly string[], attributes: readonly Record<string, unknown>[],
  /** The host came with the opening, as in a copy. One whose body cannot be compared keeps its opening without a tag. */
  hostIsNew = false,
): WallDependency | undefined {
  const index = types.findIndex(type => type.toUpperCase() === 'IFCRELVOIDSELEMENT');
  if (index < 0) return undefined;
  const wall = ref(attributes[index][PROP + 'RelatingBuildingElement']);
  const host = wall && remoteEntityDefinition(entities.get(wall));
  if (!wall || !host) throw new Error('This wall or slab is no longer in the room.');
  const placement = ref(host.attributes[PROP + 'ObjectPlacement']);
  const body = ref(host.attributes[PROP + 'Representation']);
  if (hostIsNew && (!placement || !body)) return undefined;
  if (!placement || !body) throw new Error('The room has no complete placement and body for this wall or slab.');
  const fill = types.findIndex(type => type.toUpperCase() === 'IFCRELFILLSELEMENT');
  const product = fill < 0 ? ref(attributes[index][PROP + 'RelatedOpeningElement']) : ref(attributes[fill][PROP + 'RelatedBuildingElement']);
  if (!product) throw new Error('The hosted element has no room path.');
  const primary = types.findIndex(type => (fill < 0 ? /^IfcOpeningElement$/i : /^Ifc(Door|Window)$/i).test(type));
  const name = attributes[primary]?.[PROP + 'Name'];
  const shape = bodySnapshot(entities, body);
  if (!shape && hostIsNew) return undefined;
  if (!shape) throw new Error('The body of this wall or slab is incomplete or too large to check for changes.');
  const opening = ref(attributes[index][PROP + 'RelatedOpeningElement']);
  const ends = opening && /^IfcWall/i.test(host.ifcClass) ? wallEnds(entities, body) : null;
  const between = ends && bodySnapshot(entities, body, undefined, ends.replaced);
  return {
    wall, placement, body, shape, product, name: typeof name === 'string' && name ? name : product,
    ...(opening && ends && between ? { sides: { shape: between, faces: [ends.across[0], ends.across[1]], opening } } : {}),
  };
}

/** Whether only the ends of the wall changed, as by a join, and the opening is still between them. */
function betweenEnds(
  entities: Entities, held: WallDependency, observed: Set<string>,
  bodies: Map<string, { ends: WallEnds; shape: string | null } | null>, lengthUnitScale: unknown,
): boolean {
  const { sides, body } = held;
  if (!sides || !Array.isArray(sides.faces) || sides.faces.length !== 2) return false;
  let wall = bodies.get(body);
  if (wall === undefined) {
    const ends = wallEnds(entities, body, observed);
    bodies.set(body, wall = ends && { ends, shape: bodySnapshot(entities, body, undefined, ends.replaced) });
  }
  return !!wall && wall.shape === sides.shape && fitsBetweenEnds(entities, wall.ends, sides.faces, sides.opening, held.placement, observed, lengthUnitScale);
}

function dependency(row: unknown): WallDependency | undefined {
  const meta = (row as Row | undefined)?.get?.('meta') as Row | undefined;
  const value = meta?.get?.(HOST) as WallDependency | undefined;
  if (!value || meta?.get('ifc-lite::stepRecord') !== 1) return;
  if ([value.wall, value.placement, value.body, value.product, value.name].every(item => typeof item === 'string' && item)) return value;
}

function usable(entities: Entities, held: WallDependency): boolean {
  const host = remoteEntityDefinition(entities.get(held.wall));
  return !!host && OPENING_HOST_CLASS.test(host.ifcClass)
    && ref(host.attributes[PROP + 'ObjectPlacement']) === held.placement
    && ref(host.attributes[PROP + 'Representation']) === held.body
    && entities.has(held.placement) && entities.has(held.body);
}

// Room meshes are baked independently. Their IFC placements, on the
// other hand, already refer to the wall, so carry only the displayed mesh.
const productsByWall = new WeakMap<IfcDataStore, Map<string, Set<string>>>();
// An insertion into an already moved wall has to replay its placement
// even if the fill has not uploaded its own mesh yet.
export function includeHostedProducts(store: IfcDataStore, shapes: Map<string, string>): void {
  for (const paths of productsByWall.get(store)?.values() ?? []) {
    for (const path of paths) {
      const id = entityForPath(store, path);
      if (id !== null && !shapes.has(path)) shapes.set(path, `${id}:`);
    }
  }
}

export function hostedRoomProducts(store: IfcDataStore, wall: string): number[] {
  const products = productsByWall.get(store)?.get(wall);
  if (!products) return [];
  const ids: number[] = [];
  for (const path of products) {
    const id = entityForPath(store, path);
    if (id !== null) ids.push(id);
  }
  return ids;
}

const missingByStore = new WeakMap<IfcDataStore, ReadonlySet<string>>();
export function hostedWarnings(store: IfcDataStore): string[] {
  return [...missingByStore.get(store) ?? []].map(name => translate('notices.edit.hostedMissingWall', { name }));
}

/** Keep room paths in Yjs, including on concurrent delete/create. Rebuilding,
 * downloading and applying the change live must agree on what can be shown. */
export class RoomHosts {
  private readonly records = new Map<string, WallDependency>();
  private held = new Map<string, WallDependency>();
  private readonly observed = new Set<string>();
  observes(path: unknown): boolean { return typeof path === 'string' && this.observed.has(path); }
  constructor(private readonly entities: Entities, private readonly lengthScaleOf: (path: string) => unknown) {
    entities.forEach((row, path) => this.read(path, row));
  }

  private read(path: string, row: unknown) {
    const host = dependency(row);
    if (host) this.records.set(path, host);
    else this.records.delete(path);
  }

  refresh(changes: Iterable<string> = []) {
    for (const path of changes) this.read(path, this.entities.get(path));
    const before = this.held, held = new Map<string, WallDependency>();
    this.observed.clear();
    const snapshots = new Map<string, string | null>(), checked = new Map<string, boolean>();
    const walls = new Map<string, { ends: WallEnds; shape: string | null } | null>();
    for (const [path, host] of this.records) {
      let valid = checked.get(host.product);
      if (valid === undefined) {
        const product = this.records.get(host.product);
        if (!snapshots.has(host.body)) snapshots.set(host.body, bodySnapshot(this.entities, host.body, this.observed));
        valid = !!product?.shape && usable(this.entities, host)
          && (product.shape === snapshots.get(host.body) || betweenEnds(this.entities, product, this.observed, walls, this.lengthScaleOf(product.wall)));
        checked.set(host.product, valid);
      }
      if (!valid) held.set(path, host);
    }
    this.held = held;
    const hidden = [...held.keys()].filter(path => !before.has(path));
    const restored = [...before.keys()].filter(path => !held.has(path) && this.entities.has(path));
    return { held, hidden, restored };
  }

  /** A held row leaves the local projection only. The room keeps its identity
   * so that restoring the wall can replay even a concurrent insertion. */
  changes(
    keys: ReadonlyMap<string, { action: 'add' | 'delete' | 'update' }>,
    local: boolean, resolve: RoomEntityResolver,
  ) {
    const affected = new Set<string>();
    for (const path of keys.keys()) if (this.records.has(path)) affected.add(path);
    const { hidden, held, restored } = this.refresh(keys.keys());
    for (const path of keys.keys()) if (this.records.has(path)) affected.add(path);
    const result = new Map(local ? [] : keys);
    for (const path of held.keys()) result.delete(path);
    const stores = new Set<IfcDataStore>(), warnings: string[] = [];
    for (const path of affected) {
      const hit = resolve(path);
      if (hit) stores.add(hit.store);
    }
    for (const path of hidden) {
      const hit = resolve(path);
      if (!hit) continue;
      stores.add(hit.store);
      if (!keys.has(path)) result.set(path, { action: 'delete' });
    }
    for (const path of restored) {
      const hit = resolve(path);
      if (!hit) continue;
      stores.add(hit.store);
      result.set(path, { action: 'add' });
    }
    const previous = [...stores].flatMap(hostedWarnings);
    for (const store of stores) {
      this.remember(store, path => resolve(path)?.store === store);
      warnings.push(...hostedWarnings(store));
    }
    return { changes: result, previous, warnings };
  }

  remember(store: IfcDataStore, matches: (path: string) => boolean) {
    const names = new Set<string>(), products = new Map<string, Set<string>>();
    for (const [path, host] of this.records) {
      if (path !== host.product || !matches(path)) continue;
      if (this.held.has(path)) {
        const label = remoteEntityDefinition(this.entities.get(path))?.attributes[PROP + 'Name'];
        names.add(typeof label === 'string' && label ? label : host.name);
      } else {
        const children = products.get(host.wall) ?? new Set<string>();
        products.set(host.wall, children.add(path));
      }
    }
    productsByWall.set(store, products);
    missingByStore.set(store, names);
  }
}

// After a rebuild, these creations are ordinary rows of the snapshot. Only
// the author has their creation steps. Never infer authorship from the room.
const historyPaths = new WeakMap<Mutation, string>();

export function hostedHistory(
  store: IfcDataStore, session: CollabSession, stack: readonly Mutation[], undone: boolean,
): Mutation[] {
  const entities = session.doc.getMap('entities');
  return stack.filter(step => {
    if (step.type !== 'CREATE_ENTITY') return false;
    const path = pathForEntity(store, step.entityId) ?? historyPaths.get(step);
    if (!path) return false;
    if (undone ? !deletedRoomEntity(session.doc, path)?.meta?.[HOST] : !dependency(entities.get(path))) return false;
    historyPaths.set(step, path);
    return true;
  });
}

/** Restore a deleted snapshot record under its exact path. Rebuilds reserve
 * even the ids of deleted records, so a later creation cannot take one. */
export function restoreHostedPath(store: IfcDataStore, step: Mutation): boolean {
  const path = historyPaths.get(step);
  if (!path) return false;
  const current = entityForPath(store, path);
  if (current === null) registerEntityPath(store, step.entityId, path);
  return current === null || current === step.entityId;
}
