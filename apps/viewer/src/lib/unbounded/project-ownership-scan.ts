/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which `IfcProject` owns each element of a streamed file with several projects
 * (#14634). The rule is `resolveOwningIfcProjectId`, as for a parsed file. This
 * reads the relations it follows, which a streamed file has only on disk, and
 * keeps them as pairs of ids.
 */

import { RelationshipType } from '@ifc-lite/data';
import { extractRelFast, REL_TYPE_MAP, resolveOwningIfcProjectId, type RelatedLookup } from '@ifc-lite/parser';
import { scanStepRecordsBytesWithState } from './step-record-decode.js';
import type { UnboundedFileReader } from './step-record-fetch.js';
import { skipStepTriviaBytes } from './step-record-lexing.js';

const WINDOW = 8 * 1024 * 1024;
/** A record that goes on over several windows. A longer one is not read, and the projects are not told apart. */
const MAX_OPEN_BYTES = 64 * 1024 * 1024;
/** Eight bytes each. A file with more relations than this is drawn in one unit, as before. */
export const MAX_OWNERSHIP_EDGES = 2 ** 25;
/** Parents whose project is remembered. A city model can have one for each element. */
const MAX_REMEMBERED = 2 ** 18;

/** Pairs of ids, looked up by the first one once they are sorted. */
class IdPairs {
  private words = new Uint32Array(2048);
  length = 0;

  add(key: number, value: number): void {
    if (2 * this.length === this.words.length) {
      const grown = new Uint32Array(2 * this.words.length);
      grown.set(this.words);
      this.words = grown;
    }
    // Little-endian, so that the key decides the order of the 64-bit number.
    this.words[2 * this.length] = value;
    this.words[2 * this.length + 1] = key;
    this.length++;
  }

  sort(): void { new BigUint64Array(this.words.buffer, 0, this.length).sort(); }

  keyAt(i: number): number { return this.words[2 * i + 1]!; }

  valuesOf(key: number): number[] {
    let lo = 0, hi = this.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.keyAt(mid) < key) lo = mid + 1;
      else hi = mid;
    }
    const values: number[] = [];
    for (; lo < this.length && this.keyAt(lo) === key; lo++) values.push(this.words[2 * lo]!);
    return values;
  }
}

type Direction = Parameters<RelatedLookup['getRelated']>[2];
const projectIndex = (projects: readonly number[]) => ({ byId: new Map<number, never>(), byType: new Map([['IFCPROJECT', [...projects]]]) });

/** The relations the rule follows, asked of the rule itself. `placing` are those it tries before the type of an element. */
function followedRelations(): { directions: Map<RelationshipType, Direction>; placing: Set<RelationshipType> } {
  const directions = new Map<RelationshipType, Direction>(), placing = new Set<RelationshipType>();
  resolveOwningIfcProjectId(projectIndex([1, 2]), {
    getRelated(_id, type, direction) {
      directions.set(type, direction);
      if (!directions.has(RelationshipType.DefinesByType)) placing.add(type);
      return [];
    },
  }, 3);
  return { directions, placing };
}

export interface OwnershipEdges {
  /** For each relation, from an entity to what the rule climbs to. For a type: from the occurrence to its type. */
  byType: ReadonlyMap<RelationshipType, IdPairs>;
  placing: ReadonlySet<RelationshipType>;
}

/** The upper-case keyword of the record at `start`, when it is that of a relationship. */
function relationKeyword(bytes: Uint8Array, start: number, end: number): string | undefined {
  let at = start + 1;
  while (at < end && bytes[at] !== 61 && bytes[at] !== 47) at++;
  at = skipStepTriviaBytes(bytes, skipStepTriviaBytes(bytes, at) + 1);
  // IFCREL, in either case.
  if ((bytes[at + 3]! | 32) !== 114 || (bytes[at + 4]! | 32) !== 101 || (bytes[at + 5]! | 32) !== 108) return undefined;
  let keyword = '';
  for (let code = bytes[at]!; (code | 32) >= 97 && (code | 32) <= 122; code = bytes[++at]!) keyword += String.fromCharCode(code & ~32);
  return keyword;
}

class EdgeCollector {
  private readonly followed = followedRelations();
  private readonly byType = new Map([...this.followed.directions.keys()].map(type => [type, new IdPairs()]));
  count = 0;

  /** The record at `from`, if it is a relation that the rule follows. */
  add(bytes: Uint8Array, from: number, to: number): void {
    const keyword = relationKeyword(bytes, from, to);
    const type = keyword === undefined ? undefined : REL_TYPE_MAP[keyword];
    const direction = type === undefined ? undefined : this.followed.directions.get(type);
    if (keyword === undefined || type === undefined || !direction) return;
    const relation = extractRelFast(bytes, from, to - from, keyword);
    if (!relation) return;
    const pairs = this.byType.get(type)!, towardsRelated = direction === 'forward' && type !== RelationshipType.DefinesByType;
    for (const related of relation.relatedObjects) {
      if (towardsRelated) pairs.add(relation.relatingObject, related);
      else pairs.add(related, relation.relatingObject);
    }
    this.count += relation.relatedObjects.length;
  }

  finish(): OwnershipEdges {
    for (const pairs of this.byType.values()) pairs.sort();
    return { byType: this.byType, placing: this.followed.placing };
  }
}

