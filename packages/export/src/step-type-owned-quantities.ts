/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractTypeEntityOwnQuantities, getInheritanceChainAcrossSchemas, getAttributeNamesForSchema, getAttributeTypeForSchema, measureUnit, type IfcEntity } from '@ifc-lite/parser';
import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { ExportPass } from './step-export-types.js';
import { getTypeOwnedHasPropertySetIds, findUnitId, type PropertySetContext } from './step-property-set-readers.js';
import type { SharedSetDetachments } from './step-pset-copy-on-write.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { stepRecordHead } from './step-record-frame.js';
import { quantityTypeToIfcType } from './step-serialization.js';
import { changedCount, quantityValueToken } from './quantity-count-value.js';
import type { ChangedValue } from './changed-integer-values.js';
import { generateQuantityAtom } from './step-property-set-generators.js';
import { copySetIdentity } from './step-overlay-property-base.js';
import { nativeSetLine, decodeNativeSetLine } from './step-native-set-record.js';
import { warnAboutRecords } from './record-warnings.js';

/** Native atoms are retained independently of the lossy numeric quantity projection. */
export interface TypeQuantitySource {
  readonly setId: number;
  readonly line: string;
  readonly entity: IfcEntity;
  readonly members: readonly number[];
  readonly quantities?: readonly Quantity[];
  readonly unitSymbols?: ReadonlyMap<string, string | undefined>;
  readonly unitTypes?: ReadonlyMap<string, string | undefined>;
}

/** The current line of a set or quantity of type `entityId`. An edit it refuses is a warning about both: the export may write a copy instead. */
function typeSetLine(pass: ExportPass, ctx: PropertySetContext, entityId: number, id: number): string {
  const refused: string[] = [];
  const line = nativeSetLine(ctx, id, pass.sourceSchema, pass.modifiedAttributes.get(id), refused);
  warnAboutRecords(pass, [id, entityId], ...refused);
  return line;
}

