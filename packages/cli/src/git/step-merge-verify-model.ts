/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Independent STEP snapshot extractor and structural-integrity checker for
 * post-merge verification (`step-merge-verify.ts`).
 *
 * Intentionally shares ZERO planning or materialization code with
 * `step-merge-state.ts`, `step-merge-apply.ts`, or `step-merge-extra-rels.ts`:
 * reads raw `ParsedStep` records directly so bugs in the merge planner cannot
 * mask themselves in the verifier.
 */

import { createHash } from 'node:crypto';
import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import {
  decodeSlotString,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefId,
  slotRefList,
} from './step-graph.js';

export interface VerifyEntityView {
  readonly id: number;
  readonly type: string;
  /** Canonicalized non-ignored positional slots (`idx >= 2` -> canonical string). */
  readonly slots: Map<number, string>;
  /** Slot names (`idx -> schema attr name or Slot<idx>`). */
  readonly slotNames: Map<number, string>;
}

export interface VerifySetView {
  readonly desc: string;
  readonly method?: string;
  readonly members: Map<string, string>;
  readonly duplicateOrUnnamed: boolean;
}

export interface IndependentModelView {
  readonly parsed: ParsedStep;
  readonly keyById: Map<number, string>;
  readonly entities: Map<string, VerifyEntityView>;
  /** `entityKey -> setKey ("pset:Name" | "qset:Name") -> VerifySetView` */
  readonly sets: Map<string, Map<string, VerifySetView>>;
  /** Separate maps per spatial/feature/type rel so sibling rel types never shadow each other. */
  readonly containedIn: Map<string, string>;
  readonly aggregatedBy: Map<string, string>;
  readonly nestedIn: Map<string, string>;
  /** Ordered `LIST` of nested child keys per parent (`IFCRELNESTS`). */
  readonly nestedOrder: Map<string, string[]>;
  readonly voidsHost: Map<string, string>;
  readonly projectsHost: Map<string, string>;
  readonly fillsOpening: Map<string, string>;
  readonly typeOf: Map<string, string>;
  readonly materials: Map<string, string[]>;
  readonly classifications: Map<string, string[]>;
  /** Indexed `IFCREL*` `(relType, canonicalEndpoints)` -> `Name|Description` signatures. */
  readonly indexedRelAttrs: Map<string, string[]>;
  /** Unindexed `IFCREL*` (plus classifications targeting non-entities like psets) by type. */
  readonly unindexedRels: Map<string, string[]>;
  /** Dangling `#id` references already present in this model. */
  readonly danglingRefs: Set<number>;
  /** Duplicate entity GlobalIds detected in this model. */
  readonly duplicateGuids: string[];
}

const SKIP_ENTITY_TYPES = new Set([
  'IFCPROPERTYSET',
  'IFCELEMENTQUANTITY',
]);

const SKIP_ENTITY_SLOT_NAMES = new Set([
  'OwnerHistory',
  'HasPropertySets',
  'RepresentationContexts',
  'UnitsInContext',
]);

const INDEXED_REL_TYPES = new Set([
  'IFCRELDEFINESBYPROPERTIES',
  'IFCRELDEFINESBYTYPE',
  'IFCRELASSOCIATESMATERIAL',
  'IFCRELASSOCIATESCLASSIFICATION',
  'IFCRELCONTAINEDINSPATIALSTRUCTURE',
  'IFCRELAGGREGATES',
  'IFCRELNESTS',
  'IFCRELVOIDSELEMENT',
  'IFCRELPROJECTSELEMENT',
  'IFCRELFILLSELEMENT',
]);

function isRootedComparableRecord(rec: StepRecord): boolean {
  if (rec.type.startsWith('IFCREL') || SKIP_ENTITY_TYPES.has(rec.type)) return false;
  if (rec.type.endsWith('PROPERTIES') && !rec.type.startsWith('IFCPROJECT')) return false;
  const names = getAttributeNamesAcrossSchemas(rec.type);
  if (names[0] !== 'GlobalId') return false;
  const slots = parseStepRecordSlots(rec);
  const g = decodeSlotString(slots[0] ?? '');
  return g !== null && g.length > 0;
}

