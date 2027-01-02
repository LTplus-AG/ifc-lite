/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What became of the child edges an entity no longer has (#14465).
 *
 * In IFCX a child leaves the model when its edge is set to `null`, and stays,
 * as a root if need be, when the edge is pointed at another node (#14459). An
 * entity's children map holds only the edges that are left, so on its own it
 * cannot tell either case from a child that never had a parent.
 *
 * `setChild` and `removeChild` therefore keep notes in `TOP.CHILD_HISTORY`, one
 * key per (holder, edge name, child): `true` when a removal took the child from
 * that edge, `false` when it was placed there and not removed since. So a child
 * with a `false` that the edge does not have now was displaced, also when two
 * peers set one edge at once and neither saw the other's child, or its holder
 * was deleted with it. A key without a
 * child notes that the edge itself was set to `null`, which also masks a child
 * that the holder would inherit under that name.
 *
 * A child is noted as it was written, also when that is an alias (`q/c`) for a
 * child of another node: which node it named is for composition to say.
 *
 * The map is root-level with flat keys, like `TOP.OVERLAY_TOMBSTONES` and for
 * the same reason: concurrent peers write different keys and both survive. It
 * is in the undo scope, since a note must go with the edit it belongs to. An
 * older client writes no notes: a child it removes is a root, as it always was.
 *
 * The child itself stays in the document, with whatever others write to it
 * meanwhile. It is out of the model until something holds it again.
 */

import type * as Y from 'yjs';
import { ENTITY_KEY, TOP, entitiesMap } from './schema.js';

/** The past of one edge name of one holder. */
export interface EdgePast {
  /** Children it held: `true` if last removed, `false` if not. */
  lost: Map<string, boolean>;
  /** Whether the edge was ever set to `null`. */
  nulled: boolean;
}

export type ChildHistory = Map<string, Map<string, EdgePast>>;

/** The notes themselves. */
export function childHistoryMap(doc: Y.Doc): Y.Map<boolean> {
  return doc.getMap<boolean>(TOP.CHILD_HISTORY);
}

const noteKey = (holder: string, name: string, child: string | null): string => JSON.stringify([holder, name, child]);

/** Note whether a removal took `child` (`null`: whatever is there or inherited) from the edge `name` of `holder`. */
export function noteChild(doc: Y.Doc, holder: string, name: string, child: string | null, removed: boolean): void {
  const notes = childHistoryMap(doc);
  const key = noteKey(holder, name, child);
  // An unchanged note is not written again, except for a child that leaves now:
  // a branch passes on only the notes written since its fork.
  if (notes.get(key) !== removed || (removed && child !== null)) notes.set(key, removed);
}

/** Note the edges that `records`, in order, give an entity which is not in the doc. */
export function noteGoneHolder(doc: Y.Doc, holder: string, records: Iterable<Readonly<Record<string, string | null>>>): void {
  const current = new Map<string, string>();
  for (const record of records) {
    for (const [name, child] of Object.entries(record)) {
      const previous = current.get(name);
      if (previous !== undefined) noteChild(doc, holder, name, previous, child === null);
      noteChild(doc, holder, name, child, child === null);
      if (child === null) current.delete(name);
      else current.set(name, child);
    }
  }
}

/** Whether a removal was what last took `child` from that edge. */
export function wasRemoved(doc: Y.Doc, holder: string, name: string, child: string): boolean {
  return childHistoryMap(doc).get(noteKey(holder, name, child)) === true;
}

/** A peer can write any key; one that is not a note says nothing. */
function parseKey(key: string): [string, string, string | null] | undefined {
  try {
    const parts: unknown = JSON.parse(key);
    if (!Array.isArray(parts) || parts.length !== 3) return undefined;
    const [holder, name, child] = parts;
    if (typeof holder !== 'string' || typeof name !== 'string') return undefined;
    return child === null || typeof child === 'string' ? [holder, name, child] : undefined;
  } catch {
    return undefined;
  }
}

/** The history by holder and edge name; `keep` leaves out notes by key. */
export function readChildHistory(doc: Y.Doc, keep: (key: string) => boolean = () => true): ChildHistory {
  const history: ChildHistory = new Map();
  childHistoryMap(doc).forEach((removed, key) => {
    if (typeof removed !== 'boolean' || !keep(key)) return;
    const parts = parseKey(key);
    if (!parts) return;
    const [holder, name, child] = parts;
    let edges = history.get(holder);
    if (!edges) history.set(holder, edges = new Map());
    let past = edges.get(name);
    if (!past) edges.set(name, past = { lost: new Map(), nulled: false });
    if (child !== null) past.lost.set(child, removed);
    else if (removed) past.nulled = true;
  });
  return history;
}

/**
 * The opinions that, laid over `start`, leave an edge of `holder` at `current`
 * and have composition lose the same children the same way. Children sort by
 * path, so two peers in the same state write the same file.
 */
export function edgeOpinions(
  holder: string, past: EdgePast, current: string | undefined, start?: string,
): Array<string | null> {
  // Most snapshot edges still hold their sole recorded child.
  if (start === undefined && current !== undefined &&
      (past.lost.size === 0 || (past.lost.size === 1 && past.lost.has(current)))) return [current];
  const removed: string[] = [];
  const displaced: string[] = [];
  for (const [child, byNull] of past.lost) {
    if (child !== current && child !== start) (byNull ? removed : displaced).push(child);
  }
  const lostStart = start !== undefined && start !== current;
  const opinions: Array<string | null> = [];
  if (lostStart && past.lost.get(start)) opinions.push(null);
  for (const child of displaced.sort()) opinions.push(child);
  // A displaced child needs a successor: before a `null` it would count as
  // removed. Failing any other, the holder itself, which no edge places there.
  const needsSuccessor = displaced.length > 0 || (lostStart && !past.lost.get(start));
  if (needsSuccessor && removed.length === 0 && current === undefined) opinions.push(holder);
  for (const child of removed.sort()) opinions.push(child, null);
  if (current !== undefined) opinions.push(current);
  else if (opinions.at(-1) !== null && (opinions.length > 0 || past.nulled)) opinions.push(null);
  return opinions;
}

/** One `children` record per IFCX node, from the opinions of each edge name in order. */
export function childRecords(edges: Iterable<[string, ReadonlyArray<string | null>]>): Array<Record<string, string | null>> {
  const records: Array<Map<string, string | null>> = [];
  for (const [name, opinions] of edges) {
    opinions.forEach((opinion, i) => {
      (records[i] ??= new Map()).set(name, opinion);
    });
  }
  return records.map(record => Object.fromEntries(record));
}

/**
 * The holders that were deleted after they lost a child, with only the edges
 * that still matter: to a child that no root is known to hold, or by an alias,
 * which may name one. Where `history` is only a part, `all` is the whole.
 */
export function goneHolders(doc: Y.Doc, history: ChildHistory, all: ChildHistory = history): ChildHistory {
  const entities = entitiesMap(doc);
  const gone: ChildHistory = new Map();
  for (const [holder, edges] of history) if (!entities.has(holder)) gone.set(holder, edges);
  if (gone.size === 0) return gone;
  const held = heldByRoots(doc, all);
  // An alias (`q/c`) starts with the path of an entity; a deleted child does not.
  const mayBeAlias = (child: string): boolean => {
    for (let i = child.indexOf('/', 1); i > 0; i = child.indexOf('/', i + 1)) {
      const start = child.slice(0, i);
      if (entities.has(start) || all.has(start)) return true;
    }
    return false;
  };
  for (const [holder, edges] of gone) {
    const matter = [...edges].map(([name, past]): [string, EdgePast] =>
      [name, { ...past, lost: new Map([...past.lost].filter(([child]) => (entities.has(child) ? !held.has(child) : mayBeAlias(child)))) }])
      .filter(([, past]) => past.lost.size > 0);
    if (matter.length > 0) gone.set(holder, new Map(matter));
    else gone.delete(holder);
  }
  return gone;
}

/** The entities that nothing names and nothing removed, with all they hold. */
function heldByRoots(doc: Y.Doc, history: ChildHistory): Set<string> {
  const entities = entitiesMap(doc);
  const childrenOf = (path: string) => entities.get(path)?.get(ENTITY_KEY.CHILDREN) as Y.Map<string> | undefined;
  const notRoots = new Set<string>();
  for (const path of entities.keys()) childrenOf(path)?.forEach(child => { notRoots.add(child); });
  for (const edges of history.values()) {
    for (const { lost } of edges.values()) for (const [child, byNull] of lost) if (byNull) notRoots.add(child);
  }
  const queue = [...entities.keys()].filter(path => !notRoots.has(path));
  const held = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    childrenOf(queue[i])?.forEach(child => {
      if (held.has(child)) return;
      held.add(child);
      queue.push(child);
    });
  }
  return held;
}
