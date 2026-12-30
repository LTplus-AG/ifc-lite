/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Carry an element's Pset / Qto / classification / material / type
 * relationships from a source IfcProduct onto one or more target
 * products. Used when an authoring operation produces siblings of
 * a source entity (split, duplicate, etc.) — both halves of a split
 * wall should keep the source's FireRating, etc.
 *
 * Strategy: append the target id(s) to each relationship's
 * `RelatedObjects` list rather than cloning the relationship entity
 * itself. Cheaper, less overlay growth, and the IFC schema allows
 * many objects to share a single rel. Only when the rel names several
 * property sets and a target may take some of them does the target get a rel
 * of its own, for those sets (#14583). Downstream tooling (IDS, Pset
 * dumps, exports) reads each rel's RelatedObjects list, so the
 * targets become first-class members. A target that a builder already made a
 * part of a whole keeps its own IfcRelAggregates (`metadata-clone-whole.ts`).
 *
 * The relationships we touch:
 *
 *   IfcRelDefinesByProperties   — Psets / Qtos (the big one)
 *   IfcRelDefinesByType         — occurrence → type binding
 *   IfcRelAssociatesClassification
 *   IfcRelAssociatesMaterial
 *   IfcRelAggregates / IfcRelNests    — element assemblies, grouped spaces
 *
 * Containment is handled separately by callers that already use
 * `addWallToStore` / `addSlabToStore` etc. (those builders emit a
 * fresh `IfcRelContainedInSpatialStructure` for the new entity), so
 * this helper deliberately skips it.
 *
 * Returns the number of relationships touched so callers can log
 * useful telemetry. Returns 0 silently when the source has no
 * relationships — that's a valid case.
 */

