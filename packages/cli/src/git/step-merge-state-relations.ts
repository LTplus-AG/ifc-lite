/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Relationship indexing helpers for `step-merge-state.ts`: maps STEP
 * `IfcRelationship` records (property/quantity definitions, type assignments,
 * materials, classifications, spatial containment/aggregation/nesting, and
 * voids/projections/fills) onto canonical, `#id`-free `EntityState` components and slots.
 */

import type { EntityState, StackState } from '@ifc-lite/merge';
import type { ParsedStep, StepRecord } from '@ifc-lite/export';
import {
  canonicalSubgraphHash,
  decodeSlotString,
  normalizeStepToken,
  parseStepRecordSlots,
  refsInStepText,
  slotRefId,
  slotRefList,
  stripSlotTrivia,
  type AttachmentIndex,
} from './step-graph.js';
import type { EntityMergeMeta, SpatialRelType } from './step-merge-state.js';

/** Encode a property/quantity/set-attribute component key as an injective tuple (collision-free on `:`). */
export function makeSetComponentKey(
  prefix: 'pset' | 'qset' | 'pset-attr' | 'qset-attr',
  setName: string,
  memberName: string,
): string {
  return `${prefix}:${JSON.stringify([setName, memberName])}`;
}

/** Decode a structured set component key created by {@link makeSetComponentKey}. */
export function parseSetComponentKey(
  compKey: string,
): { prefix: 'pset' | 'qset' | 'pset-attr' | 'qset-attr'; setName: string; memberName: string } | null {
  const colon = compKey.indexOf(':');
  if (colon <= 0) return null;
  const prefix = compKey.slice(0, colon);
  if (prefix !== 'pset' && prefix !== 'qset' && prefix !== 'pset-attr' && prefix !== 'qset-attr') return null;
  try {
    const parsed: unknown = JSON.parse(compKey.slice(colon + 1));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
      return { prefix, setName: parsed[0], memberName: parsed[1] };
    }
  } catch {
    // swallow-ok: non-structured component keys return null
  }
  return null;
}

/** Format a component key for human-readable conflict output. */
export function formatComponentKeyForDisplay(compKey: string | undefined): string | undefined {
  if (!compKey) return undefined;
  const parsed = parseSetComponentKey(compKey);
  return parsed ? `${parsed.prefix}:${parsed.setName}:${parsed.memberName}` : compKey;
}

/** Extract target property-set IDs from `IfcRelDefinesByProperties.RelatingPropertyDefinition`. */
export function parsePropertyDefinitionTargets(slot: string): number[] {
  const single = slotRefId(slot);
  if (single !== null) return [single];
  const trimmed = stripSlotTrivia(slot);
  const upper = trimmed.toUpperCase();
  if (upper.startsWith('IFCPROPERTYSETDEFINITIONSET(') && trimmed.endsWith(')')) {
    const inner = trimmed.slice('IFCPROPERTYSETDEFINITIONSET('.length, -1);
    return slotRefList(inner) ?? [];
  }
  return slotRefList(trimmed) ?? [];
}

function summarizePropertyDisplay(record: StepRecord): string {
  const slots = parseStepRecordSlots(record);
  if (record.type === 'IFCPROPERTYSINGLEVALUE') return normalizeStepToken(slots[2] ?? '$');
  if (record.type === 'IFCPROPERTYENUMERATEDVALUE' || record.type === 'IFCPROPERTYLISTVALUE') {
    return normalizeStepToken(slots[2] ?? '$');
  }
  if (record.type.startsWith('IFCQUANTITY')) return normalizeStepToken(slots[3] ?? '$');
  return normalizeStepToken(record.body);
}

