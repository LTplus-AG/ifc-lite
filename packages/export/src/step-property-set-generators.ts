/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The STEP-entity generators for property sets and quantity sets: the two
 * loops the property-set/quantity-set collection phase's output
 * (`pass.newPropertySets` / `pass.newQuantitySets`) is fed through. Split
 * out of `step-property-sets.ts` (#3184).
 */

import { serializeValue, ref, getAttributeNamesForSchema } from '@ifc-lite/parser';
import type { PropertySet, QuantitySet, Quantity } from '@ifc-lite/data';
import type { RandomSource } from '@ifc-lite/encoding';
import type { EffectiveEntityIndex } from './effective-index.js';
import type { SourceSetText } from './step-property-set-source-text.js';
import { internalPropertySetIds } from './step-internal-pset-ids.js';
import { derivedSetGlobalIds } from './step-derived-quantities.js';
import { escapeStepString, toStepReal, quantityTypeToIfcType } from './step-serialization.js';
import { serializeNominalValue } from './declared-property-type.js';
import {
  type PropertySetContext,
  findUnitId,
  generateGlobalId,
  resolveOwnerHistoryRef,
} from './step-property-set-readers.js';

/**
 * A kept GlobalId still takes its draw from a seeded `random`, so the draw
 * sequence is the one a regenerated set had before #12616. A later new set
 * then cannot draw what an earlier export with the same seed gave this one.
 */
function keptOrFresh(kept: string | undefined, random?: RandomSource): string {
  if (kept !== undefined && random === undefined) return kept;
  const fresh = generateGlobalId(random);
  return kept ?? fresh;
}

/**
 * Generate STEP entities for property sets
 */
export function generatePropertySetEntities(
  ctx: PropertySetContext,
  entityId: number,
  psets: PropertySet[],
  willBeEmitted: (id: number) => boolean,
  effective: EffectiveEntityIndex,
  typeOwnedPsetNames?: Set<string>,
  random?: RandomSource,
  sourceMembers?: ReadonlyMap<string, ReadonlyMap<string, readonly number[]>>,
  canReferenceSourceMember: (id: number) => boolean = willBeEmitted,
  sourceUnits?: ReadonlyMap<string, ReadonlyMap<string, number>>,
  keptGlobalId?: (setName: string, part: 'set' | 'rel') => string | undefined,
  sourceText?: ReadonlyMap<string, SourceSetText>,
): { lines: string[]; count: number; generatedTypeOwnedPsetIds: Map<string, number> } {
  const lines: string[] = [];
  let count = 0;
  const generatedTypeOwnedPsetIds = new Map<string, number>();
  const ownerHistoryRef = resolveOwnerHistoryRef(ctx, entityId, willBeEmitted, effective);

  for (const pset of psets) {
    // `HasProperties` is declared `SET [1:?] OF IfcProperty` in every bundled
    // schema (IFC2X3/IFC4/IFC4X3) — not OPTIONAL, so `$` is as wrong as `()`.
    // A caller is entitled to create a pset with zero properties as a
    // placeholder to fill in later (`createPropertySet`/`addPropertySet`
    // document this explicitly, and `change-set-to-ops.ts` has dedicated
    // handling for it) — that is a legitimate mutations-layer state, just one
    // with no valid STEP representation. Writing NEITHER the
    // `IFCPROPERTYSET` NOR its `IFCRELDEFINESBYPROPERTIES` is the only
    // schema-valid choice; skipping before allocating any express id also
    // keeps the id sequence free of gaps for a record that was never emitted
    // (#5199).
    if (pset.properties.length === 0) continue;
    const propertyIds: number[] = [];
    const members = sourceMembers?.get(pset.name);
    const occurrences = new Map<string, number>();
    const isDeletedMember = typeof ctx.mutationView?.isDeleted === 'function'
      ? (id: number) => ctx.mutationView!.isDeleted(id)
      : null;
    const filteredSourceIds = isDeletedMember && members ? new Map<string, readonly number[]>() : null;
    const liveSourceIds = (name: string): readonly number[] | undefined => {
      const raw = members?.get(name);
      if (!raw || !filteredSourceIds || !isDeletedMember) return raw;
      let cached = filteredSourceIds.get(name);
      if (!cached) {
        cached = raw.some(isDeletedMember) ? raw.filter((id) => !isDeletedMember(id)) : raw;
        filteredSourceIds.set(name, cached);
      }
      return cached;
    };

    // Create IfcPropertySingleValue for each property
    for (const prop of pset.properties) {
      // A property the session did not edit keeps its source atom, and with
      // it its IFC class: a list, enumerated, bounded, table, reference or
      // complex member re-serialized below would come back as flattened
      // single-value text (#5794).
      const sourceIds = liveSourceIds(prop.name);
      const occurrence = occurrences.get(prop.name) ?? 0;
      if (sourceIds) occurrences.set(prop.name, occurrence + 1);
      const sourceMemberId = sourceIds?.[occurrence];
      if (sourceMemberId !== undefined && canReferenceSourceMember(sourceMemberId)) {
        propertyIds.push(sourceMemberId);
        continue;
      }
      const propId = ctx.allocateExpressId();
      count++;

      // `prop.dataType`, not `prop.type` alone: regenerating the set rewrites
      // every property in it, and the shape-derived primitive would re-declare
      // the ones nobody edited (`IFCTEXT` → `IFCLABEL`, `IFCLENGTHMEASURE` →
      // `IFCREAL`). See `declared-property-type.ts` for when the source token
      // is trusted (#2482).
      const valueStr = serializeNominalValue(prop.value, prop.type, prop.dataType);
      // A unit the edit did not name stays the source member's own `Unit`
      // reference: `findUnitId` resolves length units only, so a mass, angle or
      // derived unit would be re-emitted as `$` (the property would then read in
      // the project unit). `sourceUnits` only holds members whose edit named no
      // unit, so reuse does not depend on the overlay carrying a unit symbol.
      const sourceUnitId = sourceUnits?.get(pset.name)?.get(prop.name);
      const unitId = sourceUnitId !== undefined && canReferenceSourceMember(sourceUnitId)
        ? sourceUnitId
        : prop.unit ? findUnitId(ctx, prop.unit, effective) : null;
      const unitStr = unitId !== null ? ref(unitId) : null;

      // A list value is an `IfcPropertyListValue`: `NominalValue` is a single
      // `IfcValue`, and a `(…)` aggregate there is not valid IFC (#5794).
      // Same four slots (Name, Specification, ListValues, Unit); an empty
      // list is `$`, as `ListValues` is OPTIONAL and `LIST [1:?]`.
      const isList = valueStr.startsWith('(');
      const entity = isList ? 'IFCPROPERTYLISTVALUE' : 'IFCPROPERTYSINGLEVALUE';
      const value = isList && valueStr === '()' ? '$' : valueStr;
      // #ID=IFCPROPERTYSINGLEVALUE('Name',$,Value,Unit);
      const line = `#${propId}=${entity}('${escapeStepString(prop.name)}',$,${value},${unitStr ? serializeValue(unitStr) : '$'});`;
      lines.push(line);
      propertyIds.push(propId);
    }

    // Create IfcPropertySet
    const psetId = ctx.allocateExpressId();
    count++;

    const propRefs = propertyIds.map(id => `#${id}`).join(',');
    const stable = internalPropertySetIds(ctx, entityId, pset.name);
    // A set that wholly replaces one from the file keeps its GlobalId (#12616).
    const globalId = stable?.set ?? keptOrFresh(keptGlobalId?.(pset.name, 'set'), random);

    // #ID=IFCPROPERTYSET('GlobalId',#ownerHistory,'Name','Description',(#props));
    const psetLine = `#${psetId}=IFCPROPERTYSET('${globalId}',${ownerHistoryRef},'${escapeStepString(pset.name)}',${sourceText?.get(pset.name)?.description ?? '$'},(${propRefs}));`;
    lines.push(psetLine);

    if (typeOwnedPsetNames?.has(pset.name)) {
      generatedTypeOwnedPsetIds.set(pset.name, psetId);
    } else {
      // Create IfcRelDefinesByProperties to link pset to entity
      const relId = ctx.allocateExpressId();
      count++;

      const relGlobalId = stable?.rel ?? keptOrFresh(keptGlobalId?.(pset.name, 'rel'), random);
      // #ID=IFCRELDEFINESBYPROPERTIES('GlobalId',#ownerHistory,$,$,(#entity),#pset);
      const relLine = `#${relId}=IFCRELDEFINESBYPROPERTIES('${relGlobalId}',${ownerHistoryRef},$,$,(#${entityId}),#${psetId});`;
      lines.push(relLine);
    }
  }

  return { lines, count, generatedTypeOwnedPsetIds };
}

/** Canonical scalar quantity serialization shared by ordinary and type-owned writers. */
export function generateQuantityAtom(
  ctx: PropertySetContext, q: Quantity, effective: EffectiveEntityIndex,
  requireExplicitUnitReference = false,
): { id: number; line: string } {
  const ifcType = quantityTypeToIfcType(q.type);
  // Type-owned writer admission must not silently reinterpret explicit intent (#7355).
  // Ordinary occurrence serialization keeps its existing API contract.
  const unitId = q.unit !== undefined && ifcType === 'IFCQUANTITYLENGTH'
    ? findUnitId(ctx, q.unit, effective) : null;
  if (requireExplicitUnitReference && q.unit !== undefined && unitId === null) {
    throw new Error(`Quantity ${q.name} explicit unit cannot resolve a native reference`);
  }
  const id = ctx.allocateExpressId();
  const unit = unitId !== null ? serializeValue(ref(unitId)) : '$';
  const formula = getAttributeNamesForSchema(ifcType, ctx.dataStore.schemaVersion).includes('Formula') ? ',$' : '';
  const line = `#${id}=${ifcType}('${escapeStepString(q.name)}',$,${unit},${toStepReal(q.value)}${formula});`;
  return { id, line };
}

/**
 * Generate STEP entities for quantity sets (IfcElementQuantity)
 */
export function generateQuantitySetEntities(
  ctx: PropertySetContext,
  entityId: number,
  qsets: QuantitySet[],
  willBeEmitted: (id: number) => boolean,
  effective: EffectiveEntityIndex,
  random?: RandomSource,
  typeOwned = false,
  sourceText?: ReadonlyMap<string, SourceSetText>,
): { lines: string[]; count: number; generatedSetIds: number[] } {
  const lines: string[] = [];
  const generatedSetIds: number[] = [];
  let count = 0;
  const ownerHistoryRef = resolveOwnerHistoryRef(ctx, entityId, willBeEmitted, effective);

  for (const qset of qsets) {
    // `Quantities` is `SET [1:?] OF IfcPhysicalQuantity` — same rule and same
    // reasoning as `HasProperties` above; see that comment (#5199).
    if (qset.quantities.length === 0) continue;
    const quantityIds: number[] = [];

    for (const q of qset.quantities) {
      const atom = generateQuantityAtom(ctx, q, effective, typeOwned);
      lines.push(atom.line); quantityIds.push(atom.id); count++;
    }

    // Create IfcElementQuantity
    const qsetId = ctx.allocateExpressId();
    count++;

    const quantRefs = quantityIds.map(id => `#${id}`).join(',');
    const stable = derivedSetGlobalIds(ctx.mutationView, entityId, qset);
    const globalId = stable?.set ?? generateGlobalId(random);

    // #ID=IFCELEMENTQUANTITY('GlobalId',#ownerHistory,'Name','Description','MethodOfMeasurement',(#quants));
    const text = sourceText?.get(qset.name);
    const qsetLine = `#${qsetId}=IFCELEMENTQUANTITY('${globalId}',${ownerHistoryRef},'${escapeStepString(qset.name)}',${text?.description ?? '$'},${text?.method ?? '$'},(${quantRefs}));`;
    lines.push(qsetLine);
    generatedSetIds.push(qsetId);

    if (typeOwned) continue;

    // Create IfcRelDefinesByProperties to link qset to entity
    const relId = ctx.allocateExpressId();
    count++;

    const relGlobalId = stable?.rel ?? generateGlobalId(random);
    const relLine = `#${relId}=IFCRELDEFINESBYPROPERTIES('${relGlobalId}',${ownerHistoryRef},$,$,(#${entityId}),#${qsetId});`;
    lines.push(relLine);
  }

  return { lines, count, generatedSetIds };
}