/** Use canonical full-base claims; only unchanged relationship-owned siblings can pass through. */
export function projectTypeQuantityEdits(
  pass: ExportPass, ctx: PropertySetContext, entityId: number, qsetNames: ReadonlySet<string>,
  relationships: readonly { relId: number; psetId: number }[],
): { qsets: QuantitySet[] } {
  const mutationView = ctx.mutationView!;
  const ownIds = new Set(pass.typeOwnedPsetIdsByEntity.get(entityId) ?? getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective));
  const ownBase = extractTypeEntityOwnQuantities(ctx.dataStore, entityId, mutationView).map(set => copySetIdentity(set, {
    name: set.name, globalId: set.globalId, quantities: set.quantities.map(q => ({ name: q.name, type: q.type, value: q.value, unit: q.explicitUnit })),
  }));
  const sourceBase = extractTypeEntityOwnQuantities(ctx.dataStore, entityId);
  const relatedBase: QuantitySet[] = [];
  const nativeEditIds = new Set([...(mutationView.getAttributeOverrideEntityIds?.() ?? []),
    ...pass.modifiedAttributes.keys(), ...(mutationView.getTombstones?.() ?? [])]);
  for (const { relId, psetId } of relationships) {
    if (ownIds.has(psetId)) continue;
    const currentQuantitySet = !pass.effective.isDeleted(psetId) && pass.effective.typeOf(psetId) === 'IFCELEMENTQUANTITY';
    // @raw-entity-enumeration-ok original source type detects a related quantity set retyped/deleted in the effective view, so the unsupported edit cannot bypass refusal
    if (!currentQuantitySet && ctx.dataStore.entityIndex.byId.get(psetId)?.type !== 'IFCELEMENTQUANTITY') continue;
    const native = decodeNativeSetLine(typeSetLine(pass, ctx, entityId, psetId), psetId);
    const name = native.attributes[2];
    if (typeof name !== 'string' || !qsetNames.has(name)) continue;
    const activeEdit = mutationView.getQuantityMutation === undefined
      || mutationView.isQuantitySetDeleted?.(entityId, name)
      || mutationView.getMutations().some(row => row.entityId === entityId && row.psetName === name
        && typeof row.propName === 'string' && mutationView.getQuantityMutation(entityId, name, row.propName));
    if (!activeEdit) continue;
    const source = typeof native.attributes[0] === 'string'
      ? sourceBase.find(set => set.globalId === native.attributes[0]) : undefined;
    const nativeMembers = native.attributes[5];
    if (!source || !source.globalId || source.name !== name
      || sourceBase.filter(set => set.globalId === source.globalId).length !== 1
      || ownBase.some(set => set.globalId === source.globalId)
      || !currentQuantitySet || nativeEditIds.has(relId) || nativeEditIds.has(psetId) || !Array.isArray(nativeMembers)
      || nativeMembers.some(id => typeof id !== 'number' || pass.effective.isDeleted(id) || nativeEditIds.has(id))) {
      throw new Error('Relationship-attached Type quantity edits are unsupported');
    }
    // @raw-entity-enumeration-ok original unit type complements the effective type when an active edit retypes a source unit away from its schema family; both bases trigger refusal
    if (source.quantities.some(quantity => quantity.explicitUnit !== undefined)
      && [...nativeEditIds].some(id => [
        pass.effective.typeOf(id), ctx.dataStore.entityIndex.byId.get(id)?.type,
      ].some(type => getInheritanceChainAcrossSchemas(type ?? '').some(parent => [
        'IfcNamedUnit', 'IfcDerivedUnit', 'IfcDerivedUnitElement', 'IfcMeasureWithUnit', 'IfcDimensionalExponents',
      ].includes(parent))))) {
      throw new Error('Relationship-attached Type quantity edits are unsupported');
    }
    relatedBase.push(copySetIdentity(source, { name: source.name, globalId: source.globalId,
      quantities: source.quantities.map(q => ({ name: q.name, type: q.type, value: q.value, unit: q.explicitUnit })) }));
  }
  const projected = mutationView.getQuantitiesForEntity(entityId, () => [...ownBase, ...relatedBase], true);
  for (const set of relatedBase) {
    const replacement = projected.find(candidate => candidate.globalId === set.globalId);
    if (!replacement || JSON.stringify(replacement.quantities) !== JSON.stringify(set.quantities)) {
      throw new Error('Relationship-attached Type quantity edits are unsupported');
    }
  }
  const relatedGuids = new Set(relatedBase.map(set => set.globalId));
  return { qsets: projected.filter(set => !relatedGuids.has(set.globalId)) };
}