function summarizeClassificationLabel(
  classRefId: number,
  instances: ReadonlyMap<number, StepRecord>,
): { label: string; keyTuple: [string, string, string] } {
  const rec = instances.get(classRefId);
  if (!rec) return { label: `ref:${classRefId}`, keyTuple: ['', `ref:${classRefId}`, ''] };
  const slots = parseStepRecordSlots(rec);
  if (rec.type === 'IFCCLASSIFICATIONREFERENCE') {
    const ident = decodeSlotString(slots[1] ?? '') ?? '';
    const name = decodeSlotString(slots[2] ?? '') ?? '';
    const sourceId = slotRefId(slots[3] ?? '');
    const sourceRec = sourceId !== null ? instances.get(sourceId) : undefined;
    const sourceSlots = sourceRec ? parseStepRecordSlots(sourceRec) : [];
    // IFC4/IFC4X3 IFCCLASSIFICATION: 0=Source, 1=Edition, 2=EditionDate, 3=Name.
    const system = sourceRec?.type === 'IFCCLASSIFICATION'
      ? (decodeSlotString(sourceSlots[3] ?? '') ?? decodeSlotString(sourceSlots[0] ?? '') ?? '')
      : '';
    const code = ident || name;
    if (system || code) return { label: `${system}:${code}`, keyTuple: [system, code, name] };
  }
  const fallback = decodeSlotString(slots[0] ?? '') ?? normalizeStepToken(rec.body);
  return { label: `${rec.type}:${fallback}`, keyTuple: [rec.type, fallback, ''] };
}

function summarizeMaterialDisplay(
  materialId: number,
  instances: ReadonlyMap<number, StepRecord>,
): string {
  const rec = instances.get(materialId);
  if (!rec) return 'Material';
  const slots = parseStepRecordSlots(rec);
  return decodeSlotString(slots[0] ?? '') ?? rec.type;
}

