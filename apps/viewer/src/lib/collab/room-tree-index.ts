/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Who holds each element of a room, and which relationship records name it, kept up to date change by change (#14789).
 * The room is read once, when it is joined: after that the work is that of what changed, however large the room is.
 */

import type { CollabSession } from '@ifc-lite/collab';
import { IfcTypeEnum, IfcTypeEnumFromString, isSpatialStructureType } from '@ifc-lite/data';
import type { CollabAttemptApis } from './session-attempt';
import { TREE_RELATIONS } from './tree-relations';

export type RoomDoc = CollabSession['doc'];

export const REFERENCE = 'ifc-lite::entityPath';
export const PROPERTY = 'bsi::ifc::prop::';
export const OWNER_HISTORY = `${PROPERTY}OwnerHistory`;
export const CONTAINMENT_CLASS = 'IfcRelContainedInSpatialStructure';

/** A relationship record of the room that gives elements a place. */
export interface TreeRecord {
  readonly path: string;
  readonly parent: string | undefined;
  readonly children: ReadonlySet<string>;
  /** The attribute that lists the children. */
  readonly listed: string;
  readonly contains: boolean;
  readonly history: unknown;
}

function isSpatialClass(code: string): boolean {
  const kind = IfcTypeEnumFromString(code);
  return isSpatialStructureType(kind) && kind !== IfcTypeEnum.IfcProject;
}

interface RoomMap { get(key: string): unknown; forEach(each: (value: unknown, key: string) => void): void }
type RoomTreeRules = ReturnType<CollabAttemptApis['tree']['roomTreeRules']>;
type Entities = ReturnType<typeof entitiesOf>;
type Notes = ReturnType<typeof notesOf>;
export type RoomEvents = Parameters<Parameters<Entities['observeDeep']>[0]>[0];

const entitiesOf = (doc: RoomDoc) => doc.getMap<unknown>('entities');
/** What a removal took from which edge: the notes that `setChild` and `removeChild` keep. */
const notesOf = (doc: RoomDoc) => doc.getMap<unknown>('children.history');

const CLASS = 'bsi::ifc::class';
const TREE_ATTRIBUTES = new Set([CLASS, ...Object.values(TREE_RELATIONS).flat().map((name) => PROPERTY + name)]);

/** What a change did to the tree. */
export interface TreeDelta {
  /** The elements whose place it touched. */
  readonly touched: Set<string>;
  /** Those listed by a record before or after it changed, or by one that stood against a version by someone else. */
  readonly named: Set<string>;
  /** Records replaced as a whole, by someone who made the same one at the same time, that now say something else. */
  readonly replaced: Set<string>;
}

const mapIn = (from: unknown, key?: string): RoomMap | undefined => {
  const value = key === undefined ? from : mapIn(from)?.get(key);
  return value && typeof value === 'object' && 'get' in value && 'forEach' in value ? value as RoomMap : undefined;
};

function classOf(entity: unknown): string {
  const kind = mapIn(entity, 'attributes')?.get(CLASS);
  return kind && typeof kind === 'object' && 'code' in kind && typeof kind.code === 'string' ? kind.code : '';
}

function recordAt(path: string, entity: unknown, { referencePaths }: RoomTreeRules): TreeRecord | undefined {
  const type = classOf(entity).toUpperCase(), slots = Object.hasOwn(TREE_RELATIONS, type) ? TREE_RELATIONS[type] : undefined;
  const attributes = mapIn(entity, 'attributes');
  if (!slots || !attributes) return undefined;
  const listed = PROPERTY + slots[1];
  return {
    path, listed, contains: type === CONTAINMENT_CLASS.toUpperCase(),
    parent: referencePaths(attributes.get(PROPERTY + slots[0]))[0],
    children: new Set(referencePaths(attributes.get(listed))),
    history: attributes.get(OWNER_HISTORY) ?? undefined,
  };
}

/** The keys of which someone else wrote a version at the same time as the one that is there, which lost. */
const outvoted = (event: RoomEvents[number]): string[] => ('keysChanged' in event && event.keysChanged instanceof Set
  ? [...event.keysChanged].filter((key): key is string => typeof key === 'string' && !event.changes.keys.has(key)) : []);

const sameTree = (a: TreeRecord, b: TreeRecord): boolean =>
  a.listed === b.listed && a.parent === b.parent && a.children.size === b.children.size && [...a.children].every((child) => b.children.has(child));

/** The edge and the child of a note. Any peer can write one that is none. */
function readNote(key: string): { holder: string; name: string; child: string } | undefined {
  let parts: unknown;
  try { parts = JSON.parse(key); }
  catch (error) { console.warn('[collab] ignored a note on the tree that cannot be read:', error); return undefined; }
  if (!Array.isArray(parts) || parts.length !== 3) return undefined;
  const [holder, name, child]: unknown[] = parts;
  return typeof holder === 'string' && typeof name === 'string' && typeof child === 'string' ? { holder, name, child } : undefined;
}

export class RoomTreeIndex {
  private readonly entities: Entities;
  private readonly notes: Notes;
  private readonly edges = new Map<string, Map<string, string>>();
  /** By child: the names of its edges, by holder. */
  private readonly holders = new Map<string, Map<string, Set<string>>>();
  private readonly records = new Map<string, TreeRecord>();
  private readonly recordsByChild = new Map<string, Set<string>>();
  /** By model slot: how many containment records it has. */
  private readonly containments = new Map<string | null, number>();
  private readonly removals = new Map<string, Map<string, { holder: string; name: string }>>();

  constructor(doc: RoomDoc, readonly rules: RoomTreeRules) {
    this.entities = entitiesOf(doc);
    this.notes = notesOf(doc);
    this.entities.forEach((entity, path) => { this.addEntity(path, entity); });
    this.notes.forEach((removed, key) => { this.noteRemoval(key, removed); });
    // Runs before what observes `entities` deeply, so a change is judged with its own notes.
    this.notes.observe(this.followNotes);
  }

  detach(): void { this.notes.unobserve(this.followNotes); }

  private readonly followNotes: Parameters<Notes['observe']>[0] = (event) => {
    for (const key of event.changes.keys.keys()) this.noteRemoval(key, this.notes.get(key));
  };

  private noteRemoval(key: string, removed: unknown): void {
    const note = readNote(key);
    if (!note || note.child === note.holder) return;
    const known = this.removals.get(note.child);
    if (removed !== true) known?.delete(key);
    else if (known) known.set(key, note);
    else this.removals.set(note.child, new Map([[key, note]]));
  }

  private setEdge(holder: string, name: string, child: unknown, delta?: TreeDelta): void {
    this.dropEdge(holder, name, delta);
    if (typeof child !== 'string' || child === holder) return;
    delta?.touched.add(child);
    let edges = this.edges.get(holder), holders = this.holders.get(child);
    if (!edges) this.edges.set(holder, edges = new Map());
    if (!holders) this.holders.set(child, holders = new Map());
    edges.set(name, child);
    const names = holders.get(holder);
    if (names) names.add(name);
    else holders.set(holder, new Set([name]));
  }

  private dropEdge(holder: string, name: string, delta?: TreeDelta): void {
    const edges = this.edges.get(holder), child = edges?.get(name);
    if (!edges || child === undefined) return;
    // Also one that nothing else is said of: it may have lost the last place it had.
    delta?.touched.add(child);
    edges.delete(name);
    const holders = this.holders.get(child), names = holders?.get(holder);
    names?.delete(name);
    if (names?.size === 0) holders?.delete(holder);
    if (holders?.size === 0) this.holders.delete(child);
  }

  private setRecord(path: string, record: TreeRecord | undefined): TreeRecord | undefined {
    const before = this.records.get(path), slot = this.rules.slotIdOfPath(path);
    this.containments.set(slot, (this.containments.get(slot) ?? 0) + Number(record?.contains ?? false) - Number(before?.contains ?? false));
    for (const child of before?.children ?? []) this.recordsByChild.get(child)?.delete(path);
    if (record) this.records.set(path, record);
    else this.records.delete(path);
    for (const child of record?.children ?? []) {
      const known = this.recordsByChild.get(child);
      if (known) known.add(path);
      else this.recordsByChild.set(child, new Set([path]));
    }
    return before;
  }

  private addEntity(path: string, entity: unknown, delta?: TreeDelta): void {
    mapIn(entity, 'children')?.forEach((child, name) => { this.setEdge(path, name, child, delta); });
    this.readRecord(path, entity, delta);
  }

  private readRecord(path: string, entity: unknown, delta?: TreeDelta): void {
    const record = recordAt(path, entity, this.rules), before = this.setRecord(path, record);
    if (!delta) return;
    for (const children of [record?.children, before?.children]) for (const child of children ?? []) delta.named.add(child);
  }

  /** Follow one change of the document. */
  apply(events: RoomEvents): TreeDelta {
    const delta: TreeDelta = { touched: new Set(), named: new Set(), replaced: new Set() };
    const stand = (path: string): void => { for (const child of this.records.get(path)?.children ?? []) delta.named.add(child); };
    for (const event of events) {
      const [path, part] = event.path;
      if (path === undefined) {
        for (const [entityPath, { action }] of event.changes.keys) {
          for (const name of Array.from(this.edges.get(entityPath)?.keys() ?? [])) this.dropEdge(entityPath, name, delta);
          const before = this.records.get(entityPath);
          this.addEntity(entityPath, this.entities.get(entityPath), delta);
          const now = this.records.get(entityPath);
          if (action === 'update' && now && !(before && sameTree(before, now))) delta.replaced.add(entityPath);
        }
        outvoted(event).forEach(stand);
      }
      if (typeof path !== 'string' || event.path.length !== 2) continue;
      const entity = this.entities.get(path);
      if (part === 'children') {
        const children = mapIn(entity, 'children');
        for (const name of event.changes.keys.keys()) this.setEdge(path, name, children?.get(name), delta);
      } else if (part === 'attributes') {
        if ([...event.changes.keys.keys()].some((name) => TREE_ATTRIBUTES.has(name))) this.readRecord(path, entity, delta);
        if (outvoted(event).some((name) => TREE_ATTRIBUTES.has(name))) stand(path);
      }
    }
    for (const child of delta.named) delta.touched.add(child);
    return delta;
  }

  has(path: string): boolean { return this.entities.has(path); }
  attribute(path: string, name: string): unknown { return mapIn(this.entities.get(path), 'attributes')?.get(name); }
  isSpatial(path: string): boolean { return isSpatialClass(classOf(this.entities.get(path))); }
  holdersOf(child: string): ReadonlyMap<string, ReadonlySet<string>> { return this.holders.get(child) ?? new Map(); }

  /** The records that name `child` and a parent that is there. */
  recordsOf(child: string): TreeRecord[] {
    return [...this.recordsByChild.get(child) ?? []].sort().flatMap((path) => {
      const record = this.records.get(path);
      return record?.parent !== undefined && record.parent !== child && this.has(record.parent) ? [record] : [];
    });
  }

  /** Whether a containment record names `child`, also one whose parent is gone. */
  isContained(child: string): boolean {
    return [...this.recordsByChild.get(child) ?? []].some((path) => this.records.get(path)?.contains);
  }

  /** Whether an edge of `child` in `place` was sent with a record that lost against another, and none names it now. */
  isBare(place: string, child: string): boolean {
    return !this.isContained(child) && (this.containments.get(this.rules.slotIdOfPath(place)) ?? 0) > 0
      && [...this.holdersOf(child).get(place) ?? []].some((name) => this.rules.isPlaced(place, name, child));
  }

  /** Whether `record` gave `child` another storey after its edge was written, by someone whose viewer writes none. */
  isMovedAfter(record: TreeRecord, place: string, child: string, recordOnly?: boolean): boolean {
    return [...this.holdersOf(child).get(place) ?? []].some((name) => this.rules.isMovedAfter(record, place, name, child, recordOnly));
  }

  /** The name for a new edge: that of the seed, the child's path, unless something else has it there. */
  freeName(holder: string, child: string): string {
    const edges = this.edges.get(holder);
    let name = child;
    for (let n = 2; edges?.has(name) && edges.get(name) !== child; n++) name = `${child}#${n}`;
    return name;
  }

  /** The OwnerHistory of each containment record that has one, by path. */
  histories(): unknown[] {
    return [...this.records.values()].filter(({ contains }) => contains).sort((a, b) => (a.path < b.path ? -1 : 1)).flatMap(({ history }) => history ?? []);
  }

  /** Whether someone moved `child`: one that hangs in several places otherwise does so in the original file (#14789). */
  wasMoved(child: string): boolean {
    for (const { holder, name } of this.removals.get(child)?.values() ?? []) if (this.edges.get(holder)?.get(name) !== child) return true;
    const holders = this.holdersOf(child);
    return this.recordsOf(child).some(({ path, parent }) => parent !== undefined && holders.has(parent) && this.rules.isAdded(path));
  }
}
