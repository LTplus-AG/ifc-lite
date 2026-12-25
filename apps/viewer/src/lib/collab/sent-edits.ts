/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which edits of a shared model the room document holds.
 *
 * Someone who joined a room rebuilds the model from the document, and only what the document holds comes back that way.
 * Whether it holds an edit is noted where a send succeeds, never decided by the kind of edit: an edit without a note
 * counts as not sent, so a kind nobody thought of, or a send that was refused, is carried over a rebuild and not lost.
 */

import type { MutablePropertyView, Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { RemoteApplyHandlers } from './mutation-bridge';
import { attributeNamesForStore } from './schema-attribute-names';

/** What a send put into the document. */
export type SentPart =
  | { kind: 'property'; set: string; name: string }
  | { kind: 'property-set'; set: string }
  | { kind: 'quantity'; set: string; name: string }
  | { kind: 'attribute'; name: string }
  | { kind: 'record' };

interface SentNote { view: () => MutablePropertyView | null; store: IfcDataStore; entityId: number; part: SentPart }
export type EditOrigin = 'sent' | 'theirs' | 'dropped';
export type SetGroup = 'property' | 'quantity';

const origins = new WeakMap<MutablePropertyView, Map<string, EditOrigin>>();
let collecting: SentNote[] | null = null;

const PROPERTY = 'bsi::ifc::prop::';
const plainName = (name: string): string => name.startsWith(PROPERTY) ? name.slice(PROPERTY.length) : name;

/** The attribute an edit writes, by name: a raw edit gives its place in the record instead. */
export function editedAttribute(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): string | undefined {
  const { attributeName, entityId } = mutation;
  if (attributeName?.[0] !== '@') return attributeName === undefined ? undefined : plainName(attributeName);
  const type = view.getNewEntityType(entityId) ?? store.entities.getTypeName(entityId);
  return attributeNamesForStore(store, type)[Number(attributeName.slice(1))] ?? attributeName;
}

/** The members a whole-set edit wrote. */
const membersOf = ({ newValue }: Mutation): string[] => Array.isArray(newValue)
  ? newValue.flatMap((row) => { const name = (row as { name?: unknown } | null)?.name; return typeof name === 'string' ? [name] : []; }) : [];

/** Whether what was sent of an element holds this edit of it. A new set is held once all its members were sent. */
function covered(parts: readonly SentPart[], mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): boolean {
  const { type, psetName: set, propName } = mutation;
  const sent = (kind: 'property' | 'quantity', name: string | undefined): boolean =>
    parts.some((part) => part.kind === kind && part.set === set && part.name === name);
  const wholeSet = (): boolean => parts.some((part) => part.kind === 'property-set' && part.set === set);
  switch (type) {
    case 'CREATE_ENTITY': case 'DELETE_ENTITY': return parts.some(({ kind }) => kind === 'record');
    case 'CREATE_PROPERTY': case 'UPDATE_PROPERTY': case 'DELETE_PROPERTY': return sent('property', propName) || wholeSet();
    case 'CREATE_PROPERTY_SET': case 'DELETE_PROPERTY_SET': {
      if (wholeSet()) return true;
      const members = membersOf(mutation);
      return members.length > 0 && members.every((name) => sent('property', name));
    }
    case 'CREATE_QUANTITY': case 'UPDATE_QUANTITY': case 'DELETE_QUANTITY': {
      if (propName !== undefined) return sent('quantity', propName);
      const members = membersOf(mutation);
      return members.length > 0 && members.every((name) => sent('quantity', name));
    }
    case 'UPDATE_ATTRIBUTE': case 'UPDATE_POSITIONAL_ATTRIBUTE': {
      const own = editedAttribute(mutation, view, store);
      return parts.some((part) => part.kind === 'attribute' && plainName(part.name) === own);
    }
    default: return false; // Nobody sends it yet, so the document does not hold it.
  }
}

/** Note where edits came from. An edit keeps its first note. */
export function noteOrigin(view: MutablePropertyView, ids: Iterable<string>, origin: EditOrigin): void {
  let notes = origins.get(view);
  if (!notes) origins.set(view, notes = new Map());
  for (const id of ids) if (!notes.has(id)) notes.set(id, origin);
}

function settle(notes: readonly SentNote[]): void {
  const byEntity = new Map<number, SentNote[]>();
  for (const note of notes) {
    const group = byEntity.get(note.entityId);
    if (group) group.push(note);
    else byEntity.set(note.entityId, [note]);
  }
  for (const [entityId, group] of byEntity) {
    const view = group[0].view();
    if (!view) continue;
    const parts = group.map(({ part }) => part), { store } = group[0];
    const held = view.getMutationsForEntity(entityId).filter((mutation) => covered(parts, mutation, view, store));
    noteOrigin(view, held.map(({ id }) => id), 'sent');
  }
}

/** The document took `part` of `entityId`: note it for every edit made so far that wrote it. */
export function noteSent(view: SentNote['view'], store: IfcDataStore, entityId: number, part: SentPart): void {
  const note = { view, store, entityId, part };
  if (collecting) collecting.push(note);
  else settle([note]);
}

/**
 * Note what `run` sends once it is through. Its edits may reach the model's view only at its end, and a send that fails
 * takes back what went before it: then, or when `kept` refuses the result, nothing is noted.
 */
export function noteSentTogether<T>(run: () => T, kept: (result: T) => boolean = () => true): T {
  const outer = collecting, mine: SentNote[] = [];
  collecting = mine;
  let result: T;
  try { result = run(); }
  finally { collecting = outer; }
  if (!kept(result)) return result;
  if (outer) outer.push(...mine);
  else settle(mine);
  return result;
}

/** Changes by others go into the same view as local edits. Note them as theirs. */
export function noteTheirs(viewOf: (modelId: string) => MutablePropertyView | null, handlers: RemoteApplyHandlers): RemoteApplyHandlers {
  const follow = <T>(modelId: string, run: () => T): T => {
    const view = viewOf(modelId), from = view?.getMutationCount() ?? 0;
    try { return run(); }
    finally { if (view) noteOrigin(view, view.getMutations(from).map(({ id }) => id), 'theirs'); }
  };
  const { onPsetDelete, onQsetDelete, onEntityDelete, onEntityCreate } = handlers;
  return {
    ...handlers,
    onProperty: (modelId, ...rest) => follow(modelId, () => handlers.onProperty(modelId, ...rest)),
    onPropertyDelete: (modelId, ...rest) => follow(modelId, () => handlers.onPropertyDelete(modelId, ...rest)),
    onAttribute: (modelId, ...rest) => follow(modelId, () => handlers.onAttribute(modelId, ...rest)),
    onPsetDelete: onPsetDelete && ((modelId, ...rest) => follow(modelId, () => onPsetDelete(modelId, ...rest))),
    onQsetDelete: onQsetDelete && ((modelId, ...rest) => follow(modelId, () => onQsetDelete(modelId, ...rest))),
    onEntityDelete: onEntityDelete && ((modelId, ...rest) => follow(modelId, () => onEntityDelete(modelId, ...rest))),
    onEntityCreate: onEntityCreate && ((target, ...rest) => {
      const write = follow(target.modelId, () => onEntityCreate(target, ...rest));
      return write && (() => follow(target.modelId, write));
    }),
  };
}

/** Whether the document took this edit, or it came from there. */
export const wasSent = (view: MutablePropertyView, id: string): boolean => origins.get(view)?.has(id) ?? false;

/** The edits in effect, from record `since` on, that the document does not hold. A Room layout step writes no IFC data. */
export function unsentEdits(view: MutablePropertyView, reverted: ReadonlySet<string>, since = 0): Mutation[] {
  const notes = origins.get(view);
  return view.getMutations(since).filter(({ id, type }) => type !== 'SESSION_EDIT' && !notes?.has(id) && !reverted.has(id));
}

interface EditPlace { group: string; set?: string; name?: string }

function placeOf(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): EditPlace {
  const { type, psetName: set, propName: name } = mutation;
  if (type.includes('QUANTITY')) return { group: 'quantity', set, name };
  if (type.includes('PROPERTY')) return { group: 'property', set, name };
  if (type.includes('ATTRIBUTE')) return { group: 'attribute', name: editedAttribute(mutation, view, store) };
  return { group: type };
}

const overlap = (a: EditPlace, b: EditPlace): boolean => a.group === b.group && a.set === b.set
  && (a.name === undefined || b.name === undefined || a.name === b.name);

const isWholeSetDelete = (mutation: Mutation): boolean =>
  (mutation.type === 'DELETE_PROPERTY_SET' || mutation.type === 'DELETE_QUANTITY_SET')
  && !mutation.setGlobalId && !mutation.besidePredefined;

const isMemberDelete = (mutation: Mutation): boolean =>
  mutation.type === 'DELETE_PROPERTY' || mutation.type === 'DELETE_QUANTITY';

const isSetRemoval = (mutation: Mutation): boolean =>
  mutation.type === 'DELETE_PROPERTY_SET' || mutation.type === 'DELETE_QUANTITY_SET'
  || mutation.type === 'DETACH_PROPERTY_SET' || mutation.type === 'DETACH_QUANTITY_SET';

const matchesSet = (mutation: Mutation, entityId: number, group: SetGroup, set: string): boolean =>
  mutation.entityId === entityId && mutation.psetName === set
  && mutation.type.includes(group === 'property' ? 'PROPERTY' : 'QUANTITY');

function scanSetEdits(
  mutations: readonly Mutation[],
  notes: ReadonlyMap<string, EditOrigin> | undefined,
  entityId: number,
  group: SetGroup,
  set: string,
  reverted: ReadonlySet<string>,
): { toDrop: string[]; lost: Mutation[] } {
  const toDrop: string[] = [];
  let lost: Mutation[] = [];
  for (const mutation of mutations) {
    if (reverted.has(mutation.id) || !matchesSet(mutation, entityId, group, set)) continue;
    const origin = notes?.get(mutation.id);
    if (origin === 'dropped') continue;
    if (origin === undefined) toDrop.push(mutation.id);
    if (isWholeSetDelete(mutation)) {
      lost = [];
    } else if (isMemberDelete(mutation)) {
      if (mutation.propName !== undefined) lost = lost.filter((each) => each.propName !== mutation.propName);
    } else if (origin === undefined && !isSetRemoval(mutation)) {
      lost.push(mutation);
    } else if (origin === 'sent' && mutation.propName !== undefined) {
      lost = lost.filter((each) => each.propName !== mutation.propName);
    }
  }
  return { toDrop, lost };
}

/**
 * Mark every active unsent edit in one set as dropped after a peer deleted the whole set (#15110).
 * Returns the unsent edits whose values or creations were lost (not ones already deleted locally).
 */
export function dropSetEdits(
  view: MutablePropertyView,
  entityId: number,
  group: SetGroup,
  set: string,
  reverted: ReadonlySet<string>,
): Mutation[] {
  const { toDrop, lost } = scanSetEdits(view.getMutations(), origins.get(view), entityId, group, set, reverted);
  if (toDrop.length > 0) noteOrigin(view, toDrop, 'dropped');
  return lost;
}

/**
 * Active unsent edits in `view` superseded by a remote whole-set deletion that was recorded without calling
 * `dropSetEdits` first. Matches `dropSetEdits` so live and rebuild report the exact same lost edits (#15110).
 */
export function droppedByRemoteSetDelete(view: MutablePropertyView, reverted: ReadonlySet<string>): Mutation[] {
  const notes = origins.get(view), all = view.getMutations(), lost: Mutation[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < all.length; index++) {
    const mutation = all[index];
    if (reverted.has(mutation.id) || notes?.get(mutation.id) !== 'theirs' || !isWholeSetDelete(mutation) || !mutation.psetName) continue;
    const group: SetGroup = mutation.type === 'DELETE_QUANTITY_SET' ? 'quantity' : 'property';
    for (const dropped of scanSetEdits(all.slice(0, index), notes, mutation.entityId, group, mutation.psetName, reverted).lost) {
      if (!seen.has(dropped.id)) { seen.add(dropped.id); lost.push(dropped); }
    }
  }
  return lost;
}

export interface CarriedEdit { mutation: Mutation; origin?: EditOrigin }

/**
 * What a rebuild must apply again, in order: every edit the document does not hold, and the later writes to the same
 * place, or an unsent edit would come back over a newer one. A peer's single-value change does not hide an unsent edit,
 * but a peer's whole-set deletion drops earlier edits in that set so the deleted set does not come back (#15110).
 */
export function editsToCarry(view: MutablePropertyView, store: IfcDataStore, reverted: ReadonlySet<string>): CarriedEdit[] {
  const unsent = new Set(unsentEdits(view, reverted).map(({ id }) => id));
  if (unsent.size === 0) return [];
  const notes = origins.get(view);
  let carried: CarriedEdit[] = [];
  const places = new Map<number, Array<{ place: EditPlace; local: boolean; unsent: boolean }>>();
  for (const mutation of view.getMutations()) {
    if (reverted.has(mutation.id)) continue;
    const origin = notes?.get(mutation.id);
    if (origin === 'dropped') continue;
    if (origin === undefined && !unsent.has(mutation.id)) continue;
    const own = places.get(mutation.entityId) ?? [];
    const place = placeOf(mutation, view, store);
    if (origin === 'theirs' && isWholeSetDelete(mutation)) {
      places.set(mutation.entityId, own.filter((each) => !overlap(each.place, place)));
      carried = carried.filter((each) => each.mutation.entityId !== mutation.entityId || !overlap(placeOf(each.mutation, view, store), place));
      continue;
    }
    if (origin !== undefined) {
      const earlier = own.filter((each) => overlap(each.place, place));
      if (earlier.length === 0 || (origin === 'theirs' && earlier.filter((each) => each.local).at(-1)?.unsent)) continue;
    }
    own.push({ place, local: origin !== 'theirs', unsent: origin === undefined });
    places.set(mutation.entityId, own);
    carried.push({ mutation, origin });
  }
  return carried;
}
