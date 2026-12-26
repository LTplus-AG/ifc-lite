/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';
import type { IfcDataStore } from '@ifc-lite/parser';
import { resolve as translate } from '@/i18n/registry';
import type { RoomEntityResolver } from './mutation-bridge';
import { remoteEntityDefinition } from './remote-entity-definition';

const PROP = 'bsi::ifc::prop::';
const HOST = 'ifc-lite::wallHost';
type Entities = ReturnType<CollabSession['doc']['getMap']>;
type Row = { get(key: string): unknown };
export interface WallDependency {
  wall: string;
  placement: string;
  body: string;
  product: string;
  name: string;
}

function ref(value: unknown): string | null {
  const path = (value as Record<string, unknown> | null)?.['ifc-lite::entityPath'];
  return typeof path === 'string' ? path : null;
}

/** The graph is one edit. Tag its private rows, never the wall or any
 * existing room record. A move changes the transform, not these paths. */
export function wallDependency(
  entities: Entities, types: readonly string[], attributes: readonly Record<string, unknown>[],
): WallDependency | undefined {
  const index = types.findIndex(type => type.toUpperCase() === 'IFCRELVOIDSELEMENT');
  if (index < 0) return undefined;
  const wall = ref(attributes[index][PROP + 'RelatingBuildingElement']);
  const host = wall && remoteEntityDefinition(entities.get(wall));
  if (!wall || !host) throw new Error('This wall is no longer in the room.');
  const placement = ref(host.attributes[PROP + 'ObjectPlacement']);
  const body = ref(host.attributes[PROP + 'Representation']);
  if (!placement || !body) throw new Error('The room has no complete placement and body for this wall.');
  const fill = types.findIndex(type => type.toUpperCase() === 'IFCRELFILLSELEMENT');
  const product = fill < 0 ? ref(attributes[index][PROP + 'RelatedOpeningElement']) : ref(attributes[fill][PROP + 'RelatedBuildingElement']);
  if (!product) throw new Error('The hosted element has no room path.');
  const primary = types.findIndex(type => (fill < 0 ? /^IfcOpeningElement$/i : /^Ifc(Door|Window)$/i).test(type));
  const name = attributes[primary]?.[PROP + 'Name'];
  return { wall, placement, body, product, name: typeof name === 'string' && name ? name : product };
}

function dependency(row: unknown): WallDependency | undefined {
  const meta = (row as Row | undefined)?.get?.('meta') as Row | undefined;
  const value = meta?.get?.(HOST) as WallDependency | undefined;
  if (!value || meta?.get('ifc-lite::stepRecord') !== 1) return;
  if ([value.wall, value.placement, value.body, value.product, value.name].every(item => typeof item === 'string' && item)) return value;
}

function usable(entities: Entities, held: WallDependency): boolean {
  const host = remoteEntityDefinition(entities.get(held.wall));
  return !!host && /^IfcWall(StandardCase|ElementedCase)?$/i.test(host.ifcClass)
    && ref(host.attributes[PROP + 'ObjectPlacement']) === held.placement
    && ref(host.attributes[PROP + 'Representation']) === held.body
    && entities.has(held.placement) && entities.has(held.body);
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
  constructor(private readonly entities: Entities) {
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
    const checked = new Map<string, boolean>();
    for (const [path, host] of this.records) {
      let valid = checked.get(host.product);
      if (valid === undefined) checked.set(host.product, valid = usable(this.entities, host));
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
    const { hidden, held, restored } = this.refresh(keys.keys());
    const result = new Map(local ? [] : keys);
    for (const path of held.keys()) result.delete(path);
    const stores = new Set<IfcDataStore>(), warnings: string[] = [];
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
    for (const store of stores) {
      this.remember(store, path => resolve(path)?.store === store);
      warnings.push(...hostedWarnings(store));
    }
    return { changes: result, warnings };
  }

  remember(store: IfcDataStore, matches: (path: string) => boolean) {
    const names = new Set<string>();
    for (const [path, host] of this.held) if (matches(path)) names.add(host.name);
    missingByStore.set(store, names);
  }
}
