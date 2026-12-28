/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Edits by others that were in the room before the owner's viewer listened (#15607).
 *
 * The owner's viewer attaches its observer once the relay has confirmed the seed, and that observer sees only what
 * comes later. There are two ways to miss an edit:
 *
 * - Someone joins and edits while the owner is still sending. The seed made the slot, so owner and room were equal
 *   then, and what others changed since is written down as it comes.
 * - The slot was in the room before, from an earlier share. Nobody saw what changed in it, so the room is compared
 *   with what the owner's model would put into an empty one.
 *
 * Both give the events the observer would have had, for `attachRemoteApply` to go through. Moves are not among them:
 * `takeEarlierPlacements` reads those from the document. An edit the owner made and nobody has yet is not written over.
 */

import type { CollabSession, ModelSlotRef } from '@ifc-lite/collab';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreApi } from 'zustand';
import type { ViewerState } from '@/store/index.js';
import type { CollabSeedInput } from '@/store/slices/collabSlice.types.js';
import { modelEditTarget } from '@/store/slices/mutation-modelling-records.js';
import { revertedMutationIds } from '@/store/slices/mutation-inverse-registry.js';
import { QUANTITY_TYPES_MAP } from './deleted-room-entities';
import { entityForPath } from './entity-paths';
import { pathInRoomSlot } from './model-slot-ref';
import { seedSlotStructure } from './owner-seed-structure';
import { parseQuantityTypeKey } from './remote-apply-sets';
import { wholeSetEvents, type RoomChangeEvent, type RoomKeyChange } from './remote-set-events';
import { structuredValuesEqual } from './remote-structured-noop';
import { roomMutationViewFor, roomStoreFor, type EditCounts } from './room-model-target';
import { placeOf, unsentEdits } from './sent-edits';

type RoomDoc = CollabSession['doc'];
type Collab = typeof import('@ifc-lite/collab');
type Path = readonly (string | number)[];
interface RoomMap {
  readonly size: number;
  get(key: string): unknown;
  has(key: string): boolean;
  keys(): IterableIterator<string>;
  /** Yjs keeps an entry for a deleted key. */
  readonly _map?: ReadonlyMap<string, unknown>;
}

const PROPERTY = 'bsi::ifc::prop::';
const BUCKETS = ['psets', 'quantities'] as const;
type Bucket = typeof BUCKETS[number];

const mapIn = (map: RoomMap | undefined, key: string): RoomMap | undefined => map?.get(key) as RoomMap | undefined;
const entitiesOf = (doc: RoomDoc): RoomMap => doc.getMap('entities') as RoomMap;
/** A set with nothing in it is no set: its map stays only for what others may add (#15606). */
const setIn = (entity: RoomMap | undefined, bucket: Bucket, name: string): RoomMap | undefined => {
  const set = mapIn(mapIn(entity, bucket), name);
  return set && set.size > 0 ? set : undefined;
};

/** Someone deleted it. A room seeded by another version may also never have had what this one would seed. */
const deletedFrom = (map: RoomMap | undefined, key: string): boolean => map !== undefined && !map.has(key) && (map._map?.has(key) ?? false);

/** Changed keys by the map they are in. The first change of a key says what was there before. */
class Changes {
  private readonly maps = new Map<string, { path: Path; keys: Map<string, RoomKeyChange> }>();
  add(path: Path, key: string, change: RoomKeyChange): void {
    const id = JSON.stringify(path), map = this.maps.get(id) ?? { path, keys: new Map<string, RoomKeyChange>() };
    this.maps.set(id, map);
    if (!map.keys.has(key)) map.keys.set(key, change);
  }
  has(path: Path, key: string): boolean { return this.at(path)?.has(key) ?? false; }
  at(path: Path): ReadonlyMap<string, RoomKeyChange> | undefined { return this.maps.get(JSON.stringify(path))?.keys; }
  all(): Iterable<{ path: Path; keys: ReadonlyMap<string, RoomKeyChange> }> { return this.maps.values(); }
  /** As the events of one change, new elements first: others may refer to them. */
  events(doc: RoomDoc): RoomChangeEvent[] {
    return [...this.maps.values()].sort((a, b) => Number(a.path.length > 0) - Number(b.path.length > 0)).map(({ path, keys }) => {
      let target: RoomMap | undefined = entitiesOf(doc);
      for (const key of path) target = mapIn(target, String(key));
      return { path, target, changes: { keys } };
    });
  }
}