/** Independent `#id`-free structural hash of a STEP subgraph anchored at `keyById`. */
export function independentSubgraphHash(
  rootIds: readonly number[],
  parsed: ParsedStep,
  keyById: ReadonlyMap<number, string>,
): string {
  const active = new Set<number>();
  const memo = new Map<number, string>();
  const visit = (id: number): string => {
    const entityKey = keyById.get(id);
    if (entityKey !== undefined) return `@E:${entityKey}`;
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (active.has(id)) return '@CYCLE';
    const rec = parsed.instances.get(id);
    if (!rec) return '@MISSING';
    active.add(id);
    const slots = parseStepRecordSlots(rec);
    const isRooted = getAttributeNamesAcrossSchemas(rec.type)[0] === 'GlobalId';
    const startIdx = isRooted ? 2 : 0;
    const parts = slots.slice(startIdx).map((slot) => {
      const refs = refsInStepText(slot);
      if (refs.length === 0) return normalizeStepToken(slot);
      const mapped = refs.map((r) => visit(r));
      const norm = normalizeStepToken(slot);
      return norm.startsWith('(') && norm.endsWith(')') ? `(${mapped.join(',')})` : mapped.join(',');
    });
    active.delete(id);
    const digest = `h:${createHash('sha256').update(`${rec.type}(${parts.join('|')})`).digest('hex').slice(0, 24)}`;
    memo.set(id, digest);
    return digest;
  };
  return rootIds.map(visit).join(',');
}

function parseDefTargets(slot: string): number[] {
  const single = slotRefId(slot);
  if (single !== null) return [single];
  const trimmed = slot.trim();
  if (trimmed.toUpperCase().startsWith('IFCPROPERTYSETDEFINITIONSET(') && trimmed.endsWith(')')) {
    return slotRefList(trimmed.slice('IFCPROPERTYSETDEFINITIONSET('.length, -1)) ?? [];
  }
  return slotRefList(trimmed) ?? [];
}

function recordRelEndpointsKey(rec: StepRecord, slots: readonly string[], parsed: ParsedStep, keyById: ReadonlyMap<number, string>): string {
  const parts = slots.slice(4).map((slot) => {
    const refs = refsInStepText(slot);
    if (refs.length === 0) return normalizeStepToken(slot);
    const hashes = refs.map((id) => independentSubgraphHash([id], parsed, keyById));
    const norm = normalizeStepToken(slot);
    return norm.startsWith('(') && norm.endsWith(')') ? `SET(${[...hashes].sort().join(',')})` : hashes.join(',');
  });
  return `${rec.type}(${parts.join('|')})`;
}