/** Associate regenerated instances with their canonical source identity, not merely their name. */
export function collectTypeQuantitySources(
  pass: ExportPass, ctx: PropertySetContext, entityId: number, qsets: readonly QuantitySet[],
  affectedNames: ReadonlySet<string>, detachments: SharedSetDetachments,
): { qsets: QuantitySet[]; sourceSets: Array<TypeQuantitySource | undefined> } {
  const ids = pass.typeOwnedPsetIdsByEntity.get(entityId) ?? getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective);
  pass.typeOwnedPsetIdsByEntity.set(entityId, ids);
  const raw = new Map<string, TypeQuantitySource[]>();
  const replacements = new Map<number, number | null>();
  for (const id of ids) {
    if (pass.effective.typeOf(id) !== 'IFCELEMENTQUANTITY') continue;
    const line = typeSetLine(pass, ctx, entityId, id);
    const entity = decodeNativeSetLine(line, id);
    const name = entity.attributes[2];
    if (typeof name !== 'string' || !affectedNames.has(name)) continue;
    const members = entity.attributes[5];
    if (!Array.isArray(members) || members.some(ref => typeof ref !== 'number')) {
      throw new Error(`Type quantity set #${id} has unreadable native members`);
    }
    const sources = raw.get(name) ?? [];
    sources.push({ setId: id, line, entity, members: members as number[] });
    raw.set(name, sources);
    if (ctx.mutationView?.isQuantitySetDeleted?.(entityId, name)) {
      replacements.set(id, null);
      detachments.withholdTypeOwned(id, entityId);
    }
  }
  const canonical = extractTypeEntityOwnQuantities(ctx.dataStore, entityId, ctx.mutationView ?? undefined);
  const byGuid = new Map<string, TypeQuantitySource>();
  for (const sources of raw.values()) for (const source of sources) {
    const guid = source.entity.attributes[0];
    if (typeof guid !== 'string' || !guid || byGuid.has(guid)) throw new Error('Native type quantity definition identity is missing or ambiguous');
    byGuid.set(guid, source);
  }
  const selected: Array<TypeQuantitySource | undefined> = [];
  const activeSets: QuantitySet[] = [];
  const seen = new Set<string>();
  for (const qset of qsets) {
    const source = qset.globalId ? byGuid.get(qset.globalId) : undefined;
    if (qset.globalId && (!source || seen.has(qset.globalId))) throw new Error(`Projected type quantity identity ${qset.globalId} is missing or ambiguous among ${[...byGuid.keys()].join(',')}`);
    if (!source && raw.has(qset.name)) throw new Error('Projected type quantity identity cannot be associated with its native definition');
    if (qset.globalId) seen.add(qset.globalId);
    const base = canonical.find(set => set.globalId === qset.globalId);
    const quantities = base?.quantities.map(q => ({ name: q.name, type: q.type, value: q.value, unit: q.explicitUnit })) ?? [];
    if (source && JSON.stringify(quantities) === JSON.stringify(qset.quantities.map(q => ({ name: q.name, type: q.type, value: q.value, unit: q.unit })))) continue;
    if (source) {
      replacements.set(source.setId, null);
      detachments.withholdTypeOwned(source.setId, entityId);
      // Removing the last numeric member drops only this instance's ownership;
      // opaque native members still require a retained copied definition.
      const opaque = source.members.some(id => !getInheritanceChainAcrossSchemas(pass.effective.typeOf(id) ?? '').includes('IfcPhysicalSimpleQuantity'));
      if (qset.quantities.length === 0 && !opaque) continue;
    }
    activeSets.push(qset);
    selected.push(source ? { ...source, quantities, unitSymbols: new Map(base?.quantities.map(q => [q.name, q.explicitUnit]) ?? []), unitTypes: new Map(base?.quantities.map(q => [q.name, q.explicitUnitType]) ?? []) } : undefined);
  }
  pass.typeOwnedQuantityIdsByEntity.set(entityId, replacements);
  pass.addedTypeOwnedQuantityIds.set(entityId, []);
  pass.rewrittenEntityIds.add(entityId);
  return { qsets: activeSets, sourceSets: selected };
}

function replaced(line: string, slot: number, value: string): string {
  const result = replaceStepArgument(line, slot, value);
  if (result === null) throw new Error('Type quantity copy cannot preserve its native STEP slots');
  return result;
}

