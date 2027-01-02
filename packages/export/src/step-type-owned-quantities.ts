/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { editedQuantityUnit, editsInSets, extractTypeEntityOwnQuantities, getInheritanceChainAcrossSchemas, quantitySetsUnchanged, type IfcEntity, type QuantityUnitEdit } from '@ifc-lite/parser';
import type { Quantity, QuantitySet } from '@ifc-lite/data';
import type { ExportPass } from './step-export-types.js';
import { getTypeOwnedHasPropertySetIds, type PropertySetContext } from './step-property-set-readers.js';
import type { SharedSetDetachments } from './step-pset-copy-on-write.js';
import { readStepSlots, replaceStepArgument } from './step-argument-parser.js';
import { stepRecordHead } from './step-record-frame.js';
import { quantityTypeToIfcType } from './step-serialization.js';
import { changedCount, quantityValueToken } from './quantity-count-value.js';
import type { ChangedValue } from './changed-integer-values.js';
import { generateQuantityAtom, quantityUnitReference } from './step-property-set-generators.js';
import { acceptedQuantityEdit } from './quantity-values.js';
import { copySetIdentity } from './step-overlay-property-base.js';
import { nativeSetLine, decodeNativeSetLine } from './step-native-set-record.js';
import { warnAboutRecords } from './record-warnings.js';
import { retainReusedMember } from './step-shared-atom-retention.js';
import { carryRenamedTypeQuantityEdits, type CarriedQuantityEdits } from './step-renamed-set-carry.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function isMissingMeasurement(source: object): boolean {
  return Reflect.get(source, MISSING_MEASUREMENT_SYMBOL) === true;
}

function copyMissingMeasurement<T extends object>(source: object, target: T): T {
  if (isMissingMeasurement(source)) {
    Object.defineProperty(target, MISSING_MEASUREMENT_SYMBOL, { value: true, enumerable: false, configurable: true });
  }
  return target;
}

function sameQuantityList(left: readonly Quantity[], right: readonly Quantity[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.name !== b.name
      || a.type !== b.type
      || a.value !== b.value
      || a.unit !== b.unit
      || isMissingMeasurement(a) !== isMissingMeasurement(b)
    ) return false;
  }
  return true;
}

/** Native atoms are retained independently of the lossy numeric quantity projection. */
export interface TypeQuantitySource {
  readonly setId: number;
  readonly line: string;
  readonly entity: IfcEntity;
  readonly members: readonly number[];
  readonly quantities?: readonly Quantity[];
  readonly unitSymbols?: ReadonlyMap<string, string | undefined>;
  /** The session's edit of a member of this set, not of another one of its name. */
  readonly edit?: (name: string) => QuantityUnitEdit | undefined;
}

/** The current line of a set or quantity of type `entityId`. An edit it refuses is a warning about both: the export may write a copy instead. */
function typeSetLine(pass: ExportPass, ctx: PropertySetContext, entityId: number, id: number): string {
  const refused: string[] = [];
  const line = nativeSetLine(ctx, id, pass.sourceSchema, pass.modifiedAttributes.get(id), refused);
  warnAboutRecords(pass, [id, entityId], ...refused);
  return line;
}

const isSimpleQuantity = (type: string): boolean => getInheritanceChainAcrossSchemas(type).includes('IfcPhysicalSimpleQuantity');

/** The record a simple quantity names as its `Unit`, when the session deleted it: no written record may name it (#14672). */
function deletedUnit(pass: ExportPass, quantity: IfcEntity): number | undefined {
  const unit = quantity.attributes[2];
  return typeof unit === 'number' && isSimpleQuantity(quantity.type) && pass.effective.isDeleted(unit) ? unit : undefined;
}

/** Keeps the source quantities that copied sets name. One whose unit was deleted is copied too, so its record is not needed. */
export function retainTypeQuantityMembers(pass: ExportPass, ctx: PropertySetContext): void {
  for (const { entityId, sourceSets } of pass.newQuantitySets) {
    for (const id of (sourceSets ?? []).flatMap(source => source?.members ?? [])) {
      const copied = pass.willBeEmitted(entityId) && pass.willBeEmitted(id)
        && deletedUnit(pass, decodeNativeSetLine(nativeSetLine(ctx, id, pass.sourceSchema, pass.modifiedAttributes.get(id)), id)) !== undefined;
      if (!copied) retainReusedMember(pass, entityId, id);
    }
  }
}