import { stepText } from '../_emit-helpers.js';
import { generateIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import { propertyDefinitionRefsOfValue, type IfcDataStore } from '@ifc-lite/parser';
import { type IfcAttributeValue, type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import { readRelationAttributes } from './placement-core.js';
import { asRef, createStyleEntityReader, refList } from '../style-entity-reader.js';
import { sessionAssociationCandidates, sourceAssociationCandidates } from '../source-relationships.js';
import { cloneEffectiveMetadata } from './metadata-clone-effective.js';
import { settleOwnWhole } from './metadata-clone-whole.js';
import { deletedDefinitions } from '../deleted-definitions.js';
import { refToken } from '../copy-frame.js';

/** Relationship entity types we touch (case follows STEP storage form). */
const RELATIONSHIPS_TO_CLONE = [
  // [type, related-objects-attribute-index, related-object-is-list-of-refs?]
  ['IFCRELDEFINESBYPROPERTIES', 4],
  ['IFCRELDEFINESBYTYPE', 4],
  ['IFCRELASSOCIATESCLASSIFICATION', 4],
  ['IFCRELASSOCIATESMATERIAL', 4],
  ['IFCRELAGGREGATES', 5],
  ['IFCRELNESTS', 5],
] as const;

export interface CloneMetadataResult {
  /** Number of the source's relationships that at least one target now shares, by joining or by its own relation. */
  relationshipsTouched: number;
}

/** These schema-known relationship slots are lists of entity references.
 * Parsed numeric IDs must become explicit reference tokens for overlay writes;
 * retaining numeric literals would disconnect every member on STEP export. */
function appendTargetsToList(raw: unknown, targets: number[]): IfcAttributeValue[] {
  return [...refList(raw), ...targets].map(refToken);
}

export function cloneElementMetadata(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  editor: StoreEditor,
  sourceExpressId: number,
  targetExpressIds: number[],
  guidRandom?: RandomSource,
): CloneMetadataResult {
  if (targetExpressIds.length === 0) return { relationshipsTouched: 0 };

  // Dedupe caller-side input so a target listed twice doesn't
  // produce two appends. The per-rel `currentRelated.includes`
  // guard below would catch it on the second pass, but on the
  // first pass both copies would land in the new list.
  const uniqueTargets = Array.from(new Set(targetExpressIds));
  const editedProperties = new Set<string>(), editedQuantities = new Set<string>();
  // Made once for all three steps: it reads every quantity of the source from the file (#14881).
  // The steps between write to relationships and targets, never to the source.
  const sourceChanges = view.getEffectiveChanges(sourceExpressId);
  for (const change of sourceChanges) {
    if (change.entityId !== sourceExpressId || change.setName === undefined) continue;
    // Edited source values are copied through the effective mutation view
    // below, not by sharing their stale source definition.
    if (change.kind === 'property') editedProperties.add(change.setName);
    if (change.kind === 'quantity') editedQuantities.add(change.setName);
  }
  const isDeleted = deletedDefinitions(view, sourceExpressId, sourceChanges);
  const heldSets = new Map<number, Set<number>>();
  const heldBy = (target: number): Set<number> => {
    let held = heldSets.get(target);
    if (!held) {
      heldSets.set(target, held = new Set());
      for (const { expressId } of sessionAssociationCandidates(dataStore, view, target, ['IFCRELDEFINESBYPROPERTIES'])) {
        const attributes = readRelationAttributes(dataStore, view, editor, expressId);
        if (!attributes || !refList(attributes[4]).includes(target)) continue;
        for (const setId of propertyDefinitionRefsOfValue(attributes[5], asRef)) held.add(setId);
      }
    }
    return held;
  };

  const readExported = createStyleEntityReader(dataStore, editor, 'exported');
  const definitionNamed = (id: number) => {
    const definition = readExported(id);
    const definitionType = definition?.type.toUpperCase() ?? editor.getEntityType(id)?.toUpperCase();
    const quantity = definitionType === 'IFCELEMENTQUANTITY';
    const attributes = quantity || definitionType === 'IFCPROPERTYSET' ? definition?.attributes ?? null : null;
    const name = attributes?.[2];
    // Logical set deletion is applied during STEP export rather than by
    // editing the source relationship. Sharing that raw membership would
    // restore the deleted set on the new piece.
    const deleted = attributes !== null && attributes !== undefined && isDeleted(id, definitionType, attributes);
    return { id, quantity, deleted, name: typeof name === 'string' ? name : null };
  };
  const propertyNames = new Map<number, Set<string>>(), quantityNames = new Map<number, Set<string>>();
  const namesFor = (id: number, quantity: boolean): Set<string> => {
    const cache = quantity ? quantityNames : propertyNames;
    let names = cache.get(id);
    if (!names) {
      const sets = quantity
        ? view.getQuantitiesForEntity(id)
        : view.getForEntity(id);
      names = new Set(sets.map(set => set.name));
      for (const setId of heldBy(id)) {
        const def = definitionNamed(setId);
        if (def.quantity === quantity && def.name !== null) names.add(def.name);
      }
      cache.set(id, names);
    }
    return names;
  };

  const mayShare = ({ name, quantity, deleted }: ReturnType<typeof definitionNamed>, target: number, alone: boolean): boolean =>
    !deleted && (name === null
      // An edited set named beside others stays shared: `cloneEffectiveMetadata`
      // carries the edits onto it, and its other members keep their IFC class.
      || (!(quantity ? editedQuantities.has(name) : alone && editedProperties.has(name))
        // A builder may already have authored canonical metadata for this piece.
        // Retain that same-name set (especially its newly measured quantities),
        // and share only distinct imported sets. The source itself is untouched.
        && !namesFor(target, quantity).has(name)));

  let touched = 0;
  // Snapshot sets each target already held BEFORE sharing source relations so
  // `cloneEffectiveMetadata` does not mistake a just-shared set for a builder-owned one (#14891).
  const preExistingProperties = new Map(uniqueTargets.map(target => [target, new Set(namesFor(target, false))] as const));
  // Targets whose one IfcRelAggregates is settled: a source listed in two gives them only the first.
  const settled = new Set<number>();
  for (const [type, index] of RELATIONSHIPS_TO_CLONE) {
    for (const { expressId: relId } of sourceAssociationCandidates(dataStore, view, sourceExpressId, [type])) {
      const attrs = readRelationAttributes(dataStore, view, editor, relId);
      if (!attrs) continue;
      const currentRelated = refList(attrs[index]);
      if (!currentRelated.includes(sourceExpressId)) continue;
      const definitions = type === 'IFCRELDEFINESBYPROPERTIES'
        ? propertyDefinitionRefsOfValue(attrs[5], asRef).map(definitionNamed) : [];
      const joining: number[] = [];
      let moved = false;
      // Targets that take only some of the relation's sets, by those sets (#14583).
      const partial = new Map<string, { targets: number[]; setIds: number[] }>();
      for (const target of uniqueTargets) {
        // Skip targets that are already in the list — avoids duplicates
        // when this is called twice for the same operation (idempotent).
        if (currentRelated.includes(target)) continue;
        if (type === 'IFCRELAGGREGATES') {
          if (settled.has(target)) continue;
          settled.add(target);
          const own = settleOwnWhole(dataStore, view, editor, target, asRef(attrs[4]));
          if (own === 'moved') moved = true;
          if (own !== 'none') continue;
        }
        const shared = definitions.filter(definition => mayShare(definition, target, definitions.length === 1) && !heldBy(target).has(definition.id));
        if (shared.length === definitions.length) joining.push(target);
        else if (shared.length > 0) {
          const setIds = shared.map(({ id }) => id), key = setIds.join();
          const group = partial.get(key);
          if (group) group.targets.push(target);
          else partial.set(key, { targets: [target], setIds });
        }
        for (const { id, name, quantity } of shared) {
          heldBy(target).add(id);
          if (name !== null) namesFor(target, quantity).add(name);
        }
      }
      if (joining.length > 0) editor.setPositionalAttribute(relId, index, appendTargetsToList(attrs[index], joining));
      // Joining the relation would hand these targets the sets they must not get.
      for (const { targets, setIds } of partial.values()) {
        // Several sets stay a plain list in the session; STEP export spells the type (#14588).
        const owner = asRef(attrs[1]), sets = setIds.map(refToken);
        editor.addEntity('IfcRelDefinesByProperties', [
          generateIfcGuid(guidRandom), owner === null ? null : refToken(owner),
          stepText(attrs[2]), stepText(attrs[3]),
          targets.map(refToken), sets.length === 1 ? sets[0] : sets,
        ]);
      }
      if (joining.length > 0 || partial.size > 0 || moved) touched++;
    }
  }
  cloneEffectiveMetadata(view, editor, sourceExpressId, uniqueTargets, dataStore, sourceChanges, target => preExistingProperties.get(target) ?? new Set());
  return { relationshipsTouched: touched };
}
