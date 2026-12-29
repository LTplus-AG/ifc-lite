/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * After a change by someone else: put each element that several people moved at once in one place, with the
 * relationship records saying the same as the tree (#14789).
 *
 * Everyone comes to the same answer (`tree-rules.ts` in `@ifc-lite/collab`), so it does not matter who writes it first, or that several
 * do. Someone who may not edit writes nothing, and has the answer in their own view of the model only.
 */

import type { CollabSession } from '@ifc-lite/collab';
import type { ViewerState } from '@/store/index.js';
import { entityForPath } from './entity-paths';
import type { CollabDocApi, RemoteApplyHandlers, RoomEntityResolver } from './mutation-bridge';
import { remoteEntityDefinition } from './remote-entity-definition';
import { attemptNewElement, guardTombstonedWrites } from './remote-write-guard';
import { roomEntityTargetForPath } from './room-model-target';
import {
  CONTAINMENT_CLASS, OWNER_HISTORY, PROPERTY, REFERENCE, RoomTreeIndex, type RoomDoc, type RoomEvents, type TreeDelta, type TreeRecord,
} from './room-tree-index';
import { ifcClassUri } from './schema-attribute-names';
import type { CollabAttempt, CollabAttemptApis } from './session-attempt';

/** Not an origin that undo follows: what is put right here is nobody's own edit. */
const TREE_RECONCILE_ORIGIN = Symbol.for('@ifc-lite/collab/tree-reconcile-origin');

interface Edge { readonly holder: string; readonly name: string }
type RecordEdit =
  | { readonly kind: 'set'; readonly path: string; readonly name: string; readonly value: unknown }
  | { readonly kind: 'delete'; readonly path: string }
  | { readonly kind: 'create'; readonly path: string; readonly attributes: Readonly<Record<string, unknown>> };

interface Plan {
  readonly keep: Array<Edge & { readonly child: string }>;
  readonly cut: Edge[];
  readonly records: RecordEdit[];
  readonly followed: Array<Edge & { readonly path: string }>;
}

const RELATING = `${PROPERTY}RelatingStructure`;

function planFor(index: RoomTreeIndex, { touched, named }: TreeDelta): Plan {
  const plan: Plan = { keep: [], cut: [], records: [], followed: [] };
  const leaving = new Map<TreeRecord, Set<string>>(), created: RecordEdit[] = [], taken = new Set<string>();
  const letGo = (record: TreeRecord, child: string): void => {
    leaving.set(record, (leaving.get(record) ?? new Set<string>()).add(child));
  };
  const followed = new Map<string, Edge & { readonly path: string }>();
  const noteFollowed = (path: string, holder: string, name: string): void => {
    const key = JSON.stringify([path, holder]);
    if (!followed.has(key)) followed.set(key, { path, holder, name });
  };
  const recordOnlyCache = new Map<TreeRecord, boolean>();
  const isRecordOnly = (record: TreeRecord): boolean => {
    const cached = recordOnlyCache.get(record);
    if (cached !== undefined) return cached;
    const result = index.rules.isRecordOnly(record);
    recordOnlyCache.set(record, result);
    return result;
  };
  let others: unknown[] | undefined;
  const { containmentPath, historyFor, referencePaths, smallest, winningHolder } = index.rules;

  for (const child of [...touched].sort()) {
    const held = index.holdersOf(child);
    if (!index.has(child)) continue;
    const records = index.recordsOf(child), holders = new Set(held.keys()), lost = held.size === 0;
    // Two people can each remove the edge that the other keeps. The records still say where the element was put.
    if (lost && index.wasMoved(child)) for (const { contains, parent } of records) if (contains && parent !== undefined) holders.add(parent);
    if (holders.size === 0) {
      // One added in the session has no edge: its records alone say where it is.
      const contained = records.filter(({ contains }) => contains);
      if (contained.length >= 2 && contained.some(({ path }) => index.rules.isAdded(path))) {
        const place = smallest(contained.flatMap(({ parent }) => parent ?? []));
        const winner = smallest(contained.filter(({ parent }) => parent === place).map(({ path }) => path));
        for (const record of contained) if (record.path !== winner) letGo(record, child);
      }
      continue;
    }
    const conflict = lost || holders.size > 1;
    if (conflict && !index.wasMoved(child)) continue;

    // A batch may include both competing edges and a record-only move that followed one of them.
    // Check that history before pruning either edge, even when the other still has a matching record.
    const first = smallest(holders);
    const later = !lost && named.has(child) && !index.isSpatial(child)
      && (conflict || !records.some(({ parent }) => parent === first))
      ? records.filter((record) => record.contains
        && [...holders].some((holder) => holder !== record.parent && index.isSpatial(holder) && index.isMovedAfter(record, holder, child, true))
        && isRecordOnly(record))
      : [];
    const place = later.length > 0 ? smallest(later.flatMap(({ parent }) => parent ?? []))
      : conflict ? winningHolder(holders, records) : first;
    // Two editors can split the same child into different records on the very same storey.
    // Keep one membership by path, leaving the other members of each record alone.
    const memberships = records.filter(({ contains, parent }) => contains && parent === place);
    const duplicate = memberships.length > 1 && (conflict || later.length > 0 || index.wasMoved(child));
    const winner = duplicate ? smallest(memberships.map(({ path }) => path)) : undefined;
    if (conflict || later.length > 0) {
      const names = held.get(place);
      const kept = !names ? index.freeName(place, child) : names.has(child) ? child : smallest(names);
      // Written anew, so that someone who removes an older copy of it at the same time does not leave the element nowhere.
      plan.keep.push({ holder: place, name: kept, child });
      for (const [holder, own] of held) for (const name of own) if (holder !== place || name !== kept) plan.cut.push({ holder, name });
      // Mark only surviving versions, without rewriting RelatingStructure itself.
      for (const { path } of memberships) if (winner === undefined || path === winner) noteFollowed(path, place, kept);
    }
    if (winner !== undefined) {
      for (const record of memberships) if (record.path !== winner) letGo(record, child);
      // Even without an edge rewrite, the winning edge and record may have different writers.
      if (!conflict && later.length === 0) for (const name of held.get(place) ?? []) noteFollowed(winner, place, name);
    }
    const contained = index.isSpatial(place) && !index.isSpatial(child);
    // Someone who sends an edge alone leaves the record as it is, for others to undo what they did with it.
    const judged = conflict || named.has(child);
    const wrong = records.filter(({ parent, contains }) => judged && parent !== place
      && (contains ? contained || holders.size > 1 : parent !== undefined && holders.has(parent)));
    for (const record of wrong) letGo(record, child);
    if (!contained || records.some(({ parent }) => parent === place)) continue;
    const stale = wrong.filter(({ contains }) => contains);
    if (stale.length === 0 && !index.isBare(place, child)) continue;
    const path = containmentPath(place, child, (candidate) => index.has(candidate) || taken.has(candidate));
    const history = historyFor(place, [...stale.map((record) => record.history), index.attribute(child, OWNER_HISTORY)])
      ?? historyFor(place, others ??= index.histories());
    taken.add(path);
    created.push({
      kind: 'create', path, attributes: {
        [`${PROPERTY}RelatedElements`]: [{ [REFERENCE]: child }],
        [RELATING]: { [REFERENCE]: place },
        ...(history === undefined ? {} : { [OWNER_HISTORY]: history }),
      },
    });
  }

  for (const [{ path, listed }, children] of leaving) {
    const items = index.attribute(path, listed);
    const left = (Array.isArray(items) ? items : [items]).filter((item) => !referencePaths(item).some((one) => children.has(one)));
    // A relationship of nothing is no valid record, and later moves are refused for a model that has one.
    plan.records.push(left.length === 0 ? { kind: 'delete', path } : { kind: 'set', path, name: listed, value: left });
  }
  plan.followed.push(...followed.values());
  plan.records.push(...created);
  return plan;
}

interface RoomTreeReconcileOptions {
  readonly tree: CollabAttemptApis['tree'];
  readonly docApi: Pick<CollabDocApi, 'createEntity' | 'setAttribute' | 'deleteEntity'>;
  readonly canEdit: () => boolean;
  /** False while the room is still coming in: what is in it then is read, not judged. */
  readonly isReady: () => boolean;
  /** Changes by someone else to the open model, and which model a room path belongs to. */
  readonly handlers: RemoteApplyHandlers;
  readonly resolve: RoomEntityResolver;
}

function writePlan(
  doc: RoomDoc, { keep, cut, records, followed }: Plan, { tree, docApi }: RoomTreeReconcileOptions, rules: RoomTreeIndex['rules'],
): void {
  doc.transact(() => {
    for (const { holder, name, child } of keep) tree.setChild(doc, holder, name, child);
    for (const { holder, name } of cut) tree.removeChild(doc, holder, name);
    for (const edit of records) {
      if (edit.kind === 'delete') docApi.deleteEntity(doc, edit.path);
      else if (edit.kind === 'set') docApi.setAttribute(doc, edit.path, edit.name, edit.value);
      else docApi.createEntity(doc, edit.path, {
        ifcClass: CONTAINMENT_CLASS, stampCreatedAt: false,
        // Whole, like the records that a move adds: the IFC download of someone who joined can have it (#14903).
        meta: { 'ifc-lite::stepRecord': 1 },
        attributes: { 'bsi::ifc::class': { code: CONTAINMENT_CLASS, uri: ifcClassUri(CONTAINMENT_CLASS) }, ...edit.attributes },
      });
    }
    for (const { path, holder, name } of followed) rules.noteFollowed(path, holder, name);
  }, TREE_RECONCILE_ORIGIN);
}

/** What the room now says of the records, in the open model too: the file that is saved is written from there. */
function showRecords(doc: RoomDoc, replaced: ReadonlySet<string>, records: readonly RecordEdit[], options: RoomTreeReconcileOptions): void {
  const { handlers, resolve } = options;
  const create = (path: string, ifcClass: string, attributes: Readonly<Record<string, unknown>>, sourceId?: number): void => {
    const target = resolve(path);
    if (target) attemptNewElement(handlers, path, () => { handlers.onEntityCreate?.(target, path, ifcClass, attributes, sourceId)?.(); });
  };
  /** The element at `path` in the open model. A model that has none is being built from the room, records included. */
  const shown = (path: string): { modelId: string; id: number } | null => {
    const target = resolve(path), id = target && entityForPath(target.store, path);
    return target && id !== null && !handlers.isLocallyDeleted(target.modelId, id) ? { modelId: target.modelId, id } : null;
  };
  for (const path of replaced) {
    const definition = remoteEntityDefinition(doc.getMap('entities').get(path)), at = shown(path);
    if (!definition) continue;
    if (!at) create(path, definition.ifcClass, definition.attributes, definition.sourceExpressId);
    else for (const [name, value] of Object.entries(definition.attributes)) handlers.onAttribute(at.modelId, at.id, name, value);
  }
  for (const edit of records) {
    if (edit.kind === 'create') { create(edit.path, CONTAINMENT_CLASS, edit.attributes); continue; }
    const at = shown(edit.path);
    if (!at) continue;
    if (edit.kind === 'delete') handlers.onEntityDelete?.(at.modelId, at.id);
    else handlers.onAttribute(at.modelId, at.id, edit.name, edit.value);
  }
}

/** Follow the changes of `doc`. Attach after what applies them to the open model. Returns what stops it. */
function watchRoomTreeReconcile(doc: RoomDoc, options: RoomTreeReconcileOptions): () => void {
  const entities = doc.getMap<unknown>('entities'), index = new RoomTreeIndex(doc, options.tree.roomTreeRules(doc));
  const observer = (events: RoomEvents, { local }: { local: boolean }): void => {
    const delta = index.apply(events);
    // One's own edits have the tree and the records right already, this one's included.
    if (local || !options.isReady()) return;
    const plan = planFor(index, delta);
    if (plan.keep.length + plan.cut.length + plan.records.length + plan.followed.length > 0 && options.canEdit()) {
      writePlan(doc, plan, options, index.rules);
    }
    showRecords(doc, delta.replaced, plan.records, options);
  };
  entities.observeDeep(observer);
  return () => { entities.unobserveDeep(observer); index.detach(); };
}

/** For a session of the viewer: `theirs` is what applies changes by others to its models. */
export function attachRoomTreeReconcile(
  attempt: CollabAttempt, session: CollabSession, { tree, doc: docApi }: CollabAttemptApis, get: () => ViewerState, theirs: RemoteApplyHandlers,
): void {
  attempt.onRetire(watchRoomTreeReconcile(session.doc, {
    tree, docApi,
    canEdit: () => get().canCollabEdit(),
    isReady: () => attempt.live && get().collabSession === session,
    handlers: guardTombstonedWrites(theirs),
    resolve: (path) => roomEntityTargetForPath(get(), path),
  }));
}