/** What one place holds now against what it held before; undefined when it is back to nothing. */
function since(first: RoomKeyChange, there: boolean): RoomKeyChange | undefined {
  if (first.action === 'add') return there ? { action: 'add' } : undefined;
  return there ? { action: 'update', oldValue: first.oldValue } : { action: 'delete', oldValue: first.oldValue };
}

/** What was written down for a slot this share made, as one change from the seed to now. */
function changesSinceSeed(doc: RoomDoc, slot: ModelSlotRef, noted: Changes, declared: ReadonlySet<string>): Changes {
  const out = new Changes(), entities = entitiesOf(doc);
  for (const [path, first] of noted.at([]) ?? []) {
    const change = pathInRoomSlot(slot, path) && since(first, entities.has(path));
    if (change) out.add([], path, change);
  }
  /** Its element is new, gone, or of another slot: then the element itself says it all. */
  const settled = (path: string): boolean => !pathInRoomSlot(slot, path) || !entities.has(path) || out.at([])?.get(path)?.action === 'add';
  for (const { path, keys } of noted.all()) {
    const [element, bucket, set] = path;
    if (typeof element !== 'string' || settled(element)) continue;
    const entity = mapIn(entities, element);
    if (bucket === 'attributes') {
      for (const [name, first] of keys) {
        const change = since(first, mapIn(entity, bucket)?.has(name) ?? false);
        if (change && change.action !== 'delete') out.add(path, name, change);
      }
    } else if ((bucket === 'psets' || bucket === 'quantities') && typeof set !== 'string') {
      for (const [name, first] of keys) {
        const members = setIn(entity, bucket, name), change = since(first, members !== undefined);
        if (change?.action === 'add') for (const member of members?.keys() ?? []) out.add([element, bucket, name], member, change);
        else if (change) out.add(path, name, change);
      }
    } else if ((bucket === 'psets' || bucket === 'quantities') && typeof set === 'string' && !noted.has([element, bucket], set)) {
      for (const [name, first] of keys) {
        const change = since(first, setIn(entity, bucket, set)?.has(name) ?? false);
        if (change) out.add(path, name, change);
      }
    }
  }
  for (const key of declared) {
    const [element, set, name] = parseQuantityTypeKey(key) ?? [];
    if (element === undefined || set === undefined || name === undefined || settled(element) || noted.has([element, 'quantities'], set)) continue;
    if (setIn(mapIn(entities, element), 'quantities', set)?.has(name)) out.add([element, 'quantities', set], name, { action: 'update' });
  }
  return out;
}

/** What the room has otherwise than the owner's model, for a slot from an earlier share. */
function changesInRoom(
  collab: Collab, doc: RoomDoc, slot: ModelSlotRef, model: CollabSeedInput['models'][number], known: (path: string) => boolean,
): Changes {
  const out = new Changes(), room = entitiesOf(doc), paths = [...room.keys()].filter((path) => pathInRoomSlot(slot, path));
  // A share that broke off before it wrote anything is not a model whose elements were all deleted.
  if (paths.length === 0) return out;
  const scratch = collab.createCollabDoc();
  try {
    seedSlotStructure(collab, scratch, model, slot);
    const own = entitiesOf(scratch);
    for (const path of paths) {
      if (!own.has(path)) {
        if (!known(path)) out.add([], path, { action: 'add' }); // Otherwise the owner deleted it.
        continue;
      }
      const there = mapIn(room, path), here = mapIn(own, path);
      const attributes = mapIn(there, 'attributes'), before = mapIn(here, 'attributes');
      for (const name of attributes?.keys() ?? []) {
        if (!name.startsWith(PROPERTY) || structuredValuesEqual(attributes?.get(name), before?.get(name))) continue;
        out.add([path, 'attributes'], name, before?.has(name) ? { action: 'update', oldValue: before.get(name) } : { action: 'add' });
      }
      for (const bucket of BUCKETS) {
        const same = (set: string, name: string): boolean => {
          const a = setIn(there, bucket, set)?.get(name), b = setIn(here, bucket, set)?.get(name);
          if (bucket === 'psets') return structuredValuesEqual(plainProperty(a), plainProperty(b));
          return a === b && structuredValuesEqual(
            typeof a === 'number' ? collab.declaredQuantity(doc, path, set, name, a) : undefined,
            typeof b === 'number' ? collab.declaredQuantity(scratch, path, set, name, b) : undefined,
          );
        };
        for (const set of new Set([...mapIn(there, bucket)?.keys() ?? [], ...mapIn(here, bucket)?.keys() ?? []])) {
          const sets = mapIn(there, bucket), now = mapIn(sets, set), was = setIn(here, bucket, set);
          for (const name of now?.keys() ?? []) {
            if (!was?.has(name) || !same(set, name)) out.add([path, bucket, set], name, { action: was?.has(name) ? 'update' : 'add' });
          }
          for (const name of was?.keys() ?? []) {
            if (now ? deletedFrom(now, name) : deletedFrom(sets, set)) out.add([path, bucket, set], name, { action: 'delete' });
          }
        }
      }
    }
    for (const path of own.keys()) if (deletedFrom(room, path)) out.add([], path, { action: 'delete' });
    return out;
  } finally {
    scratch.destroy();
  }
}