/** Copy edited atoms only. Untouched units, Formula and opaque physical quantities retain their IDs. */
export function generateTypeQuantityCopy(
  pass: ExportPass, freshGlobalId: () => string, ctx: PropertySetContext,
  entityId: number, qset: QuantitySet, source: TypeQuantitySource,
): { lines: string[]; count: number; setId: number; changedValues: ChangedValue[] } {
  const lines: string[] = [];
  const changedValues: ChangedValue[] = [];
  const noteCount = (quantity: Quantity, id: number) => {
    const changed = changedCount(ctx.dataStore, entityId, id, qset.name, quantity, pass.countSchema);
    if (changed !== null) changedValues.push(changed);
  };
  const memberIds: number[] = [];
  const usedNames = new Set<string>();
  const remaining = new Map(qset.quantities.map(quantity => [quantity.name, quantity]));
  for (const id of source.members) {
    if (!pass.willBeEmitted(id) || pass.withheldRefIds.has(id)) continue;
    const line = typeSetLine(pass, ctx, entityId, id);
    const entity = decodeNativeSetLine(line, id);
    const name = typeof entity.attributes[0] === 'string' ? entity.attributes[0] : null;
    const first = name !== null && !usedNames.has(name);
    if (name !== null) usedNames.add(name);
    const quantity = name === null ? undefined : qset.quantities.find(q => q.name === name);
    const base = name === null ? undefined : source.quantities?.find(q => q.name === name);
    const simple = getInheritanceChainAcrossSchemas(entity.type).includes('IfcPhysicalSimpleQuantity');
    if (simple && first && base && !quantity) continue;
    if (name !== null) remaining.delete(name);
    const changed = first && quantity && (!base || quantity.type !== base.type || quantity.value !== base.value || quantity.unit !== base.unit);
    if (!changed || !quantity) { memberIds.push(id); continue; }
    const mutation = ctx.mutationView?.getQuantityMutation(entityId, qset.name, quantity.name);
    const targetType = quantityTypeToIfcType(quantity.type);
    if (!getInheritanceChainAcrossSchemas(entity.type).includes('IfcPhysicalSimpleQuantity')) {
      throw new Error(`Type quantity #${id} requires an explicit native entity edit`);
    }
    const retainedUnitType = name === null ? undefined : source.unitTypes?.get(name);
    if (!mutation?.unitRemoved && retainedUnitType
      && (mutation?.unit === undefined || mutation.unit === source.unitSymbols?.get(name ?? ''))) {
      const valueAttribute = getAttributeNamesForSchema(targetType, pass.sourceSchema)[3];
      const valueType = valueAttribute ? getAttributeTypeForSchema(targetType, valueAttribute, pass.sourceSchema) : undefined;
      const expectedUnit = valueType ? measureUnit(valueType) : undefined;
      if (!expectedUnit || expectedUnit.kind !== 'typed' || expectedUnit.unitType !== retainedUnitType) {
        throw new Error(`Type quantity #${id} unit dimension is incompatible with ${targetType}`);
      }
    }
    let copy = replaced(line, 3, quantityValueToken(quantity, pass.countSchema));
    // Omitted unit intent retains the native reference, including non-length units.
    if (mutation?.unitRemoved) copy = replaced(copy, 2, '$');
    else if (mutation?.unit !== undefined) {
      if (name === null || mutation.unit !== source.unitSymbols?.get(name)) {
        const unitId = targetType === 'IFCQUANTITYLENGTH' ? findUnitId(ctx, mutation.unit, pass.effective) : null;
        if (unitId === null) throw new Error(`Type quantity #${id} unit edit cannot resolve a native reference`);
        copy = replaced(copy, 2, `#${unitId}`);
      }
    }
    const newId = ctx.allocateExpressId();
    const slots = readStepSlots(copy);
    if (!slots) throw new Error('Type quantity edited copy has invalid native slots');
    copy = `#${newId}=${targetType}(${slots.slots.join(',')});`;
    lines.push(copy); memberIds.push(newId);
    noteCount(quantity, newId);
  }
  for (const quantity of remaining.values()) {
    const atom = generateQuantityAtom(ctx, quantity, pass.effective, true, pass.countSchema);
    lines.push(atom.line); memberIds.push(atom.id);
    noteCount(quantity, atom.id);
  }
  if (memberIds.length === 0) throw new Error('An empty native type quantity copy cannot be emitted');
  const setId = ctx.allocateExpressId();
  // Every edited copy receives a fresh root GlobalId, matching regenerated
  // occurrence sets; the source GlobalId only associates the edit with its
  // verified native definition (#7378).
  let setLine = replaced(source.line, 0, `'${freshGlobalId()}'`);
  setLine = replaced(setLine, 5, `(${memberIds.map(id => `#${id}`).join(',')})`);
  // replaceStepArgument framed the record, so it has a head (#13370: trivia may sit before its `=`).
  lines.push(`#${setId}${setLine.slice(stepRecordHead(setLine)!.eq)}`);
  // Source-schema records; the caller converts every generated quantity line once.
  return { lines, count: lines.length, setId, changedValues };
}
