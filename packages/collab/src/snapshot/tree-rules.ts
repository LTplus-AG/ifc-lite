/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Where an element goes that several people moved at once (#14789), for who settles it in the document (the viewer's
 * `room-tree-reconcile.ts`) and for who only reads it (`tree-conflict.ts`).
 *
 * A snapshot has only the outcome of what everyone did. The document also has what each seed wrote, the notes of
 * `child-history.ts`, and which value was written over which other one: the same for all who have the same changes.
 */

import { blake3Digest } from '@ifc-lite/ifcx';
import * as Y from 'yjs';
import { childHistoryMap } from '../doc/child-history.js';
import { getEntity } from '../doc/entity-core.js';
import { slotIdOfPath } from '../doc/model-slot.js';
import { ENTITY_KEY } from '../doc/schema.js';
import { referencePaths } from './relation-children.js';

const RELATING = 'bsi::ifc::prop::RelatingStructure';
const FOLLOWED_RELATING_PREFIX = 'ifc-lite::followedRelating:';
const GUID_DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';

const followedKey = (client: number, holder: string): string => `${FOLLOWED_RELATING_PREFIX}${client}:${holder}`;
const isItemId = (value: unknown): value is readonly [number, number] =>
  Array.isArray(value) && value.length === 2 && Number.isInteger(value[0]) && Number.isInteger(value[1]);

export const smallest = (paths: Iterable<string>): string => [...paths].reduce((least, path) => (path < least ? path : least));

export function winningHolder(holders: ReadonlySet<string>, records: ReadonlyArray<{ parent?: string; contains: boolean }>): string {
  const saidBy = (among: typeof records) => among.flatMap(({ parent }) => (parent !== undefined && holders.has(parent) ? [parent] : []));
  const contained = saidBy(records.filter(({ contains }) => contains)), said = saidBy(records);
  return smallest(contained.length > 0 ? contained : said.length > 0 ? said : holders);
}

/** Where everyone puts the record that contains `child` in `holder`: in the same model, under a GlobalId made from both. */
export function containmentPath(holder: string, child: string, isTaken: (path: string) => boolean): string {
  const slot = slotIdOfPath(holder);
  for (let attempt = 0; ; attempt++) {
    let bits = BigInt(`0x${blake3Digest(JSON.stringify([holder, child, attempt])).slice(7, 39)}`), guid = '';
    for (let digit = 0; digit < 22; digit++, bits >>= 6n) guid = GUID_DIGITS[Number(bits & 63n)] + guid;
    const path = slot === null ? `/${guid}` : `/${slot}/${guid}`;
    if (!isTaken(path)) return path;
  }
}

/** The first OwnerHistory that is in the model of `place`: another model has other people and applications. */
export function historyFor(place: string, candidates: Iterable<unknown>): unknown {
  for (const history of candidates) {
    const paths = referencePaths(history);
    if (paths.length > 0 && paths.every((path) => slotIdOfPath(path) === slotIdOfPath(place))) return history;
  }
  return undefined;
}

export function roomTreeRules(doc: Y.Doc) {
  const part = (path: string, key: string): Y.Map<unknown> | undefined => {
    const value = getEntity(doc, path)?.get(key);
    return value instanceof Y.Map ? value : undefined;
  };
  const metaOf = (path: string, key: string): unknown => part(path, ENTITY_KEY.META)?.get(key);
  const isNoted = (holder: string, name: string, child: string): boolean =>
    childHistoryMap(doc).get(JSON.stringify([holder, name, child])) === false;
  const isRecordOnly = ({ path, parent, children }: { path: string; parent?: string; children: Iterable<string> }): boolean => {
    const said = part(path, ENTITY_KEY.ATTRIBUTES)?._map.get(RELATING);
    if (!said || parent === undefined) return false;
    // Who also moved an edge there does write them, and did not know of this one.
    const listed = new Set<unknown>(children);
    for (const edge of part(parent, ENTITY_KEY.CHILDREN)?._map.values() ?? []) {
      if (!edge.deleted && edge.id.client === said.id.client && listed.has(edge.content.getContent()[0])) return false;
    }
    return true;
  };
  return {
    slotIdOfPath, referencePaths, smallest, winningHolder, containmentPath, historyFor,
    /** Whether someone added the entity in the session. Only the seeds say which schema an entity is from. */
    isAdded: (path: string): boolean => metaOf(path, 'schemaVersion') === undefined && metaOf(path, 'ifc-lite::sourceExpressId') === undefined,
    /** Whether that edge of an element from a STEP file was written in the session. An IFCX seed can leave the same note. */
    isPlaced: (holder: string, name: string, child: string): boolean => metaOf(child, 'schemaVersion') !== 'ifc5' && isNoted(holder, name, child),
    /** Whether the writer who set `RelatingStructure` on this containment record wrote no matching child edge on its parent. */
    isRecordOnly,
    /** Remember which `RelatingStructure` item a reconciled edge matches, without rewriting `RelatingStructure` itself. */
    noteFollowed(recordPath: string, holder: string, name: string): void {
      const said = part(recordPath, ENTITY_KEY.ATTRIBUTES)?._map.get(RELATING);
      const placed = part(holder, ENTITY_KEY.CHILDREN)?._map.get(name);
      const meta = part(recordPath, ENTITY_KEY.META);
      if (!said || said.deleted || !placed || placed.deleted || !meta) return;
      const key = followedKey(placed.id.client, holder);
      if (said.id.client === placed.id.client) {
        if (meta.has(key)) meta.delete(key);
        return;
      }
      const current = meta.get(key);
      if (isItemId(current) && current[0] === said.id.client && current[1] === said.id.clock) return;
      meta.set(key, [said.id.client, said.id.clock]);
    },
    /** Whether a containment record was given another parent by someone who knew the edge, but whose viewer writes none. */
    isMovedAfter(
      record: { path: string; parent?: string; children: Iterable<string> }, holder: string, name: string, child: string,
      recordOnly?: boolean,
    ): boolean {
      const said = part(record.path, ENTITY_KEY.ATTRIBUTES)?._map.get(RELATING), placed = part(holder, ENTITY_KEY.CHILDREN)?._map.get(name);
      if (!said || !placed || record.parent === undefined) return false;
      if (recordOnly === false) return false;
      if (recordOnly === undefined && !isRecordOnly(record)) return false;
      const rawFollowed = metaOf(record.path, followedKey(placed.id.client, holder));
      const followed = isItemId(rawFollowed) ? rawFollowed : undefined;
      // A value has the one it replaced to its left. One written at the same time stands there too, but is not its origin.
      for (let at: Y.Item = said; at.left && at.origin && Y.compareIDs(at.origin, at.left.lastId); at = at.left) {
        if (at.left.id.client === placed.id.client
          || (followed !== undefined && at.left.id.client === followed[0] && at.left.id.clock === followed[1])
          || !isNoted(holder, name, child)) return true;
      }
      return false;
    },
  };
}