/** A property without where its value came from: the seed and a mirrored edit write that differently. */
function plainProperty(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const { type, value: own, unit } = value as { type?: unknown; value?: unknown; unit?: unknown };
  return { type, value: own, unit: unit || undefined };
}

/** Whether the owner has an edit of this place that the room does not hold. An edit of a whole set is one of each member. */
type OwnEdit = (path: string, group: string, set?: string, name?: string) => boolean;

function ownEdits(view: MutablePropertyView, store: IfcDataStore, reverted: ReadonlySet<string>, from: number): OwnEdit {
  const places = new Map<number, ReturnType<typeof placeOf>[]>();
  for (const mutation of unsentEdits(view, reverted, from)) {
    const own = places.get(mutation.entityId) ?? [];
    own.push(placeOf(mutation, view, store));
    places.set(mutation.entityId, own);
  }
  return (path, group, set, name) => {
    const id = entityForPath(store, path);
    return id !== null && (places.get(id) ?? []).some((place) => place.group === group && place.set === set
      && (place.name === undefined || place.name === name));
  };
}

/** The members a set has in the owner's view. */
type ShownMembers = (path: string, bucket: Bucket, set: string) => string[];

const shownMembers = (view: MutablePropertyView, store: IfcDataStore): ShownMembers => (path, bucket, set) => {
  const id = entityForPath(store, path);
  if (id === null) return [];
  return bucket === 'psets'
    ? view.getForEntity(id).filter(({ name }) => name === set).flatMap(({ properties }) => properties.map(({ name }) => name))
    : view.getQuantitiesForEntity(id).filter(({ name }) => name === set).flatMap(({ quantities }) => quantities.map(({ name }) => name));
};

/** The changes without those at a place the owner has edited since. */
function withoutOwn(changes: Changes, doc: RoomDoc, own: OwnEdit, shown: ShownMembers): Changes {
  const out = new Changes();
  /** `whole`: the set as a whole went or was replaced. Otherwise `keys` are the members that changed. */
  const takeSet = (element: string, bucket: Bucket, set: string, keys: ReadonlyMap<string, RoomKeyChange>, whole?: RoomKeyChange): void => {
    const there = setIn(mapIn(entitiesOf(doc), element), bucket, set), here = shown(element, bucket, set);
    const mine = (name: string): boolean => own(element, bucket === 'psets' ? 'property' : 'quantity', set, name);
    if (![...keys.keys(), ...there?.keys() ?? [], ...here].some(mine)) {
      if (whole || !there) out.add([element, bucket], set, whole ?? { action: 'delete' });
      else for (const [name, change] of keys) out.add([element, bucket, set], name, change);
      return;
    }
    // Something in the set is the owner's own. Deleting the set would take that along, so the others change one by one.
    const members = whole ? new Map<string, RoomKeyChange>([
      ...here.filter((name) => !there?.has(name)).map((name) => [name, { action: 'delete' }] as const),
      ...[...there?.keys() ?? []].map((name) => [name, { action: 'update' }] as const),
    ]) : keys;
    for (const [name, change] of members) if (!mine(name)) out.add([element, bucket, set], name, change);
  };
  for (const { path, keys } of changes.all()) {
    const element = String(path[0]), bucket = path[1], set = path[2];
    if (bucket === 'psets' || bucket === 'quantities') {
      if (typeof set === 'string') takeSet(element, bucket, set, keys);
      else for (const [name, change] of keys) takeSet(element, bucket, name, new Map(), change);
      continue;
    }
    for (const [key, change] of keys) {
      if (path.length === 0 && change.action === 'delete' && own(key, 'CREATE_ENTITY')) continue;
      const attribute = key.startsWith(PROPERTY) ? key.slice(PROPERTY.length) : key;
      if (bucket === 'attributes' && own(element, 'attribute', undefined, attribute)) continue;
      out.add(path, key, change);
    }
  }
  return out;
}