/** Use canonical full-base claims; only unchanged relationship-owned siblings can pass through. */
export function projectTypeQuantityEdits(
  pass: ExportPass, ctx: PropertySetContext, entityId: number, qsetNames: Set<string>,
  relationships: readonly { relId: number; psetId: number }[],
): { qsets: QuantitySet[]; base: QuantitySet[]; carried: CarriedQuantityEdits } {
  const mutationView = ctx.mutationView!;
  const ownIds = new Set(pass.typeOwnedPsetIdsByEntity.get(entityId) ?? getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective));
  const ownBase = extractTypeEntityOwnQuantities(ctx.dataStore, entityId, mutationView).map(set => copySetIdentity(set, {
    name: set.name, globalId: set.globalId, quantities: set.quantities.map(q => copyMissingMeasurement(q, {
      name: q.name, type: q.type, value: q.value, unit: q.explicitUnit,
      ...(q.explicitUnitUnresolved ? { explicitUnitUnresolved: q.explicitUnitUnresolved } : {}),
    })),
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
      quantities: source.quantities.map(q => copyMissingMeasurement(q, { name: q.name, type: q.type, value: q.value, unit: q.explicitUnit })) }));
  }
  const projected = mutationView.getQuantitiesForEntity(entityId, () => [...ownBase, ...relatedBase], true);
  for (const set of relatedBase) {
    const replacement = projected.find(candidate => candidate.globalId === set.globalId);
    if (!replacement || !sameQuantityList(replacement.quantities, set.quantities)) {
      throw new Error('Relationship-attached Type quantity edits are unsupported');
    }
  }
  const relatedGuids = new Set(relatedBase.map(set => set.globalId));
  const ownProjected = projected.filter(set => !relatedGuids.has(set.globalId));
  const carried: CarriedQuantityEdits = new Map();
  return { qsets: carryRenamedTypeQuantityEdits(mutationView, entityId, ownBase, sourceBase, ownProjected, qsetNames, carried), base: ownBase, carried };
}