/** Attach one `IfcPropertySet` or `IfcElementQuantity` onto an entity's canonical merge state. */
export function attachPropertyDefinition(
  entityState: EntityState,
  meta: EntityMergeMeta,
  defId: number,
  relId: number | null,
  parsed: ParsedStep,
  anchors: ReadonlyMap<number, string>,
  attachments: AttachmentIndex,
): void {
  const defRec = parsed.instances.get(defId);
  if (!defRec) return;
  const defSlots = parseStepRecordSlots(defRec);
  const decodedName = decodeSlotString(defSlots[2] ?? '');
  const setName = decodedName ?? defRec.type;

  if (defRec.type === 'IFCPROPERTYSET') {
    const headerKey = `pset:${setName}`;
    if (decodedName === null || meta.setHeaders.has(headerKey)) {
      meta.ambiguousSets.add(headerKey);
      entityState.components.set(makeSetComponentKey('pset-attr', setName, '__ambiguous__'), {
        token: canonicalSubgraphHash([defId], parsed, anchors, attachments),
        display: `duplicate/unnamed ${setName}`,
      });
    }
    const descRaw = defSlots[3] ?? '$';
    const descNorm = normalizeStepToken(descRaw);
    meta.setHeaders.set(headerKey, {
      setType: 'IFCPROPERTYSET',
      setId: defId,
      relId,
      setName,
      globalIdToken: stripSlotTrivia(defSlots[0] ?? '$'),
      descriptionToken: stripSlotTrivia(descRaw),
    });
    // Always track set header state (even when `$`) so deleting a set while the
    // other side edits Description becomes a conflict instead of a silent drop.
    entityState.components.set(makeSetComponentKey('pset-attr', setName, 'Description'), {
      token: descNorm,
      display: decodeSlotString(descRaw) ?? descNorm,
    });
    const propIds = slotRefList(defSlots[4] ?? '') ?? [];
    for (const propId of propIds) {
      const propRec = parsed.instances.get(propId);
      if (!propRec) continue;
      const propSlots = parseStepRecordSlots(propRec);
      const propName = decodeSlotString(propSlots[0] ?? '') ?? `#${propId}`;
      const compKey = makeSetComponentKey('pset', setName, propName);
      const hash = canonicalSubgraphHash([propId], parsed, anchors, attachments);
      const display = summarizePropertyDisplay(propRec);
      entityState.components.set(compKey, { hash, display });
      meta.properties.set(compKey, { psetId: defId, relId, psetName: setName, propId, propName });
    }
  } else if (defRec.type === 'IFCELEMENTQUANTITY') {
    const headerKey = `qset:${setName}`;
    if (decodedName === null || meta.setHeaders.has(headerKey)) {
      meta.ambiguousSets.add(headerKey);
      entityState.components.set(makeSetComponentKey('qset-attr', setName, '__ambiguous__'), {
        token: canonicalSubgraphHash([defId], parsed, anchors, attachments),
        display: `duplicate/unnamed ${setName}`,
      });
    }
    const descRaw = defSlots[3] ?? '$';
    const methodRaw = defSlots[4] ?? '$';
    const descNorm = normalizeStepToken(descRaw);
    const methodNorm = normalizeStepToken(methodRaw);
    meta.setHeaders.set(headerKey, {
      setType: 'IFCELEMENTQUANTITY',
      setId: defId,
      relId,
      setName,
      globalIdToken: stripSlotTrivia(defSlots[0] ?? '$'),
      descriptionToken: stripSlotTrivia(descRaw),
      methodToken: stripSlotTrivia(methodRaw),
    });
    entityState.components.set(makeSetComponentKey('qset-attr', setName, 'Description'), {
      token: descNorm,
      display: decodeSlotString(descRaw) ?? descNorm,
    });
    entityState.components.set(makeSetComponentKey('qset-attr', setName, 'MethodOfMeasurement'), {
      token: methodNorm,
      display: decodeSlotString(methodRaw) ?? methodNorm,
    });
    const qtyIds = slotRefList(defSlots[5] ?? '') ?? [];
    for (const qtyId of qtyIds) {
      const qtyRec = parsed.instances.get(qtyId);
      if (!qtyRec) continue;
      const qtySlots = parseStepRecordSlots(qtyRec);
      const qtyName = decodeSlotString(qtySlots[0] ?? '') ?? `#${qtyId}`;
      const compKey = makeSetComponentKey('qset', setName, qtyName);
      const hash = canonicalSubgraphHash([qtyId], parsed, anchors, attachments);
      const display = summarizePropertyDisplay(qtyRec);
      entityState.components.set(compKey, { hash, display });
      meta.quantities.set(compKey, { qsetId: defId, relId, qsetName: setName, qtyId, qtyName });
    }
  } else {
    // Predefined sets hold plain attributes and often no name, and a door may have
    // one per panel: all sets of one type are compared and taken over together.
    const compKey = `psetdef:${defRec.type}`;
    const ids = meta.definitions.get(compKey) ?? [];
    if (!ids.includes(defId)) ids.push(defId);
    meta.definitions.set(compKey, ids);
    const contents = ids.map((id) => definitionContent(parsed.instances.get(id)!, parsed, anchors, attachments));
    entityState.components.set(compKey, { content: contents.sort().join(' '), display: `${ids.length} ${defRec.type}` });
  }
}

/** Content of a property definition without its GlobalId and OwnerHistory. */
function definitionContent(
  record: StepRecord,
  parsed: ParsedStep,
  anchors: ReadonlyMap<number, string>,
  attachments: AttachmentIndex,
): string {
  const slots = parseStepRecordSlots(record).slice(2).map((slot) => {
    const refs = refsInStepText(slot);
    return refs.length === 0 ? normalizeStepToken(slot) : canonicalSubgraphHash(refs, parsed, anchors, attachments);
  });
  return `(${slots.join(',')})`;
}

export const SPATIAL_INHERIT_ROLE: Record<SpatialRelType, 'containedIn' | 'aggregatedBy' | 'nestedIn'> = {
  IFCRELCONTAINEDINSPATIALSTRUCTURE: 'containedIn',
  IFCRELAGGREGATES: 'aggregatedBy',
  IFCRELNESTS: 'nestedIn',
};

