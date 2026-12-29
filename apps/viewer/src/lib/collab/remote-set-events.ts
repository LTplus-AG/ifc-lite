/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What a change by someone else means for a whole property or quantity set (#15606).
 *
 * A set whose last member is deleted keeps its map in the room, so that a member another peer adds at the same moment
 * is not lost with it. The map then reports deleted members, not a deleted set. This puts the set back into the
 * event: `delete` when nothing is left in it, `update` when it was emptied and filled again before the change came.
 */

/** The part of a Yjs map event the inbound side reads. Edits from before it listened come in the same form (#15607). */
export interface RoomKeyChange { readonly action: 'add' | 'update' | 'delete'; readonly oldValue?: unknown }
export interface RoomChangeEvent {
  /** Keyed from the `entities` map: `[entityPath, 'psets', setName]`. */
  readonly path: readonly (string | number)[];
  readonly target: unknown;
  readonly changes: { readonly keys: ReadonlyMap<string, RoomKeyChange> };
}

/** `meta` key in which `@ifc-lite/collab` counts how often a set was emptied (`noteEmptied`). */
const SET_EMPTIED = 'setEmptied::';

const sizeOf = (map: unknown): number => (map as { size?: number } | null | undefined)?.size ?? 0;
const valueOf = (map: unknown, key: string): unknown => (map as { get(key: string): unknown }).get(key);

/** The sets a change emptied, as `[entityPath, bucket::set]`. A lower number than before is an undo. */
function emptiedSets(events: readonly RoomChangeEvent[]): ReadonlySet<string> {
  const emptied = new Set<string>();
  for (const { path, target, changes } of events) {
    if (path.length !== 2 || path[1] !== 'meta') continue;
    for (const [key, { action, oldValue }] of changes.keys) {
      if (action === 'delete' || !key.startsWith(SET_EMPTIED)) continue;
      const times = valueOf(target, key);
      if (typeof times !== 'number' || (typeof oldValue === 'number' && times < oldValue)) continue;
      emptied.add(JSON.stringify([path[0], key.slice(SET_EMPTIED.length)]));
    }
  }
  return emptied;
}

export function wholeSetEvents(events: readonly RoomChangeEvent[]): readonly RoomChangeEvent[] {
  const emptied = emptiedSets(events);
  return events.map((event) => {
    const { path, target, changes } = event;
    const [entityPath, bucket, set] = path;
    if (bucket !== 'psets' && bucket !== 'quantities') return event;
    if (path.length === 2) {
      // An older viewer replaced the map itself, and what is there now was emptied since.
      if (![...changes.keys].some(([name, { action }]) => action === 'update' && sizeOf(valueOf(target, name)) === 0)) return event;
      return { path, target, changes: { keys: new Map([...changes.keys].map(([name, change]) => [name,
        change.action === 'update' && sizeOf(valueOf(target, name)) === 0 ? { ...change, action: 'delete' as const } : change] as const)) } };
    }
    if (path.length !== 3 || typeof set !== 'string') return event;
    let action: 'update' | 'delete';
    if (sizeOf(target) === 0) {
      if (![...changes.keys.values()].some((change) => change.action === 'delete')) return event;
      action = 'delete';
    } else if (emptied.has(JSON.stringify([entityPath, `${bucket}::${set}`]))) action = 'update';
    else return event;
    return {
      path: [entityPath, bucket],
      target: { get: (name: string) => name === set ? target : undefined },
      changes: { keys: new Map([[set, { action }]]) },
    };
  });
}

/** Apply what came before the observer was there (#15607). One that fails is reported and leaves the others whole. */
export function replayEarlier(
  earlier: readonly RoomChangeEvent[],
  observer: (events: readonly RoomChangeEvent[], txn: { readonly local: boolean }) => void,
  reject: (reason: string) => void,
): void {
  const txn = { local: false };
  for (const event of earlier) {
    try { observer([event], txn); }
    catch (error) {
      console.error('[collab] an earlier edit could not be applied:', error);
      reject(error instanceof Error ? error.message : String(error));
    }
  }
}