/** Associate regenerated instances with their canonical source identity, not merely their name. */
export function collectTypeQuantitySources(
  pass: ExportPass, ctx: PropertySetContext, entityId: number, qsets: readonly QuantitySet[],
  affectedNames: ReadonlySet<string>, detachments: SharedSetDetachments, carried?: CarriedQuantityEdits,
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
    if (ctx.mutationView?.isQuantitySetDeleted?.(entityId, typeof name === 'string' ? name : '', id) === true) {
      replacements.set(id, null);
      detachments.withholdTypeOwned(id, entityId);
      continue;
    }
    if (typeof name !== 'string' || !affectedNames.has(name)) continue;
    const members = entity.attributes[5];
    if (!Array.isArray(members) || members.some(ref => typeof ref !== 'number')) {
      throw new Error(`Type quantity set #${id} has unreadable native members`);
    }
    const sources = raw.get(name) ?? [];
    sources.push({ setId: id, line, entity, members: members as number[] });
    raw.set(name, sources);
  }
  const canonical = extractTypeEntityOwnQuantities(ctx.dataStore, entityId, ctx.mutationView ?? undefined);
  const view = ctx.mutationView;
  if (view) {
    // What an undone edit left as the file has it is not written again, and so needs no GlobalId to find it by.
    const base = canonical.map(set => ({ ...set, quantities: set.quantities.map(q => copyMissingMeasurement(q, { ...q, unit: q.explicitUnit })) }));
    const moved = new Set([...carried?.keys() ?? []].map(set => set.name));
    const unchanged = new Set([...raw.keys()].filter(name => !moved.has(name) && quantitySetsUnchanged(view, entityId, name, base, qsets)));
    for (const name of unchanged) raw.delete(name);
    qsets = qsets.filter(set => !unchanged.has(set.name));
  }
  const byGuid = new Map<string, TypeQuantitySource>();
  for (const sources of raw.values()) for (const source of sources) {
    const guid = source.entity.attributes[0];
    if (typeof guid !== 'string' || !guid || byGuid.has(guid)) throw new Error('Native type quantity definition identity is missing or ambiguous');
    byGuid.set(guid, source);
  }
  const selected: Array<TypeQuantitySource | undefined> = [];
  const activeSets: QuantitySet[] = [];
  const seen = new Set<string>();
  const editOf = editsInSets(ctx.mutationView, entityId, qsets);
  for (const qset of qsets) {
    const source = qset.globalId ? byGuid.get(qset.globalId) : undefined;
    if (qset.globalId && (!source || seen.has(qset.globalId))) throw new Error(`Projected type quantity identity ${qset.globalId} is missing or ambiguous among ${[...byGuid.keys()].join(',')}`);
    // A set made again under the name of a deleted one is new, and the deleted one is not written.
    if (!source && raw.has(qset.name) && !ctx.mutationView?.isQuantitySetDeleted?.(entityId, qset.name)) throw new Error('Projected type quantity identity cannot be associated with its native definition');
    if (qset.globalId) seen.add(qset.globalId);
    const base = canonical.find(set => set.globalId === qset.globalId);
    const quantities = base?.quantities.map(q => copyMissingMeasurement(q, { name: q.name, type: q.type, value: q.value, unit: q.explicitUnit })) ?? [];
    // A unit that cannot be read has no symbol to compare, so removing it shows in the edit only (#14672).
    const redirected = carried?.get(qset);
    const edit = (name: string) => acceptedQuantityEdit(
      redirected?.has(name) ? redirected.get(name) : editOf(qset, name),
      qset.quantities.find(row => row.name === name),
    );
    const unreadableRemoved = base?.quantities.some(q => q.explicitUnitUnresolved && edit(q.name)?.unitRemoved);
    if (source && !unreadableRemoved && sameQuantityList(quantities, qset.quantities)) continue;
    if (source) {
      replacements.set(source.setId, null);
      detachments.withholdTypeOwned(source.setId, entityId);
      // Removing the last numeric member drops only this instance's ownership;
      // opaque native members still require a retained copied definition.
      const opaque = source.members.some(id => !getInheritanceChainAcrossSchemas(pass.effective.typeOf(id) ?? '').includes('IfcPhysicalSimpleQuantity'));
      if (qset.quantities.length === 0 && !opaque) continue;
    }
    activeSets.push(qset);
    selected.push(source ? { ...source, quantities, edit, unitSymbols: new Map(base?.quantities.map(q => [q.name, q.explicitUnit]) ?? []) } : undefined);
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

/** Copy edited atoms, and those whose unit was deleted, only. Other untouched units, Formula and opaque physical quantities retain their IDs. */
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
  const addCopy = (line: string, type: string): number => {
    const slots = readStepSlots(line);
    if (!slots) throw new Error('Type quantity edited copy has invalid native slots');
    const id = ctx.allocateExpressId();
    lines.push(`#${id}=${type}(${slots.slots.join(',')});`); memberIds.push(id);
    return id;
  };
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
    const simple = isSimpleQuantity(entity.type);
    if (simple && first && base && !quantity) continue;
    if (name !== null) remaining.delete(name);
    const mutation = quantity && source.edit?.(quantity.name);
    const nativeUnit = entity.attributes[2] ?? null;
    const changed = first && quantity && (!base || quantity.type !== base.type || quantity.value !== base.value || quantity.unit !== base.unit
      || isMissingMeasurement(quantity) !== isMissingMeasurement(base)
      || (simple && mutation?.unitRemoved && nativeUnit !== null));
    const lostUnit = deletedUnit(pass, entity);
    if (!changed || !quantity) {
      if (lostUnit === undefined) { memberIds.push(id); continue; }
      const type = entity.type.toUpperCase();
      ctx.units?.reportDropped(lostUnit, { subject: `${qset.name}.${name ?? ''}`, entityId, quantityType: type });
      addCopy(replaced(line, 2, '$'), type);
      continue;
    }
    const targetType = quantityTypeToIfcType(quantity.type);
    if (!simple) {
      throw new Error(`Type quantity #${id} requires an explicit native entity edit`);
    }
    const symbol = source.unitSymbols?.get(quantity.name);
    const sameKind = entity.type.toUpperCase() === targetType;
    const unit = editedQuantityUnit(mutation, sameKind, symbol);
    const use = { subject: `${qset.name}.${quantity.name}`, entityId, quantityType: targetType };
    let copy = replaced(line, 3, quantityValueToken(quantity, pass.countSchema));
    if (unit === 'removed') copy = replaced(copy, 2, '$');
    else if (typeof unit === 'object') {
      const unitId = quantityUnitReference(ctx, unit.named, targetType, pass.effective, use);
      copy = replaced(copy, 2, unitId === null ? '$' : `#${unitId}`);
    } else if ((unit === 'dropped' || lostUnit !== undefined) && nativeUnit !== null) {
      ctx.units?.reportDropped(typeof nativeUnit === 'number' ? nativeUnit : null, use);
      copy = replaced(copy, 2, '$');
    }
    noteCount(quantity, addCopy(copy, targetType));
  }
  for (const quantity of remaining.values()) {
    const atom = generateQuantityAtom(ctx, quantity, pass.effective, { entityId, setName: qset.name }, undefined, pass.countSchema);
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