export const ROLE_TO_SPATIAL_REL: Record<'containedIn' | 'aggregatedBy' | 'nestedIn', SpatialRelType> = {
  containedIn: 'IFCRELCONTAINEDINSPATIALSTRUCTURE',
  aggregatedBy: 'IFCRELAGGREGATES',
  nestedIn: 'IFCRELNESTS',
};

function wireSpatialEdges(
  relId: number,
  relType: SpatialRelType,
  parentId: number | null,
  childIds: readonly number[],
  keyByExpressId: ReadonlyMap<number, string>,
  state: StackState,
  metaByKey: ReadonlyMap<string, EntityMergeMeta>,
): void {
  if (parentId === null) return;
  const parentKey = keyByExpressId.get(parentId);
  if (!parentKey) return;
  const parentState = state.get(parentKey);
  if (!parentState) return;
  const role = SPATIAL_INHERIT_ROLE[relType];
  const orderedChildKeys: string[] = [];
  for (const childId of childIds) {
    const childKey = keyByExpressId.get(childId);
    if (!childKey) continue;
    orderedChildKeys.push(childKey);
    parentState.children.set(`${role}:${childKey}`, childKey);
    const childState = state.get(childKey);
    if (childState) childState.inherits.set(role, parentKey);
    const childMeta = metaByKey.get(childKey);
    if (childMeta) childMeta.spatialRels.set(relType, { relId, relType, parentId, parentKey });
  }
  if (relType === 'IFCRELNESTS' && orderedChildKeys.length > 0) {
    const parentMeta = metaByKey.get(parentKey);
    if (parentMeta) {
      const merged = [...(parentMeta.nestedChildren ?? []), ...orderedChildKeys];
      parentMeta.nestedChildren = merged;
      parentState.components.set('nested-order', {
        order: JSON.stringify(merged),
        display: `${merged.length} nested item(s)`,
      });
    }
  }
}

