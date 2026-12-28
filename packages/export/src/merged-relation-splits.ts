/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One `IfcRelDefinesByProperties` per property set when a merge writes IFC2X3
 * (#14665). IFC4 and IFC4X3 let a relation name several sets, as
 * `IFCPROPERTYSETDEFINITIONSET((#a,#b))` or a bare list; IFC2X3 names one, as a
 * plain reference, and lets at most one relation name a set
 * (`IfcPropertySetDefinition.PropertyDefinitionOf` is `SET [0:1]`). Left to
 * `convertStepLine` the typed list is written `$` (every element loses its sets)
 * and the bare one is copied as a list no IFC2X3 reader accepts.
 *
 * Reuses {@link assignSets}, {@link settleSetOrderByName} and {@link splitGlobalId}
 * from the single-model writer (`step-relation-splits.ts`), so the Rust plain
 * writer, the Rust merge, `StepExporter` and `MergedExporter` write the same
 * relations and derived GlobalIds.
 */

import { decodeStepStringLiteral } from '@ifc-lite/encoding';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import type { InverseClaims } from './merged-inverse-claims.js';
import { BARE_REF_RE } from './reference-collector.js';
import { setMembers, slotReferences } from './step-reference-list-slot.js';
import { assignSets, splitGlobalId, type DefinedRelation } from './step-relation-splits.js';
import { settleSetOrderByName, type MergedRelation } from './step-relation-set-order.js';
import { readLeadingGuid } from './merged-guid.js';
import { withoutComments } from './step-comment-skip.js';
import { stepRecordId } from './step-record-frame.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { ExportWarningDetail } from './export-warning-details.js';

const RELATION = 'IFCRELDEFINESBYPROPERTIES';
const GLOBAL_ID = 0;
const OWNER_HISTORY = 1;
const NAME = 2;
const RELATED_OBJECTS = 4;
const RELATING_PROPERTY_DEFINITION = 5;
const MAX_ID = Number.MAX_SAFE_INTEGER;

interface BodyRelation {
  readonly index: number;
  readonly relId: number;
  readonly line: string;
  readonly slots: readonly string[];
  readonly origRelated: readonly number[];
  readonly related: readonly number[];
  readonly setIds: readonly number[];
  readonly isMulti: boolean;
  readonly hadBlocked: boolean;
}

const groupsOf = (related: readonly number[], setIds: readonly number[]): DefinedRelation[] =>
  setIds.map(setId => ({ related, setIds: [setId] }));

/** The kind and name of a set, in the form `swapWarnings` splits: `property Pset_WallCommon`. */
function readSetLabel(type: string, rawName: string | undefined): string | null {
  if (rawName === undefined) return null;
  const clean = withoutComments(rawName).trim();
  if (clean.length < 2 || !clean.startsWith("'") || !clean.endsWith("'")) return null;
  const decoded = decodeStepStringLiteral(clean.slice(1, -1));
  return `${type === 'IFCELEMENTQUANTITY' ? 'quantity' : 'property'} ${decoded}`;
}

export class MergedRelationSplits {
  /** Final express id of each multi-set relation -> all sets it named in source order. */
  private readonly multiSets = new Map<number, readonly number[]>();

  constructor(private readonly target: IfcSchemaVersion, private readonly claims: InverseClaims) {}

  /**
   * `line`, in the source schema, with its `RelatingPropertyDefinition` list cut to its first set and written as
   * a plain reference, and all sets it named; `null` for any other record, for a target but IFC2X3, and for a
   * relation that names its set by reference already.
   */
  cut(line: string): { readonly line: string; readonly sets: readonly number[] } | null {
    if (this.target !== 'IFC2X3' || !/IFCRELDEFINESBYPROPERTIES/i.test(line)) return null;
    const record = readStepSlots(line, MAX_ID);
    if (record?.type !== RELATION) return null;
    const sets = setMembers(record.slots[RELATING_PROPERTY_DEFINITION] ?? '');
    if (sets === null) return null;
    const cut = replaceStepArgument(line, RELATING_PROPERTY_DEFINITION, `#${sets[0]}`, MAX_ID);
    return cut === null ? null : { line: cut, sets };
  }

  /** Record a multi-set relation's full set list under its final merged express id. `line` is the relation as written. */
  note(finalId: number, line: string, sets: readonly number[]): void {
    if (sets.length < 2) return;
    this.multiSets.set(finalId, sets);
    // Reserve each set before the next model claims its overrides. Normal
    // definers still settle together once all the models have been emitted.
    const slots = readStepSlots(line, MAX_ID)?.slots;
    this.claims.splitSets.reserve(finalId, {
      ownerHistory: slotReferences(slots?.[OWNER_HISTORY])[0],
      objects: slotReferences(slots?.[RELATED_OBJECTS]),
    }, sets);
  }

  /**
   * Settle every multi-set relation together with any `IfcRelDefinesByProperties`
   * sharing a set with it, rewriting `lines` in place so split relations appear
   * immediately after their original and each set is named by at most one relation.
   */
  finish(lines: string[], firstAvailableId: number, warnings: Set<string>, warningDetails: ExportWarningDetail[]): void {
    if (this.multiSets.size === 0) return;
    let maxId = firstAvailableId - 1;
    const usedGuids = new Set<string>();
    const setNames = new Map<number, string>();
    const overrideSets = new Set<number>();
    const rawRels: Array<{ index: number; relId: number; line: string; slots: readonly string[] }> = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const id = stepRecordId(line);
      if (id !== null && id > maxId) maxId = id;
      const guid = readLeadingGuid(line);
      if (guid !== null) usedGuids.add(guid);
      if (!/IFCRELDEFINESBYPROPERTIES|IFCRELOVERRIDESPROPERTIES|IFCPROPERTYSET|IFCELEMENTQUANTITY/i.test(line)) continue;
      const record = readStepSlots(line, MAX_ID);
      if (record === null || id === null) continue;
      if (record.type === RELATION) {
        rawRels.push({ index: i, relId: id, line, slots: record.slots });
      } else if (record.type === 'IFCRELOVERRIDESPROPERTIES') {
        for (const setId of slotReferences(record.slots[RELATING_PROPERTY_DEFINITION])) overrideSets.add(setId);
      } else if (record.type === 'IFCPROPERTYSET' || record.type === 'IFCELEMENTQUANTITY') {
        const label = readSetLabel(record.type, record.slots[NAME]);
        if (label !== null) setNames.set(id, label);
      }
    }

    const rels: BodyRelation[] = [];
    for (const raw of rawRels) {
      const origRelated = slotReferences(raw.slots[RELATED_OBJECTS]);
      const related = [...new Set(origRelated)];
      const definition = raw.slots[RELATING_PROPERTY_DEFINITION] ?? '';
      const single = BARE_REF_RE.exec(definition);
      const rawSets = this.multiSets.get(raw.relId) ?? (single ? [Number(single[1])] : setMembers(definition));
      if (rawSets === null) continue;
      const setIds: number[] = [];
      let hadBlocked = false;
      for (const setId of rawSets) {
        if (overrideSets.has(setId)) {
          hadBlocked = true;
          if (related.length > 0) {
            warnings.add(`A later model's relationship (merged id #${raw.relId}) could not attach property set #${setId}: an earlier IfcRelOverridesProperties already owns it in IFC2X3, so ${related.length} object(s) lost that relationship.`);
          }
        } else {
          setIds.push(setId);
        }
      }
      rels.push({
        index: raw.index,
        relId: raw.relId,
        line: raw.line,
        slots: raw.slots,
        origRelated,
        related,
        setIds,
        isMulti: this.multiSets.has(raw.relId),
        hadBlocked,
      });
    }

    // BFS from multi-set relations through shared sets so disconnected single-set relations stay untouched.
    const carriers = new Map<number, number[]>();
    const pending: number[] = [];
    rels.forEach((rel, at) => {
      if (rel.isMulti || rel.hadBlocked) pending.push(at);
      for (const setId of rel.setIds) {
        const list = carriers.get(setId);
        if (list === undefined) carriers.set(setId, [at]);
        else list.push(at);
      }
    });
    const seen = new Set<number>();
    while (pending.length > 0) {
      const at = pending.pop()!;
      if (seen.has(at)) continue;
      seen.add(at);
      for (const setId of rels[at].setIds) {
        const others = carriers.get(setId);
        if (others !== undefined) {
          carriers.delete(setId);
          for (const other of others) pending.push(other);
        }
      }
    }
    const candidates = rels.filter((_, at) => seen.has(at));
    if (candidates.length === 0) return;

    const merged: MergedRelation[] = candidates.map(rel => ({ relId: rel.relId, groups: groupsOf(rel.related, rel.setIds) }));
    const { settled: { carried, setOf, added }, warnings: swapWarnings } = settleSetOrderByName(
      setId => setNames.get(setId) ?? null,
      merged,
      () => rels.map(rel => ({ relId: rel.relId, groups: groupsOf(rel.related, rel.setIds) })),
      wanted => assignSets(merged, wanted),
    );
    for (const { detail } of swapWarnings) {
      warnings.add(detail.message);
      warningDetails.push(detail);
    }

    const replacements = new Map<number, string[]>();
    for (const rel of candidates) {
      const setId = setOf.get(rel.relId);
      const ownerSet = setId === undefined ? undefined : carried.get(setId)?.related;
      if (setId === undefined || ownerSet === undefined) {
        replacements.set(rel.index, []);
        continue;
      }
      const listed = new Set(rel.origRelated);
      const keepRelated = listed.size === rel.origRelated.length && listed.size === ownerSet.size && [...ownerSet].every(id => listed.has(id));
      let ownLine = keepRelated
        ? rel.line
        : replaceStepArgument(rel.line, RELATED_OBJECTS, `(${[...ownerSet].map(id => `#${id}`).join(',')})`, MAX_ID) ?? rel.line;
      ownLine = replaceStepArgument(ownLine, RELATING_PROPERTY_DEFINITION, `#${setId}`, MAX_ID) ?? ownLine;
      const emitted = [ownLine];
      const original = readLeadingGuid(rel.line) ?? `#${rel.relId}`;
      for (const part of added.get(rel.relId) ?? []) {
        const globalId = splitGlobalId(id => usedGuids.has(id), original, part);
        usedGuids.add(globalId);
        const slots = [...rel.slots];
        slots[GLOBAL_ID] = `'${globalId}'`;
        slots[RELATED_OBJECTS] = `(${part.related.map(id => `#${id}`).join(',')})`;
        slots[RELATING_PROPERTY_DEFINITION] = `#${part.setIds[0]}`;
        emitted.push(`#${++maxId}=${RELATION}(${slots.join(',')});`);
      }
      replacements.set(rel.index, emitted);
    }

    const rebuilt: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const next = replacements.get(i);
      if (next === undefined) rebuilt.push(lines[i]);
      else for (const line of next) rebuilt.push(line);
    }
    lines.length = 0;
    for (const line of rebuilt) lines.push(line);
  }
}
