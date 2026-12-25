/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Independent STEP snapshot extractor for post-merge verification
 * (`step-merge-verify.ts`).
 *
 * Intentionally shares ZERO planning or materialization code with
 * `step-merge-state.ts`, `step-merge-apply.ts`, or `step-merge-extra-rels.ts`:
 * reads raw `ParsedStep` records directly so bugs in the merge planner cannot
 * mask themselves in the verifier.
 */

import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import {
  cachedAttributeNames,
  decodeSlotString,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefId,
  slotRefList,
} from './step-graph.js';
import {
  buildVerifyHashContext,
  hashSlotInline,
  independentRecordHash,
  recordRelEndpointsKey,
  VERIFY_GEOREF_TYPES,
  verifyContextKey,
  type VerifyHashContext,
} from './step-merge-verify-hash.js';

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
  /** True when a single property/quantity set contains two members with the same name (`H1`). */
  readonly duplicateMemberNames: boolean;
  /** Number of distinct set records attached to this entity under this `setKey` (`H3 #7b`). */
  readonly rawCount: number;
  /** Sorted independent hashes of every attached set record under this `setKey`. */
  readonly rawHashes: string[];
}

export interface VerifyUnindexedRelRecord {
  readonly relType: string;
  readonly componentKey: string;
  readonly sig: string;
  readonly record: StepRecord;
}