/** Populate all relationship-derived components and hierarchy links across `parsed`. */
export function indexRelationsIntoMergeState(
  parsed: ParsedStep,
  keyByExpressId: ReadonlyMap<number, string>,
  state: StackState,
  metaByKey: ReadonlyMap<string, EntityMergeMeta>,
  anchors: ReadonlyMap<number, string>,
  attachments: AttachmentIndex,
): void {
  for (const record of parsed.instances.values()) {
    if (!record.type.startsWith('IFCREL')) continue;
    const slots = parseStepRecordSlots(record);
    if (slots.length < 6) continue;

    if (record.type === 'IFCRELDEFINESBYPROPERTIES') {
      const objectIds = slotRefList(slots[4]) ?? [];
      const defIds = parsePropertyDefinitionTargets(slots[5]);
      for (const objId of objectIds) {
        const key = keyByExpressId.get(objId);
        if (!key) continue;
        const entityState = state.get(key)!;
        const meta = metaByKey.get(key)!;
        for (const defId of defIds) {
          attachPropertyDefinition(entityState, meta, defId, record.id, parsed, anchors, attachments);
        }
      }
    } else if (record.type === 'IFCRELDEFINESBYTYPE') {
      const objectIds = slotRefList(slots[4]) ?? [];
      const typeId = slotRefId(slots[5]);
      const typeKey = typeId !== null ? keyByExpressId.get(typeId) : undefined;
      if (typeId === null || !typeKey) continue;
      for (const objId of objectIds) {
        const key = keyByExpressId.get(objId);
        if (!key) continue;
        state.get(key)!.components.set('type-assignment', { typeKey });
        metaByKey.get(key)!.typeRel = { relId: record.id, typeId, typeKey };
      }
    } else if (record.type === 'IFCRELASSOCIATESMATERIAL') {
      const objectIds = slotRefList(slots[4]) ?? [];
      const matId = slotRefId(slots[5]);
      if (matId === null || !parsed.instances.has(matId)) continue;
      const hash = canonicalSubgraphHash([matId], parsed, anchors, attachments);
      const display = summarizeMaterialDisplay(matId, parsed.instances);
      for (const objId of objectIds) {
        const key = keyByExpressId.get(objId);
        if (!key) continue;
        const meta = metaByKey.get(key)!;
        meta.materialRels.push({ relId: record.id, materialId: matId });
        meta.materialRel = { relId: record.id, materialId: matId };
        if (meta.materialRels.length === 1) {
          state.get(key)!.components.set('material', { hash, display });
        } else {
          const allHashes = meta.materialRels
            .map((m) => canonicalSubgraphHash([m.materialId], parsed, anchors, attachments))
            .sort()
            .join(',');
          state.get(key)!.components.set('material', { hash: allHashes, display: `${meta.materialRels.length} materials` });
        }
      }
    } else if (record.type === 'IFCRELASSOCIATESCLASSIFICATION') {
      const objectIds = slotRefList(slots[4]) ?? [];
      const classRefId = slotRefId(slots[5]);
      if (classRefId === null || !parsed.instances.has(classRefId)) continue;
      const { label, keyTuple } = summarizeClassificationLabel(classRefId, parsed.instances);
      const hash = canonicalSubgraphHash([classRefId], parsed, anchors, attachments);
      const baseCompKey = `classification:${JSON.stringify(keyTuple)}`;
      for (const objId of objectIds) {
        const key = keyByExpressId.get(objId);
        if (!key) continue;
        const meta = metaByKey.get(key)!;
        const compKey = meta.classifications.has(baseCompKey) ? `classification:${JSON.stringify([...keyTuple, hash])}` : baseCompKey;
        state.get(key)!.components.set(compKey, { label, hash });
        meta.classifications.set(compKey, { relId: record.id, classRefId, label });
      }
    } else if (record.type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE') {
      const childIds = slotRefList(slots[4]) ?? [];
      const parentId = slotRefId(slots[5]);
      wireSpatialEdges(record.id, 'IFCRELCONTAINEDINSPATIALSTRUCTURE', parentId, childIds, keyByExpressId, state, metaByKey);
    } else if (record.type === 'IFCRELAGGREGATES' || record.type === 'IFCRELNESTS') {
      const parentId = slotRefId(slots[4]);
      const childIds = slotRefList(slots[5]) ?? [];
      wireSpatialEdges(record.id, record.type, parentId, childIds, keyByExpressId, state, metaByKey);
    } else if (record.type === 'IFCRELVOIDSELEMENT' || record.type === 'IFCRELPROJECTSELEMENT') {
      const hostId = slotRefId(slots[4]);
      const featureId = slotRefId(slots[5]);
      const hostKey = hostId !== null ? keyByExpressId.get(hostId) : undefined;
      const featureKey = featureId !== null ? keyByExpressId.get(featureId) : undefined;
      if (hostId !== null && hostKey && featureKey) {
        const isVoid = record.type === 'IFCRELVOIDSELEMENT';
        // Projections are no `children`: theirs deleting both must stay two plain deletions.
        if (isVoid) state.get(hostKey)!.children.set(`void:${featureKey}`, featureKey);
        state.get(featureKey)!.inherits.set(isVoid ? 'voidsHost' : 'projectsHost', hostKey);
        metaByKey.get(featureKey)!.hostRel = { relType: record.type, relId: record.id, hostId, hostKey };
      }
    } else if (record.type === 'IFCRELFILLSELEMENT') {
      const openingId = slotRefId(slots[4]);
      const fillerId = slotRefId(slots[5]);
      const openingKey = openingId !== null ? keyByExpressId.get(openingId) : undefined;
      const fillerKey = fillerId !== null ? keyByExpressId.get(fillerId) : undefined;
      if (openingId !== null && openingKey && fillerKey) {
        state.get(openingKey)!.children.set(`fill:${fillerKey}`, fillerKey);
        state.get(fillerKey)!.inherits.set('fillsOpening', openingKey);
        metaByKey.get(fillerKey)!.fillsRel = { relId: record.id, openingId, openingKey };
      }
    }
  }
}