/** Read the whole of `file` once. `null` when it has more relations, or a longer record, than can be kept. */
export async function readOwnershipEdges(file: UnboundedFileReader, maxEdges = MAX_OWNERSHIP_EDGES): Promise<OwnershipEdges | null> {
  const edges = new EdgeCollector();
  let open: Uint8Array = new Uint8Array(), started = false, inData = false, inComment = false;
  for (let start = 0; start < file.size; start += WINDOW) {
    const read = new Uint8Array(await file.slice(start, Math.min(start + WINDOW, file.size)).arrayBuffer());
    let bytes = read;
    if (open.length) {
      bytes = new Uint8Array(open.length + read.length);
      bytes.set(open);
      bytes.set(read, open.length);
    }
    const { resume } = scanStepRecordsBytesWithState(bytes, {
      captureHeaderSchema: !started, initialInData: inData, initialInComment: inComment, initialAtRecordBoundary: true,
      onSpan(_id, from, to) {
        edges.add(bytes, from, to);
        return edges.count > maxEdges;
      },
    });
    if (edges.count > maxEdges) return null;
    started ||= resume.inData;
    // Until DATA, the whole header is read again.
    if (started) ({ inData, inComment } = resume);
    open = bytes.slice(started ? resume.at : 0);
    if (open.length > MAX_OPEN_BYTES) return null;
  }
  return edges.finish();
}

/** What the start and the end of a file tell. `preceding` are the three bytes before `tail`, which can begin anywhere. */
export function readPartialEdges(head: Uint8Array, tail: Uint8Array, preceding: Uint8Array): OwnershipEdges {
  const edges = new EdgeCollector();
  scanStepRecordsBytesWithState(head, { captureHeaderSchema: true, onSpan(_id, from, to) { edges.add(head, from, to); return false; } });
  // It may begin inside a text, and then what looks like a relation may be one: with its first line, or without it, the
  // quotes have to work out to the end.
  for (const from of [0, tail.indexOf(0x0a) + 1]) {
    const bytes = tail.subarray(from), spans: number[] = [];
    const { endedInQuote, endedInComment, unquotedPageOperand, strayQuotes } = scanStepRecordsBytesWithState(bytes, {
      initialPagePrefix: from ? undefined : preceding, onSpan(_id, start, end) { spans.push(start, end); return false; },
    });
    if (endedInQuote || endedInComment || unquotedPageOperand || strayQuotes) continue;
    for (let i = 0; i < spans.length; i += 2) edges.add(bytes, spans[i]!, spans[i + 1]!);
    break;
  }
  return edges.finish();
}

/** `ids` are the projects and every entity that a relation leads from, ascending. Any other entity belongs to the first project. */
export interface OwnedEntities { ids: Uint32Array; classes: Uint16Array }

/**
 * The class of each entity's project. `projects` are in the order of the file, and `classes` has one entry for each.
 * `partial` leaves out what the relations at hand do not place in a project, or in one without a class: more of the file
 * may. `onProgress` is called now and then, as a large file takes a while.
 */
export function classifyOwners(
  { byType, placing }: OwnershipEdges, projects: readonly number[], classes: readonly (number | undefined)[],
  { partial = false, onProgress }: { partial?: boolean; onProgress?: () => void } = {},
): OwnedEntities {
  const all = new Uint32Array([...byType.values()].reduce((sum, pairs) => sum + pairs.length, projects.length));
  all.set(projects);
  let count = projects.length;
  for (const pairs of byType.values()) for (let i = 0; i < pairs.length; i++) all[count++] = pairs.keyAt(i);
  all.sort();
  count = 0;
  for (const id of all) if (!count || all[count - 1] !== id) all[count++] = id;
  const ids = all.slice(0, count), owned = new Uint16Array(count);

  const index = projectIndex(projects), classByProject = new Map(projects.map((id, i) => [id, classes[i]!]));
  let start = 0;
  const related: RelatedLookup = {
    // The geometry engine asks for the type of the element itself only, not of what it is part of.
    getRelated: (id, type) => type === RelationshipType.DefinesByType && id !== start ? [] : byType.get(type)?.valuesOf(id) ?? [],
  };
  const places: RelatedLookup = { getRelated: (id, type) => placing.has(type) ? byType.get(type)?.valuesOf(id) ?? [] : [] };
  const placed = new Map<number, number | undefined>();
  /** The project above a place, by its place alone. */
  const ownerOfPlace = (id: number): number | undefined => {
    if (classByProject.has(id)) return id;
    if (placed.has(id)) return placed.get(id);
    if (placed.size >= MAX_REMEMBERED) placed.clear();
    const owner = resolveOwningIfcProjectId(index, places, id);
    placed.set(id, owner);
    return owner;
  };
  let kept = 0;
  for (let i = 0; i < count; i++) {
    const id = start = ids[i]!;
    if (i % 65_536 === 0) onProgress?.();
    let parent: number | undefined, several = false;
    for (const type of placing) {
      for (const next of byType.get(type)!.valuesOf(id)) {
        several ||= parent !== undefined && parent !== next;
        parent = next;
      }
    }
    // Most elements have one place, which they share with many others.
    const owner = classByProject.has(id) ? id
      : (parent !== undefined && !several ? ownerOfPlace(parent) : undefined) ?? resolveOwningIfcProjectId(index, related, id);
    const unit = owner === undefined ? undefined : classByProject.get(owner);
    if (partial && unit === undefined) continue;
    ids[kept] = id;
    owned[kept++] = unit ?? 0;
  }
  return kept === count ? { ids, classes: owned } : { ids: ids.slice(0, kept), classes: owned.slice(0, kept) };
}