export interface IndependentModelView {
  readonly parsed: ParsedStep;
  readonly hashCtx: VerifyHashContext;
  readonly keyById: Map<number, string>;
  readonly entities: Map<string, VerifyEntityView>;
  /** `entityKey -> setKey ("pset:Name" | "qset:Name") -> VerifySetView` */
  readonly sets: Map<string, Map<string, VerifySetView>>;
  /** Predefined property sets (`IfcDoorLiningProperties`, etc.): `entityKey -> defType -> sorted hashes` (`H3 #6`). */
  readonly predefinedSets: Map<string, Map<string, string[]>>;
  /** Separate maps per spatial/feature/type rel so sibling rel types never shadow each other. */
  readonly containedIn: Map<string, string>;
  /** All spatial containers per entity (detects wall in two storeys, `H3 #7a`). */
  readonly containedInAll: Map<string, string[]>;
  readonly aggregatedBy: Map<string, string>;
  /** All aggregating parents per entity (detects element in two assemblies, `V2`). */
  readonly aggregatedByAll: Map<string, string[]>;
  readonly nestedIn: Map<string, string>;
  /** All nesting parents per entity (detects element nested in two parents, `V2`). */
  readonly nestedInAll: Map<string, string[]>;
  /** Ordered `LIST` of nested child keys per parent (`IFCRELNESTS`). */
  readonly nestedOrder: Map<string, string[]>;
  readonly voidsHost: Map<string, string>;
  readonly projectsHost: Map<string, string>;
  readonly fillsOpening: Map<string, string>;
  readonly typeOf: Map<string, string>;
  /** All type assignments per entity (detects element with two types, `V1`). */
  readonly typeOfAll: Map<string, string[]>;
  readonly materials: Map<string, string[]>;
  readonly classifications: Map<string, string[]>;
  /** Indexed `IFCREL*` by GlobalId -> `{ relType, attrs, endpointKey }` for Name/Description tracking even across member changes. */
  readonly indexedRelAttrsByGuid: Map<string, { readonly relType: string; readonly attrs: string; readonly endpointKey: string }>;
  /** Indexed `IFCREL*` `(relType, canonicalEndpoints)` -> `Name|Description` signatures (for recreated rels with new GlobalIds). */
  readonly indexedRelAttrs: Map<string, string[]>;
  /** Per-record unindexed `IFCREL*` (plus classifications targeting non-entities) keyed by unique GlobalId or signature (`I1`, `I2`, `V4`). */
  readonly unindexedRelRecords: Map<string, VerifyUnindexedRelRecord[]>;
  /** Sorted hashes of model-level georeferencing records (`H3 #4d`). */
  readonly georef: string[];
  /** Representation contexts by canonical context key -> sorted hashes (`H4 #3`). */
  readonly contexts: Map<string, string[]>;
  /** Unreferenced loose records not attached to any entity/relation/infra, by type. */
  readonly looseRecords: Map<string, string[]>;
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
  const names = cachedAttributeNames(rec.type);
  if (names[0] !== 'GlobalId') return false;
  const slots = parseStepRecordSlots(rec);
  const g = decodeSlotString(slots[0] ?? '');
  return g !== null && g.length > 0;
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

/** Extract a complete, independent view directly from `parsed`. */
export function extractIndependentView(
  parsed: ParsedStep,
  guidAliases: ReadonlyMap<string, string> = new Map(),
): IndependentModelView {
  const keyById = new Map<number, string>();
  const entities = new Map<string, VerifyEntityView>();
  const sets = new Map<string, Map<string, VerifySetView>>();
  const predefinedSets = new Map<string, Map<string, string[]>>();
  const containedIn = new Map<string, string>();
  const containedInAll = new Map<string, string[]>();
  const aggregatedBy = new Map<string, string>();
  const aggregatedByAll = new Map<string, string[]>();
  const nestedIn = new Map<string, string>();
  const nestedInAll = new Map<string, string[]>();
  const nestedOrder = new Map<string, string[]>();
  const voidsHost = new Map<string, string>();
  const projectsHost = new Map<string, string>();
  const fillsOpening = new Map<string, string>();
  const typeOf = new Map<string, string>();
  const typeOfAll = new Map<string, string[]>();
  const materials = new Map<string, string[]>();
  const classifications = new Map<string, string[]>();
  const indexedRelAttrsByGuid = new Map<string, { readonly relType: string; readonly attrs: string; readonly endpointKey: string }>();
  const indexedRelAttrs = new Map<string, string[]>();
  const rawUnindexedRels: Array<{ readonly rec: StepRecord; readonly slots: readonly string[]; readonly guid: string | null }> = [];
  const unindexedGuidCounts = new Map<string, number>();
  const pushUnindexed = (rec: StepRecord, slots: readonly string[]): void => {
    const g = decodeSlotString(slots[0] ?? '');
    const guid = g && g.length > 0 ? g : null;
    if (guid) unindexedGuidCounts.set(`${rec.type}\0${guid}`, (unindexedGuidCounts.get(`${rec.type}\0${guid}`) ?? 0) + 1);
    rawUnindexedRels.push({ rec, slots, guid });
  };
  const georef: string[] = [];
  const contexts = new Map<string, string[]>();
  const looseRecords = new Map<string, string[]>();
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

  const hashCtx = buildVerifyHashContext(parsed, keyById);
  const pushMap = (map: Map<string, string[]>, k: string, v: string) => {
    const arr = map.get(k);
    if (arr) arr.push(v);
    else map.set(k, [v]);
  };

  const addSet = (entityKey: string, defId: number): void => {
    const defRec = parsed.instances.get(defId);
    if (!defRec) return;
    if (defRec.type !== 'IFCPROPERTYSET' && defRec.type !== 'IFCELEMENTQUANTITY') {
      // Predefined property sets (`IfcDoorLiningProperties`, `IfcWindowPanelProperties`, ...).
      let pMap = predefinedSets.get(entityKey);
      if (!pMap) predefinedSets.set(entityKey, (pMap = new Map()));
      pushMap(pMap, defRec.type, independentRecordHash(defId, hashCtx));
      return;
    }
    const defSlots = parseStepRecordSlots(defRec);
    const rawName = decodeSlotString(defSlots[2] ?? '');
    const setKey = `${defRec.type === 'IFCELEMENTQUANTITY' ? 'qset' : 'pset'}:${rawName ?? defRec.type}`;
    let map = sets.get(entityKey);
    if (!map) sets.set(entityKey, (map = new Map()));
    const existing = map.get(setKey);
    const duplicateOrUnnamed = rawName === null || existing !== undefined;
    const members = new Map<string, string>(existing?.members ?? []);
    const listIdx = defRec.type === 'IFCPROPERTYSET' ? 4 : 5;
    const seenInThisSet = new Set<string>();
    let duplicateMemberNames = existing?.duplicateMemberNames ?? false;
    for (const mId of slotRefList(defSlots[listIdx] ?? '') ?? []) {
      const mRec = parsed.instances.get(mId);
      if (!mRec) continue;
      const mName = decodeSlotString(parseStepRecordSlots(mRec)[0] ?? '') ?? `#${mId}`;
      if (seenInThisSet.has(mName)) duplicateMemberNames = true;
      seenInThisSet.add(mName);
      members.set(mName, independentRecordHash(mId, hashCtx));
    }
    const rawHashes = [...(existing?.rawHashes ?? []), independentRecordHash(defId, hashCtx)].sort();
    map.set(setKey, {
      desc: normalizeStepToken(defSlots[3] ?? '$'),
      method: defRec.type === 'IFCELEMENTQUANTITY' ? normalizeStepToken(defSlots[4] ?? '$') : undefined,
      members,
      duplicateOrUnnamed,
      duplicateMemberNames,
      rawCount: (existing?.rawCount ?? 0) + 1,
      rawHashes,
    });
  };

  for (const [key, ent] of entities) {
    const rec = parsed.instances.get(ent.id)!;
    const rawSlots = parseStepRecordSlots(rec);
    const names = cachedAttributeNames(rec.type);
    for (let i = 2; i < rawSlots.length; i++) {
      const name = names[i] ?? `Slot${i}`;
      ent.slotNames.set(i, name);
      if (name === 'HasPropertySets') {
        for (const defId of slotRefList(rawSlots[i]) ?? []) addSet(key, defId);
        continue;
      }
      if (SKIP_ENTITY_SLOT_NAMES.has(name)) continue;
      ent.slots.set(i, hashSlotInline(rawSlots[i], hashCtx));
    }
  }

  for (const rec of parsed.instances.values()) {
    if (VERIFY_GEOREF_TYPES.has(rec.type)) {
      georef.push(independentRecordHash(rec.id, hashCtx));
      continue;
    }
    const ctxKey = verifyContextKey(rec);
    if (ctxKey !== null) {
      pushMap(contexts, ctxKey, independentRecordHash(rec.id, hashCtx, { ignoreRootAnchor: true }));
      continue;
    }
    if (!rec.type.startsWith('IFCREL')) continue;
    const slots = parseStepRecordSlots(rec);
    if (slots.length < 6) continue;
    const isIndexed = INDEXED_REL_TYPES.has(rec.type);
    if (isIndexed) {
      const attrSig = `${normalizeStepToken(slots[2] ?? '$')}|${normalizeStepToken(slots[3] ?? '$')}`;
      const epKey = recordRelEndpointsKey(rec, slots, hashCtx);
      const relGuid = decodeSlotString(slots[0] ?? '');
      if (relGuid) indexedRelAttrsByGuid.set(relGuid, { relType: rec.type, attrs: attrSig, endpointKey: epKey });
      pushMap(indexedRelAttrs, epKey, attrSig);
    }
    if (rec.type === 'IFCRELDEFINESBYPROPERTIES') {
      const defs = parseDefTargets(slots[5]);
      for (const objId of slotRefList(slots[4]) ?? []) {
        const key = keyById.get(objId);
        if (key) for (const d of defs) addSet(key, d);
      }
    } else if (rec.type === 'IFCRELDEFINESBYTYPE') {
      const tKey = keyById.get(slotRefId(slots[5]) ?? -1);
      if (tKey) {
        for (const oId of slotRefList(slots[4]) ?? []) {
          const k = keyById.get(oId);
          if (k) { typeOf.set(k, tKey); pushMap(typeOfAll, k, tKey); }
        }
      }
    } else if (rec.type === 'IFCRELASSOCIATESMATERIAL') {
      const mId = slotRefId(slots[5]);
      if (mId !== null) {
        const mh = independentRecordHash(mId, hashCtx);
        for (const oId of slotRefList(slots[4]) ?? []) { const k = keyById.get(oId); if (k) pushMap(materials, k, mh); }
      }
    } else if (rec.type === 'IFCRELASSOCIATESCLASSIFICATION') {
      const cId = slotRefId(slots[5]);
      if (cId !== null) {
        const ch = independentRecordHash(cId, hashCtx);
        const objs = slotRefList(slots[4]) ?? [];
        let hasNonEntity = false;
        for (const oId of objs) {
          const k = keyById.get(oId);
          if (k) pushMap(classifications, k, ch);
          else hasNonEntity = true;
        }
        if (hasNonEntity) pushUnindexed(rec, slots);
      }
    } else if (rec.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') {
      const pKey = keyById.get(slotRefId(slots[5]) ?? -1);
      if (pKey) for (const cId of slotRefList(slots[4]) ?? []) { const ck = keyById.get(cId); if (ck) { containedIn.set(ck, pKey); pushMap(containedInAll, ck, pKey); } }
    } else if (rec.type === 'IFCRELAGGREGATES') {
      const pKey = keyById.get(slotRefId(slots[4]) ?? -1);
      if (pKey) for (const cId of slotRefList(slots[5]) ?? []) { const ck = keyById.get(cId); if (ck) { aggregatedBy.set(ck, pKey); pushMap(aggregatedByAll, ck, pKey); } }
    } else if (rec.type === 'IFCRELNESTS') {
      const pKey = keyById.get(slotRefId(slots[4]) ?? -1);
      if (pKey) {
        const order = nestedOrder.get(pKey) ?? [];
        for (const cId of slotRefList(slots[5]) ?? []) { const ck = keyById.get(cId); if (ck) { nestedIn.set(ck, pKey); pushMap(nestedInAll, ck, pKey); order.push(ck); } }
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
      pushUnindexed(rec, slots);
    }
  }

  const unindexedRelRecords = new Map<string, VerifyUnindexedRelRecord[]>();

  for (const { rec, slots, guid } of rawUnindexedRels) {
    const sig = `${recordRelEndpointsKey(rec, slots, hashCtx)}|${normalizeStepToken(slots[2] ?? '$')}|${normalizeStepToken(slots[3] ?? '$')}`;
    const uniqueGuid = guid !== null && unindexedGuidCounts.get(`${rec.type}\0${guid}`) === 1;
    const key = uniqueGuid ? `guid:${rec.type}:${guid}` : `sig:${rec.type}:${sig}`;
    const componentKey = uniqueGuid ? `rel:${rec.type}:${guid}` : `rel:${rec.type}`;
    const list = unindexedRelRecords.get(key);
    const entry: VerifyUnindexedRelRecord = { relType: rec.type, componentKey, sig, record: rec };
    if (list) list.push(entry);
    else unindexedRelRecords.set(key, [entry]);
  }

  for (const looseId of hashCtx.looseHeadIds) {
    const rec = parsed.instances.get(looseId);
    if (!rec) continue;
    pushMap(looseRecords, rec.type, independentRecordHash(looseId, hashCtx));
  }

  georef.sort();
  for (const m of [materials, classifications, indexedRelAttrs, contexts, looseRecords, containedInAll, aggregatedByAll, nestedInAll, typeOfAll]) {
    for (const arr of m.values()) arr.sort();
  }
  for (const pMap of predefinedSets.values()) {
    for (const arr of pMap.values()) arr.sort();
  }

  return {
    parsed, hashCtx, keyById, entities, sets, predefinedSets, containedIn, containedInAll,
    aggregatedBy, aggregatedByAll, nestedIn, nestedInAll, nestedOrder, voidsHost, projectsHost, fillsOpening,
    typeOf, typeOfAll, materials, classifications, indexedRelAttrsByGuid, indexedRelAttrs, unindexedRelRecords,
    georef, contexts, looseRecords, danglingRefs, duplicateGuids,
  };
}