/** How many edits of a view a room got with its seed. The seed sends none one by one, so they count as not sent. */
const seeded = new WeakMap<MutablePropertyView, Map<string, number>>();
const following = new WeakMap<CollabSession, (api: StoreApi<ViewerState>) => RoomChangeEvent[]>();

/**
 * Write down what others change from here on. Call it before the seed; `takeEarlierEdits` ends it.
 * `started`: how many edits each view had when the share began. The seed was built then, so it has no later one.
 */
export function followEarlierEdits({ session, collab, seed, roomId, roomModels, started }: {
  session: CollabSession; collab: Collab; seed: CollabSeedInput; roomId: string;
  roomModels: ReadonlyMap<string, ModelSlotRef>; started: EditCounts;
}): void {
  const { doc } = session, noted = new Changes(), declared = new Set<string>(), made = new Set<string>();
  const entities = doc.getMap('entities'), slots = doc.getMap('models'), types = doc.getMap(QUANTITY_TYPES_MAP);
  const onEntities = (events: readonly RoomChangeEvent[], txn: { readonly local: boolean }): void => {
    if (txn.local) return;
    for (const { path, changes } of wholeSetEvents(events)) {
      if (path.length > 0 && path[1] !== 'attributes' && path[1] !== 'psets' && path[1] !== 'quantities') continue;
      for (const [key, change] of changes.keys) if (key !== collab.USD_XFORMOP) noted.add(path, key, change);
    }
  };
  const onSlots: Parameters<typeof slots.observe>[0] = (event, txn) => {
    if (txn.local) for (const [key, { action }] of event.changes.keys) if (action === 'add') made.add(key);
  };
  const onTypes: Parameters<typeof types.observe>[0] = (event, txn) => {
    if (!txn.local) for (const [key, { action }] of event.changes.keys) if (action !== 'delete') declared.add(key);
  };
  entities.observeDeep(onEntities);
  slots.observe(onSlots);
  types.observe(onTypes);

  following.set(session, (api) => {
    entities.unobserveDeep(onEntities);
    slots.unobserve(onSlots);
    types.unobserve(onTypes);
    const state = api.getState, events: RoomChangeEvent[] = [];
    for (const model of seed.models) {
      const { modelId } = model, ref = roomModels.get(modelId), store = roomStoreFor(state(), modelId);
      const slot = ref && collab.getModelSlot(doc, ref.slotId);
      if (!slot || !store) continue;
      const fresh = made.has(slot.slotId);
      // The slot of another file: comparing the two would delete one and add the other.
      if (!fresh && slot.sourceFingerprint !== model.sourceFingerprint && slot.sourceFingerprint && model.sourceFingerprint) {
        console.warn('[collab] the room has another file in this place; its edits are not taken over:', model.name);
        continue;
      }
      const start = started.get(modelId);
      const changes = fresh ? changesSinceSeed(doc, slot, noted, declared)
        : changesInRoom(collab, doc, slot, model, (path) => entityForPath(store, path) !== null);
      const view = roomMutationViewFor(state(), modelId);
      // A view made after the start holds only edits the seed does not have.
      if (fresh && view && start && view === start.view) seeded.set(view, (seeded.get(view) ?? new Map<string, number>()).set(roomId, start.count));
      const found = (view ? withoutOwn(changes, doc,
        ownEdits(view, store, revertedMutationIds(api, modelId), seeded.get(view)?.get(roomId) ?? 0), shownMembers(view, store),
      ) : withoutOwn(changes, doc, () => false, () => [])).events(doc);
      if (found.length === 0) continue;
      if (!view) modelEditTarget(state(), modelId); // The edits need somewhere to go.
      events.push(...found);
    }
    return events;
  });
}

/** What others changed before now, once. Nothing for someone who joined: their model is built from the document. */
export function takeEarlierEdits(api: StoreApi<ViewerState>, session: CollabSession): RoomChangeEvent[] {
  const take = following.get(session);
  following.delete(session);
  if (!take) return [];
  try { return take(api); }
  catch (error) {
    console.error('[collab] earlier edits of the room could not be read:', error);
    return [];
  }
}
