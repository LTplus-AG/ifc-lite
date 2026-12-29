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

import { propertyKey, quantityKey, type MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { RemoteApplyHandlers } from './mutation-bridge';
import { attributeNamesForStore, roomAttributeEntityType } from './schema-attribute-names';
import {
  collectDroppedRenameOps, createdMembers, isMemberDelete, isSetRemoval, isWholeSetDelete, matchesSet,
  type SetGroup,
} from './sent-rename-chains';
export type { SetGroup };

/** What a send put into the document. */
export type SentPart =
  | { kind: 'property'; set: string; name: string }
  | { kind: 'property-set'; set: string }
  | { kind: 'property-set-detach'; set: string; globalId: string; expressId?: number }
  | { kind: 'quantity'; set: string; name: string }
  | { kind: 'quantity-set'; set: string }
  | { kind: 'quantity-set-detach'; set: string; globalId: string; expressId?: number }
  | { kind: 'attribute'; name: string }
  | { kind: 'record' };

interface SentNote { view: () => MutablePropertyView | null; store: IfcDataStore; entityId: number; part: SentPart }
export type EditOrigin = 'sent' | 'theirs' | 'dropped';

const origins = new WeakMap<MutablePropertyView, Map<string, EditOrigin>>();
let collecting: SentNote[] | null = null;

const PROPERTY = 'bsi::ifc::prop::';
export const plainName = (name: string): string => name.startsWith(PROPERTY) ? name.slice(PROPERTY.length) : name;

/** The place of an attribute that the room changed; undefined for the class and the like, which concern the whole element. */
export const attributePlace = (attribute: string): EditPlace | undefined =>
  attribute.includes('::') && !attribute.startsWith(PROPERTY) ? undefined : { group: 'attribute', name: plainName(attribute) };

/** The attribute an edit writes, by name: a raw edit gives its place in the record instead. */
export function editedAttribute(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): string | undefined {
  const { attributeName, entityId } = mutation;
  if (attributeName?.[0] !== '@') return attributeName === undefined ? undefined : plainName(attributeName);
  const type = roomAttributeEntityType(store, view, entityId);
  return attributeNamesForStore(store, type)[Number(attributeName.slice(1))] ?? attributeName;
}

// Whole-set creations have one history ID but can reach the room in separate sends.
const sentMembers = new WeakMap<MutablePropertyView, Map<string, ReadonlySet<string>>>();

export function rememberSentMembers(view: MutablePropertyView, id: string, names: ReadonlySet<string>): void {
  let index = sentMembers.get(view);
  if (!index) sentMembers.set(view, index = new Map());
  index.set(id, names);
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
  const wholeQset = (): boolean => parts.some((part) => part.kind === 'quantity-set' && part.set === set);
  const detachedSet = (kind: 'property-set-detach' | 'quantity-set-detach'): boolean => parts.some((part) => (
    part.kind === kind
    && part.set === set
    && (part.expressId !== undefined && mutation.setExpressId !== undefined
      ? part.expressId === mutation.setExpressId
      : mutation.setGlobalId !== undefined && part.globalId === mutation.setGlobalId)
  ));
  const coveredCreated = (group: SetGroup): boolean => {
    const rows = createdMembers(mutation);
    if (!rows?.length) return false;
    const names = new Set(sentMembers.get(view)?.get(mutation.id));
    for (const { name } of rows) if (sent(group, name)) names.add(name);
    if (names.size) rememberSentMembers(view, mutation.id, names);
    return rows.every((row) => names.has(row.name));
  };
  switch (type) {
    case 'CREATE_ENTITY': case 'DELETE_ENTITY': return parts.some(({ kind }) => kind === 'record');
    case 'CREATE_PROPERTY': case 'UPDATE_PROPERTY': case 'DELETE_PROPERTY': return sent('property', propName) || wholeSet();
    case 'CREATE_PROPERTY_SET': return wholeSet() || coveredCreated('property');
    case 'DELETE_PROPERTY_SET': {
      if (wholeSet()) return true;
      const members = membersOf(mutation);
      return members.length > 0 && members.every((name) => sent('property', name));
    }
    case 'DETACH_PROPERTY_SET': return wholeSet() || detachedSet('property-set-detach');
    case 'CREATE_QUANTITY': case 'UPDATE_QUANTITY': case 'DELETE_QUANTITY': {
      if (wholeQset()) return true;
      if (propName !== undefined) return sent('quantity', propName);
      return coveredCreated('quantity');
    }
    case 'DELETE_QUANTITY_SET': {
      if (wholeQset()) return true;
      const members = membersOf(mutation);
      return members.length > 0 && members.every((name) => sent('quantity', name));
    }
    case 'DETACH_QUANTITY_SET': return wholeQset() || detachedSet('quantity-set-detach');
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

// History must never replay a change received from another editor.
export const sentByUs = (view: MutablePropertyView, id: string): boolean => origins.get(view)?.get(id) === 'sent';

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
  const { onPsetDelete, onQuantity, onQuantityDelete, onQsetDelete, onEntityDelete, onEntityCreate } = handlers;
  return {
    ...handlers,
    viewForModel: viewOf,
    onProperty: (modelId, ...rest) => follow(modelId, () => handlers.onProperty(modelId, ...rest)),
    onPropertyDelete: (modelId, ...rest) => follow(modelId, () => handlers.onPropertyDelete(modelId, ...rest)),
    onAttribute: (modelId, ...rest) => follow(modelId, () => handlers.onAttribute(modelId, ...rest)),
    onPsetDelete: onPsetDelete && ((modelId, ...rest) => follow(modelId, () => onPsetDelete(modelId, ...rest))),
    onQuantity: onQuantity && ((modelId, ...rest) => follow(modelId, () => onQuantity(modelId, ...rest))),
    onQuantityDelete: onQuantityDelete && ((modelId, ...rest) => follow(modelId, () => onQuantityDelete(modelId, ...rest))),
    onQsetDelete: onQsetDelete && ((modelId, ...rest) => follow(modelId, () => onQsetDelete(modelId, ...rest))),
    onEntityDelete: onEntityDelete && ((modelId, id) => {
      const view = viewOf(modelId);
      if (!view?.hasNewEntity(id)) return follow(modelId, () => onEntityDelete(modelId, id));
      // Removing an overlay creation purges its previous journal entries before
      // appending the deletion. The old length can now be past the new end.
      onEntityDelete(modelId, id);
      const last = view.getMutations(Math.max(0, view.getMutationCount() - 1))[0];
      if (last?.type === 'DELETE_ENTITY' && last.entityId === id) noteOrigin(view, [last.id], 'theirs');
    }),
    onEntityCreate: onEntityCreate && ((target, ...rest) => {
      const write = follow(target.modelId, () => onEntityCreate(target, ...rest));
      return write && (() => follow(target.modelId, write));
    }),
  };
}

/** Whether the document took this edit, or it came from there. */
export const wasSent = (view: MutablePropertyView, id: string): boolean => origins.get(view)?.has(id) ?? false;

/** Whether an earlier peer set deletion already dropped this unsent edit. */
export const wasDropped = (view: MutablePropertyView, id: string): boolean => origins.get(view)?.get(id) === 'dropped';

/** The edits in effect, from record `since` on, that the document does not hold. A Room layout step writes no IFC data. */
export function unsentEdits(view: MutablePropertyView, reverted: ReadonlySet<string>, since = 0): Mutation[] {
  const notes = origins.get(view);
  return view.getMutations(since).filter(({ id, type }) => type !== 'SESSION_EDIT' && !notes?.has(id) && !reverted.has(id));
}

export interface EditPlace { group: string; set?: string; name?: string }

/** The attribute, property, quantity or set an edit writes. A whole set has no `name`. */
export function placeOf(mutation: Mutation, view: MutablePropertyView, store: IfcDataStore): EditPlace {
  const { type, psetName: set, propName: name } = mutation;
  if (type.includes('QUANTITY')) return { group: 'quantity', set, name };
  if (type.includes('PROPERTY')) return { group: 'property', set, name };
  if (type.includes('ATTRIBUTE')) return { group: 'attribute', name: editedAttribute(mutation, view, store) };
  return { group: type };
}

export const overlap = (a: EditPlace, b: EditPlace): boolean => a.group === b.group && a.set === b.set
  && (a.name === undefined || b.name === undefined || a.name === b.name);

function pruneLostForCreate(
  lost: Map<string, Mutation>, mutation: Mutation, group: SetGroup, set: string,
): void {
  const after = mutation.setOverlay?.after;
  if (!after || after.kind !== group || after.setName !== set) {
    lost.clear();
    return;
  }
  if (!lost.size) return;
  const kept = new Set<string>();
  for (const [key, row] of after.entries) if (row.operation === 'SET') kept.add(key);
  const keyOf = group === 'property' ? propertyKey : quantityKey;
  for (const name of lost.keys()) if (!kept.has(keyOf(after.entityId, set, name))) lost.delete(name);
}

function scanOneSet(
  mutations: readonly Mutation[], view: MutablePropertyView, entityId: number, group: SetGroup, set: string,
  reverted: ReadonlySet<string>, toDrop: string[], onlyOps?: ReadonlySet<string>,
): Mutation[] {
  const lost = new Map<string, Mutation>(), notes = origins.get(view);
  for (const mutation of mutations) {
    if (reverted.has(mutation.id) || !matchesSet(mutation, entityId, group, set)) continue;
    const origin = notes?.get(mutation.id);
    if (origin === 'dropped') continue;
    const dropping = origin === undefined && (!onlyOps || (mutation.renamedPath !== undefined && onlyOps.has(mutation.renamedPath.operation)));
    if (dropping) toDrop.push(mutation.id);
    if (isWholeSetDelete(mutation)) { lost.clear(); continue; }
    const rows = createdMembers(mutation);
    if (rows && origin !== 'theirs') {
      pruneLostForCreate(lost, mutation, group, set);
      const sent = sentMembers.get(view)?.get(mutation.id);
      for (const row of rows) {
        if (!dropping || sent?.has(row.name)) { lost.delete(row.name); continue; }
        lost.set(row.name, { ...mutation, propName: row.name, newValue: row.value,
          valueType: row.type, dataType: row.dataType, quantityType: row.quantityType, unit: row.unit });
      }
      continue;
    }
    const name = mutation.propName;
    if (name === undefined) continue;
    if (dropping && !isMemberDelete(mutation) && !isSetRemoval(mutation)) lost.set(name, mutation);
    else if (isMemberDelete(mutation) || origin === 'sent' || (onlyOps && origin === undefined && !isSetRemoval(mutation))) lost.delete(name);
  }
  return [...lost.values()];
}

function scanSetEdits(
  mutations: readonly Mutation[], view: MutablePropertyView, entityId: number, group: SetGroup, set: string,
  reverted: ReadonlySet<string>, siblingDrops?: Mutation[],
): { toDrop: string[]; lost: Mutation[] } {
  const toDrop: string[] = [], notes = origins.get(view), sentById = sentMembers.get(view);
  const droppedOps = collectDroppedRenameOps(
    mutations, (id) => notes?.get(id), entityId, group, set, reverted, (id) => sentById?.get(id),
  );
  const lost = scanOneSet(mutations, view, entityId, group, set, reverted, toDrop);
  if (droppedOps.size > 0) {
    // Drop unsent sibling halves of directly and transitively affected cross-set
    // renames so rebuild never sees a lone `renamedPath` or missing chain source.
    const siblings = new Set<string>();
    const token = group === 'property' ? 'PROPERTY' : 'QUANTITY';
    for (const m of mutations) {
      if (!reverted.has(m.id) && m.entityId === entityId && m.psetName && m.psetName !== set
        && m.type.includes(token) && notes?.get(m.id) === undefined && m.renamedPath && droppedOps.has(m.renamedPath.operation)) {
        siblings.add(m.psetName);
        siblingDrops?.push(m);
      }
    }
    for (const sibling of siblings) lost.push(...scanOneSet(mutations, view, entityId, group, sibling, reverted, toDrop, droppedOps));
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
  priorHistory?: readonly Mutation[],
  siblingDrops?: Mutation[],
): Mutation[] {
  const history = priorHistory ?? view.getMutations();
  const { toDrop, lost } = scanSetEdits(history, view, entityId, group, set, reverted, siblingDrops);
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
    for (const dropped of scanSetEdits(all.slice(0, index), view, mutation.entityId, group, mutation.psetName, reverted).lost) {
      const key = JSON.stringify([dropped.id, dropped.propName]);
      if (!seen.has(key)) { seen.add(key); lost.push(dropped); }
    }
  }
  return lost;
}

export interface CarriedEdit { mutation: Mutation; origin?: EditOrigin; sentNames?: ReadonlySet<string> }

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
  const places = new Map<number, Array<{ place: EditPlace; local: boolean; unsent: boolean; renameOp?: string }>>();
  const all = view.getMutations();
  for (let index = 0; index < all.length; index++) {
    const mutation = all[index];
    if (reverted.has(mutation.id)) continue;
    const origin = notes?.get(mutation.id);
    if (origin === 'dropped') continue;
    if (origin === undefined && !unsent.has(mutation.id)) continue;
    const own = places.get(mutation.entityId) ?? [];
    const place = placeOf(mutation, view, store);
    if (origin === 'theirs' && isWholeSetDelete(mutation) && mutation.psetName) {
      const group: SetGroup = mutation.type === 'DELETE_QUANTITY_SET' ? 'quantity' : 'property';
      const sentById = sentMembers.get(view);
      const droppedOps = collectDroppedRenameOps(
        all.slice(0, index), (id) => notes?.get(id), mutation.entityId, group, mutation.psetName, reverted, (id) => sentById?.get(id),
      );
      places.set(mutation.entityId, own.filter((each) => !overlap(each.place, place) && !(each.unsent && each.renameOp && droppedOps.has(each.renameOp))));
      carried = carried.filter((each) => each.mutation.entityId !== mutation.entityId
        || (!overlap(placeOf(each.mutation, view, store), place)
          && !(each.origin === undefined && each.mutation.renamedPath && droppedOps.has(each.mutation.renamedPath.operation))));
      continue;
    }
    if (origin !== undefined) {
      const earlier = own.filter((each) => overlap(each.place, place));
      if (earlier.length === 0 || (origin === 'theirs' && earlier.filter((each) => each.local).at(-1)?.unsent)) continue;
    }
    own.push({ place, local: origin !== 'theirs', unsent: origin === undefined, renameOp: mutation.renamedPath?.operation });
    places.set(mutation.entityId, own);
    const sentNames = sentMembers.get(view)?.get(mutation.id);
    carried.push({ mutation, origin, ...(sentNames && { sentNames }) });
  }
  // Any carried `sent` rename half lacking its partner on the same entity (partner
  // dropped live, dropped above, or sent without overlapping an unsent edit) must
  // replay as a plain write so it cannot poison another owner's rename group.
  const opCounts = new Map<string, number>();
  for (const { mutation } of carried) {
    if (!mutation.renamedPath) continue;
    const key = `${mutation.entityId}:${mutation.renamedPath.operation}`;
    opCounts.set(key, (opCounts.get(key) ?? 0) + 1);
  }
  return carried.map((each) => {
    const { mutation, origin } = each;
    if (origin !== 'sent' || !mutation.renamedPath) return each;
    if (opCounts.get(`${mutation.entityId}:${mutation.renamedPath.operation}`) === 2) return each;
    const { renamedPath: _rp, propertyRename: _pr, renameRemoval: _rr, ...plain } = mutation;
    return { ...each, mutation: plain };
  });
}