/** Extract a complete, independent view directly from `parsed`. */
export function extractIndependentView(
  parsed: ParsedStep,
  guidAliases: ReadonlyMap<string, string> = new Map(),
): IndependentModelView {
  const keyById = new Map<number, string>();
  const entities = new Map<string, VerifyEntityView>();
  const sets = new Map<string, Map<string, VerifySetView>>();
  const containedIn = new Map<string, string>();
  const aggregatedBy = new Map<string, string>();
  const nestedIn = new Map<string, string>();
  const nestedOrder = new Map<string, string[]>();
  const voidsHost = new Map<string, string>();
  const projectsHost = new Map<string, string>();
  const fillsOpening = new Map<string, string>();
  const typeOf = new Map<string, string>();
  const materials = new Map<string, string[]>();
  const classifications = new Map<string, string[]>();
  const indexedRelAttrs = new Map<string, string[]>();
  const unindexedRels = new Map<string, string[]>();
  const danglingRefs = new Set<number>();
  const duplicateGuids: string[] = [];

  for (const rec of parsed.instances.values()) {
    for (const ref of refsInStepText(rec.body)) {
      if (!parsed.instances.has(ref)) danglingRefs.add(ref);
    }
    if (!isRootedComparableRecord(rec)) continue;
    const rawGuid = decodeSlotString(parseStepRecordSlots(rec)[0] ?? '')!;
    const key = guidAliases.get(rawGuid) ?? rawGuid;
    if (entities.has(key)) duplicateGuids.push(key);
    keyById.set(rec.id, key);
    entities.set(key, { id: rec.id, type: rec.type, slots: new Map(), slotNames: new Map() });
  }

  const addSet = (entityKey: string, defId: number): void => {
    const defRec = parsed.instances.get(defId);
    if (!defRec || (defRec.type !== 'IFCPROPERTYSET' && defRec.type !== 'IFCELEMENTQUANTITY')) return;
    const defSlots = parseStepRecordSlots(defRec);
    const rawName = decodeSlotString(defSlots[2] ?? '');
    const setKey = `${defRec.type === 'IFCELEMENTQUANTITY' ? 'qset' : 'pset'}:${rawName ?? defRec.type}`;
    let map = sets.get(entityKey);
    if (!map) sets.set(entityKey, (map = new Map()));
    const existing = map.get(setKey);
    const duplicateOrUnnamed = rawName === null || existing !== undefined;
    const members = new Map<string, string>(existing?.members ?? []);
    const listIdx = defRec.type === 'IFCPROPERTYSET' ? 4 : 5;
    for (const mId of slotRefList(defSlots[listIdx] ?? '') ?? []) {
      const mRec = parsed.instances.get(mId);
      if (!mRec) continue;
      const mName = decodeSlotString(parseStepRecordSlots(mRec)[0] ?? '') ?? `#${mId}`;
      members.set(mName, independentSubgraphHash([mId], parsed, keyById));
    }
    map.set(setKey, {
      desc: normalizeStepToken(defSlots[3] ?? '$'),
      method: defRec.type === 'IFCELEMENTQUANTITY' ? normalizeStepToken(defSlots[4] ?? '$') : undefined,
      members,
      duplicateOrUnnamed,
    });
  };

  for (const [key, ent] of entities) {
    const rec = parsed.instances.get(ent.id)!;
    const rawSlots = parseStepRecordSlots(rec);
    const names = getAttributeNamesAcrossSchemas(rec.type);
    for (let i = 2; i < rawSlots.length; i++) {
      const name = names[i] ?? `Slot${i}`;
      ent.slotNames.set(i, name);
      if (name === 'HasPropertySets') {
        for (const defId of slotRefList(rawSlots[i]) ?? []) addSet(key, defId);
        continue;
      }
      if (SKIP_ENTITY_SLOT_NAMES.has(name)) continue;
      const refs = refsInStepText(rawSlots[i]);
      ent.slots.set(
        i,
        refs.length === 0 ? normalizeStepToken(rawSlots[i]) : independentSubgraphHash(refs, parsed, keyById),
      );
    }
  }

  const pushMap = (map: Map<string, string[]>, k: string, v: string) => {
    const arr = map.get(k);
    if (arr) arr.push(v);
    else map.set(k, [v]);
  };

  for (const rec of parsed.instances.values()) {
    if (!rec.type.startsWith('IFCREL')) continue;
    const slots = parseStepRecordSlots(rec);
    if (slots.length < 6) continue;
    const isIndexed = INDEXED_REL_TYPES.has(rec.type);
    if (isIndexed) {
      const epKey = recordRelEndpointsKey(rec, slots, parsed, keyById);
      pushMap(indexedRelAttrs, epKey, `${normalizeStepToken(slots[2] ?? '$')}|${normalizeStepToken(slots[3] ?? '$')}`);
    }
    if (rec.type === 'IFCRELDEFINESBYPROPERTIES') {
      const defs = parseDefTargets(slots[5]);
      for (const objId of slotRefList(slots[4]) ?? []) {
        const key = keyById.get(objId);
        if (key) for (const d of defs) addSet(key, d);
      }
    } else if (rec.type === 'IFCRELDEFINESBYTYPE') {
      const tKey = keyById.get(slotRefId(slots[5]) ?? -1);
      if (tKey) for (const oId of slotRefList(slots[4]) ?? []) { const k = keyById.get(oId); if (k) typeOf.set(k, tKey); }
    } else if (rec.type === 'IFCRELASSOCIATESMATERIAL') {
      const mId = slotRefId(slots[5]);
      if (mId !== null) {
        const mh = independentSubgraphHash([mId], parsed, keyById);
        for (const oId of slotRefList(slots[4]) ?? []) { const k = keyById.get(oId); if (k) pushMap(materials, k, mh); }
      }
    } else if (rec.type === 'IFCRELASSOCIATESCLASSIFICATION') {
      const cId = slotRefId(slots[5]);
      if (cId !== null) {
        const ch = independentSubgraphHash([cId], parsed, keyById);
        const objs = slotRefList(slots[4]) ?? [];
        let hasNonEntity = false;
        for (const oId of objs) {
          const k = keyById.get(oId);
          if (k) pushMap(classifications, k, ch);
          else hasNonEntity = true;
        }
        if (hasNonEntity) {
          pushMap(unindexedRels, rec.type, `${recordRelEndpointsKey(rec, slots, parsed, keyById)}|${normalizeStepToken(slots[2] ?? '$')}|${normalizeStepToken(slots[3] ?? '$')}`);
        }
      }
    } else if (rec.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') {
      const pKey = keyById.get(slotRefId(slots[5]) ?? -1);
      if (pKey) for (const cId of slotRefList(slots[4]) ?? []) { const ck = keyById.get(cId); if (ck) containedIn.set(ck, pKey); }
    } else if (rec.type === 'IFCRELAGGREGATES') {
      const pKey = keyById.get(slotRefId(slots[4]) ?? -1);
      if (pKey) for (const cId of slotRefList(slots[5]) ?? []) { const ck = keyById.get(cId); if (ck) aggregatedBy.set(ck, pKey); }
    } else if (rec.type === 'IFCRELNESTS') {
      const pKey = keyById.get(slotRefId(slots[4]) ?? -1);
      if (pKey) {
        const order = nestedOrder.get(pKey) ?? [];
        for (const cId of slotRefList(slots[5]) ?? []) {
          const ck = keyById.get(cId);
          if (ck) { nestedIn.set(ck, pKey); order.push(ck); }
        }
        nestedOrder.set(pKey, order);
      }
    } else if (rec.type === 'IFCRELVOIDSELEMENT' || rec.type === 'IFCRELPROJECTSELEMENT') {
      const hKey = keyById.get(slotRefId(slots[4]) ?? -1);
      const fKey = keyById.get(slotRefId(slots[5]) ?? -1);
      if (hKey && fKey) (rec.type === 'IFCRELVOIDSELEMENT' ? voidsHost : projectsHost).set(fKey, hKey);
    } else if (rec.type === 'IFCRELFILLSELEMENT') {
      const oKey = keyById.get(slotRefId(slots[4]) ?? -1);
      const fKey = keyById.get(slotRefId(slots[5]) ?? -1);
      if (oKey && fKey) fillsOpening.set(fKey, oKey);
    } else if (!isIndexed) {
      pushMap(unindexedRels, rec.type, `${recordRelEndpointsKey(rec, slots, parsed, keyById)}|${normalizeStepToken(slots[2] ?? '$')}|${normalizeStepToken(slots[3] ?? '$')}`);
    }
  }

  for (const m of [materials, classifications, indexedRelAttrs, unindexedRels]) {
    for (const arr of m.values()) arr.sort();
  }

  return {
    parsed, keyById, entities, sets, containedIn, aggregatedBy, nestedIn, nestedOrder,
    voidsHost, projectsHost, fillsOpening, typeOf, materials, classifications,
    indexedRelAttrs, unindexedRels, danglingRefs, duplicateGuids,
  };
}
