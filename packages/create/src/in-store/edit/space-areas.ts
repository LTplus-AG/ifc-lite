/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { PropertyValueType, QuantityType, type Property, type Quantity } from '@ifc-lite/data';
import { generateIfcGuid, type RandomSource } from '@ifc-lite/encoding';
import { unroundedPropertyValue } from '@ifc-lite/export/step-records';
import { propertyKey, type MutablePropertyView, type PropertyMutation, type StoreEditor } from '@ifc-lite/mutations';
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, propertyDefinitionRefsOfValue, type IfcDataStore } from '@ifc-lite/parser';
import { stepText } from '../_emit-helpers.js';
import { copiedUnits } from '../copied-quantity-unit.js';
import { refToken } from '../copy-frame.js';
import { deletedDefinitions } from '../deleted-definitions.js';
import { readableMeasureScale } from '../project-measure-scales.js';
import { sourceAssociationCandidates } from '../source-relationships.js';
import { asRef, createStyleEntityReader, refList } from '../style-entity-reader.js';
import { getModelLengthUnitScale } from './length-unit-scale.js';
import { readRelationAttributes } from './placement-core.js';

/** Areas in m² and perimeters in metres. */
export interface SpaceAreas { grossArea: number; netArea: number; grossPerimeter?: number; netPerimeter?: number }
/** One live `IfcPropertySet` named `Pset_SpaceCommon` on a room, less its planned areas. */
export interface SavedSpaceCommonSet { readonly description: string | null; readonly memberIds: readonly number[] }

const sameArea = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
const namesOwnUnit = (quantity: Quantity | undefined) => quantity?.explicitUnitSiScale !== undefined || quantity?.explicitUnitUnresolved === true;
const SPACE_COMMON = 'Pset_SpaceCommon';
const SPACE_AREA_PROPERTIES = new Set(['GrossPlannedArea', 'NetPlannedArea']);

/** Fallback reader when a bare MutablePropertyView has no property extractor (#14891). */
const savedPropertiesReader = (store: IfcDataStore, view: MutablePropertyView, id: number) =>
  view.hasPropertyBase()
    ? undefined
    : (base: number) => extractPropertiesOnDemand(store, base, view, id).map(set => ({
      name: set.name,
      globalId: set.globalId ?? '',
      properties: set.properties,
    }));

/**
 * Write a room's measured areas, in the project's units. The room builder fills
 * the planned areas in `Pset_SpaceCommon` with the measured ones, so a planned
 * area that still equals its measured one follows it. A different value was
 * entered by someone and stays (#14893), except on a room `created` by this
 * edit, whose planned areas nobody can have entered.
 *
 * A planned area with a unit of its own is written in that unit, and stays when
 * the unit cannot be read. Where the project's own unit cannot be read, nothing
 * is written: a number in another unit would be wrong. A room then keeps its old
 * values, and a `created` one goes without, as the room builder leaves it (#14947).
 */
export function setSpaceAreasInStore(store: IfcDataStore, editor: StoreEditor, id: number, areas: SpaceAreas, height: number, created = false): void {
  const view = editor.getMutationView(), qto = 'Qto_SpaceBaseQuantities', common = SPACE_COMMON;
  // A session without a quantity reader does not see the sets of the file. One without a property
  // reader keeps the planned areas on an existing room: export would write its set with nothing else.
  const savedQuantities = view.hasQuantityBase() ? undefined : (base: number) => extractQuantitiesOnDemand(store, base);
  const savedProperties = created ? savedPropertiesReader(store, view, id) : undefined;
  // A room can have several sets of that name; the first one with a quantity counts.
  const measured = new Map(view.getQuantitiesForEntity(id, savedQuantities).filter(set => set.name === qto).flatMap(set => set.quantities).reverse().map(quantity => [quantity.name, quantity]));
  const planned = view.getForEntity(id, savedProperties).filter(set => set.name === common).flatMap(set => set.properties);
  const area = readableMeasureScale(store, 'IfcAreaMeasure'), volume = readableMeasureScale(store, 'IfcVolumeMeasure'), length = getModelLengthUnitScale(store);
  /** The value is in the project's unit now, so a unit of the quantity's own no longer describes it. */
  const write = (name: string, value: number, type: QuantityType) =>
    view.setQuantity(id, qto, name, value, type, namesOwnUnit(measured.get(name)) ? null : undefined);
  if (area !== null) for (const [name, quantity, si] of [['GrossPlannedArea', 'GrossFloorArea', areas.grossArea], ['NetPlannedArea', 'NetFloorArea', areas.netArea]] as const) {
    const property = planned.find(entry => entry.name === name), old = measured.get(quantity);
    if (created) {
      // A newly split room always gets its own planned areas in the project's unit (#14921, #14891).
      const dataType = property?.type === PropertyValueType.Real ? property.dataType : undefined;
      view.setProperty(id, common, name, si / area, PropertyValueType.Real, undefined, false, dataType);
    } else {
      // A planned area may name a unit of its own, and so may a measured one: compare them in m².
      const scale = property?.unit === undefined ? area : property.unitSiScale;
      const before = old && !old.explicitUnitUnresolved ? old.value * (old.explicitUnitSiScale ?? area) : undefined;
      if (typeof property?.value === 'number' && scale !== undefined) {
        const now = property.value * scale;
        // Naming no unit keeps the one the property has in the file.
        if (!sameArea(now, si) && before !== undefined && sameArea(now, before)) view.setProperty(id, common, name, si / scale, property.type, undefined, false, property.dataType);
      }
    }
    write(quantity, si / area, QuantityType.Area);
  } else if (created) {
    for (const name of ['GrossFloorArea', 'NetFloorArea']) view.deleteQuantity(id, qto, name);
    for (const name of ['GrossPlannedArea', 'NetPlannedArea']) if (planned.some(entry => entry.name === name)) view.deleteProperty(id, common, name);
  }
  if (volume !== null) {
    write('GrossVolume', areas.grossArea * height / volume, QuantityType.Volume);
    // Imported rooms can have a net volume, which must not stay larger than the new gross one.
    if (measured.has('NetVolume')) write('NetVolume', areas.netArea * height / volume, QuantityType.Volume);
  } else if (created) {
    for (const name of ['GrossVolume', 'NetVolume']) view.deleteQuantity(id, qto, name);
  }
  if (areas.grossPerimeter !== undefined) write('GrossPerimeter', areas.grossPerimeter / length, QuantityType.Length);
  if (areas.netPerimeter !== undefined) write('NetPerimeter', areas.netPerimeter / length, QuantityType.Length);
}

/**
 * Every live `IfcPropertySet` entity named `Pset_SpaceCommon` attached to
 * `sourceId` (from the file or an earlier split in this session), with its
 * non-area property member ids (excluding `GrossPlannedArea`/`NetPlannedArea`
 * so the new room never inherits the source's area units, #14921, #14891).
 */
function savedOwnSpaceCommonSets(
  store: IfcDataStore,
  editor: StoreEditor,
  readExported: ReturnType<typeof createStyleEntityReader>,
  sourceId: number,
): SavedSpaceCommonSet[] {
  const view = editor.getMutationView();
  const isDeleted = deletedDefinitions(view, sourceId);
  const found: SavedSpaceCommonSet[] = [];
  const seen = new Set<number>();
  for (const { expressId: relId } of sourceAssociationCandidates(store, view, sourceId, ['IFCRELDEFINESBYPROPERTIES'])) {
    const attrs = readRelationAttributes(store, view, editor, relId);
    if (!attrs || !refList(attrs[4]).includes(sourceId)) continue;
    for (const setId of propertyDefinitionRefsOfValue(attrs[5], asRef)) {
      if (seen.has(setId)) continue;
      const setEntity = readExported(setId);
      if (!setEntity || setEntity.type.toUpperCase() !== 'IFCPROPERTYSET') continue;
      const setAttrs = setEntity.attributes;
      if (setAttrs[2] !== SPACE_COMMON || isDeleted(setId, 'IFCPROPERTYSET', setAttrs)) continue;
      seen.add(setId);
      const memberIds = refList(setAttrs[4]).filter(propId => {
        const propName = readExported(propId)?.attributes[0];
        return typeof propName !== 'string' || !SPACE_AREA_PROPERTIES.has(propName);
      });
      if (memberIds.length > 0) {
        const rawDescription = setAttrs[3];
        const description = typeof rawDescription === 'string' ? rawDescription : null;
        found.push({ description, memberIds });
      }
    }
  }
  return found;
}

export function savedSpaceCommonSets(store: IfcDataStore, editor: StoreEditor, sourceId: number, external: boolean): SavedSpaceCommonSet[] {
  const view = editor.getMutationView();
  const readExported = createStyleEntityReader(store, editor, 'exported');
  const found = savedOwnSpaceCommonSets(store, editor, readExported, sourceId);
  // Include saved members moved into `Pset_SpaceCommon` from another set (e.g. `Pset_X`)
  // so newly split rooms carry those structured records without depending on `Pset_X` (#14891).
  const movedIds: number[] = [];
  for (const [name, edit] of view.getPropertyMutationsForSet(sourceId, SPACE_COMMON)) {
    if (SPACE_AREA_PROPERTIES.has(name) || edit.operation !== 'SET' || !edit.renamedFrom) continue;
    // The forced IsExternal value supersedes this rename. Importing its source
    // without replaying the rename would expose the old name on the new room.
    if (external && name === 'IsExternal') continue;
    if (edit.renamedFrom.psetName === SPACE_COMMON) continue;
    const memberId = crossSetRenameMemberId(store, editor, readExported, sourceId, edit.renamedFrom);
    if (memberId !== null && !movedIds.includes(memberId)) movedIds.push(memberId);
  }
  if (movedIds.length > 0) {
    if (found.length > 0) {
      const existing = new Set(found.flatMap(set => set.memberIds));
      const extras = movedIds.filter(id => !existing.has(id));
      if (extras.length > 0) {
        found[0] = { description: found[0].description, memberIds: [...found[0].memberIds, ...extras] };
      }
    } else {
      found.push({ description: null, memberIds: movedIds });
    }
  }
  return found;
}

/** Find the saved property entity id for a cross-set `renamedFrom` origin on `sourceId`. */
function crossSetRenameMemberId(
  store: IfcDataStore,
  editor: StoreEditor,
  readExported: ReturnType<typeof createStyleEntityReader>,
  sourceId: number,
  origin: NonNullable<PropertyMutation['renamedFrom']>,
): number | null {
  if (origin.sourceId !== undefined && readExported(origin.sourceId)) return origin.sourceId;
  const view = editor.getMutationView();
  const seen = new Set<number>();
  for (const { expressId: relId } of sourceAssociationCandidates(store, view, sourceId, ['IFCRELDEFINESBYPROPERTIES'])) {
    const attrs = readRelationAttributes(store, view, editor, relId);
    if (!attrs || !refList(attrs[4]).includes(sourceId)) continue;
    for (const setId of propertyDefinitionRefsOfValue(attrs[5], asRef)) {
      if (seen.has(setId)) continue;
      seen.add(setId);
      const setEntity = readExported(setId);
      if (!setEntity || setEntity.type.toUpperCase() !== 'IFCPROPERTYSET') continue;
      if (setEntity.attributes[2] !== origin.psetName) continue;
      for (const propId of refList(setEntity.attributes[4])) {
        if (readExported(propId)?.attributes[0] === origin.property.name) return propId;
      }
    }
  }
  return null;
}

/**
 * Give each newly split room its own `IfcPropertySet` record listing the
 * source's non-area `Pset_SpaceCommon` members before `cloneElementMetadata`
 * runs (#14891). `StepExporter` then reuses every unedited member by `#id`
 * (preserving list, enumerated, bounded, table, reference and complex
 * properties verbatim), while `GrossPlannedArea` and `NetPlannedArea` are
 * authored fresh in the project's area unit with no inherited unit reference.
 */
export function attachSavedSpaceCommon(
  editor: StoreEditor,
  ownerHistoryId: number | null,
  targets: readonly number[],
  savedCommon: readonly SavedSpaceCommonSet[],
  guidRandom?: RandomSource,
): void {
  if (targets.length === 0 || savedCommon.length === 0) return;
  const owner = ownerHistoryId === null ? null : refToken(ownerHistoryId);
  for (const target of targets) {
    for (const { description, memberIds } of savedCommon) {
      const setId = editor.addEntity('IfcPropertySet', [
        generateIfcGuid(guidRandom),
        owner,
        SPACE_COMMON,
        stepText(description),
        memberIds.map(refToken),
      ]).expressId;
      editor.addEntity('IfcRelDefinesByProperties', [
        generateIfcGuid(guidRandom),
        owner,
        null,
        null,
        [refToken(target)],
        refToken(setId),
      ]);
    }
  }
}

/**
 * Carry non-area `Pset_SpaceCommon` properties onto newly split rooms (#14891).
 *
 * - When `attachedSaved` is true, each target owns a fresh `IfcPropertySet`
 *   referencing the source's saved non-area members; replay the source's
 *   non-area session edits onto each target directly.
 * - When `attachedSaved` is false (a room drawn in this session), copy all
 *   non-area single-value properties from the source's overlay `Pset_SpaceCommon`.
 * - When `external` is true (`PredefinedType = .EXTERNAL.`), `IsExternal` is
 *   always kept `true` on the new room (matching `space.ts`).
 */
export function carrySpaceCommonProperties(
  store: IfcDataStore,
  editor: StoreEditor,
  sourceId: number,
  targets: readonly number[],
  external: boolean,
  attachedSaved: boolean,
  guidRandom?: RandomSource,
): void {
  if (targets.length === 0) return;
  const view = editor.getMutationView();
  if (attachedSaved) {
    const readExported = createStyleEntityReader(store, editor, 'exported');
    const ownMemberIds = new Set(savedOwnSpaceCommonSets(store, editor, readExported, sourceId).flatMap(set => set.memberIds));
    const sourceEdits = view.getPropertyMutationsForSet(sourceId, SPACE_COMMON)
      .filter(([name]) => !SPACE_AREA_PROPERTIES.has(name) && !(external && name === 'IsExternal'));
    const collidingStructured = new Map<string, Array<{ memberId: number; oldName: string }>>();
    const units = copiedUnits(store, view, sourceId);
    // Re-home cross-set `renamedFrom` provenance onto the target's attached Pset_SpaceCommon
    // unless that record is already listed in Pset_SpaceCommon (which would hide the original member, #14891).
    const rewrittenEdits: Array<readonly [string, PropertyMutation]> = sourceEdits.map(([name, edit]) => {
      if (edit.operation === 'SET' && edit.renamedFrom && edit.renamedFrom.psetName !== SPACE_COMMON) {
        const origin = edit.renamedFrom;
        const memberId = crossSetRenameMemberId(store, editor, readExported, sourceId, origin);
        if (memberId !== null && !ownMemberIds.has(memberId)) {
          return [name, { ...edit, renamedFrom: { ...origin, psetName: SPACE_COMMON, sourceId: memberId } }];
        }
        const memberType = memberId === null ? undefined : readExported(memberId)?.type.toUpperCase();
        const isStructured = Boolean(origin.property.structure) || (memberType !== undefined && memberType !== 'IFCPROPERTYSINGLEVALUE');
        if (memberId !== null && isStructured) {
          const list = collidingStructured.get(origin.psetName) ?? [];
          list.push({ memberId, oldName: origin.property.name });
          collidingStructured.set(origin.psetName, list);
          return [name, { ...edit, renamedFrom: { ...origin, sourceId: memberId } }];
        }
        const plain: PropertyMutation = { ...edit };
        delete plain.renamedFrom;
        delete plain.renameDestination;
        if (!origin.edited) plain.value = unroundedPropertyValue(store, view, sourceId, origin.psetName, origin.property);
        const unit = units.property(origin.property);
        if (unit !== undefined) plain.unit = unit;
        return [name, plain];
      }
      return [name, { ...edit }];
    });
    const ownerId = asRef(readExported(sourceId)?.attributes[1]);
    const owner = ownerId === null ? null : refToken(ownerId);
    for (const target of targets) {
      attachCollidingStructuredOrigins(store, editor, readExported, owner, target, collidingStructured, guidRandom);
      if (rewrittenEdits.length > 0) {
        const mutation = view.createPropertySet(target, SPACE_COMMON, [], true);
        const after = mutation.setOverlay?.after;
        if (after?.kind !== 'property') throw new Error('Property set creation must journal its set overlay');
        after.created = null;
        after.entries = rewrittenEdits.map(([name, edit]) => [propertyKey(target, SPACE_COMMON, name), { ...edit }]);
        view.restoreSetOverlay(after);
      }
      if (external) view.setProperty(target, SPACE_COMMON, 'IsExternal', true, PropertyValueType.Boolean);
    }
    return;
  }

  const sourceSets = view.getForEntity(sourceId, savedPropertiesReader(store, view, sourceId)).filter(set => set.name === SPACE_COMMON);
  if (sourceSets.length === 0) return;
  const seen = new Set<string>();
  const carried: Property[] = [];
  for (const set of sourceSets) {
    for (const property of set.properties) {
      if (SPACE_AREA_PROPERTIES.has(property.name) || seen.has(property.name)) continue;
      seen.add(property.name);
      carried.push(property);
    }
  }
  const units = copiedUnits(store, view, sourceId);
  for (const target of targets) {
    for (const property of carried) {
      if (property.name === 'IsExternal' && external) continue;
      const value = unroundedPropertyValue(store, view, sourceId, SPACE_COMMON, property);
      view.setProperty(target, SPACE_COMMON, property.name, value, property.type, units.property(property), false, property.dataType);
    }
    if (!seen.has('Reference')) view.deleteProperty(target, SPACE_COMMON, 'Reference');
    if (!seen.has('IsExternal') && !external) view.deleteProperty(target, SPACE_COMMON, 'IsExternal');
  }
}

/**
 * When a structured record is listed in both `Pset_SpaceCommon` and another set
 * (`originPset`) and renamed into `Pset_SpaceCommon`, keep the rename origin on
 * `originPset` so the target's `Pset_SpaceCommon` does not hide its own copy of
 * the record while STEP export still recovers the moved structured record (#14891).
 */
function attachCollidingStructuredOrigins(
  store: IfcDataStore,
  editor: StoreEditor,
  readExported: ReturnType<typeof createStyleEntityReader>,
  owner: string | null,
  target: number,
  colliding: ReadonlyMap<string, ReadonlyArray<{ memberId: number; oldName: string }>>,
  guidRandom?: RandomSource,
): void {
  if (colliding.size === 0) return;
  const view = editor.getMutationView();
  for (const [originPset, items] of colliding) {
    const alreadyAttached = new Set<number>();
    for (const { expressId: relId } of sourceAssociationCandidates(store, view, target, ['IFCRELDEFINESBYPROPERTIES'])) {
      const attrs = readRelationAttributes(store, view, editor, relId);
      if (!attrs || !refList(attrs[4]).includes(target)) continue;
      for (const setId of propertyDefinitionRefsOfValue(attrs[5], asRef)) {
        const setEntity = readExported(setId);
        if (setEntity?.type.toUpperCase() === 'IFCPROPERTYSET' && setEntity.attributes[2] === originPset) {
          for (const id of refList(setEntity.attributes[4])) alreadyAttached.add(id);
        }
      }
    }
    const missingIds = [...new Set(items.map(item => item.memberId).filter(id => !alreadyAttached.has(id)))];
    if (missingIds.length > 0) {
      const setId = editor.addEntity('IfcPropertySet', [
        generateIfcGuid(guidRandom), owner, originPset, null, missingIds.map(refToken),
      ]).expressId;
      editor.addEntity('IfcRelDefinesByProperties', [
        generateIfcGuid(guidRandom), owner, null, null, [refToken(target)], refToken(setId),
      ]);
    }
    const entries = new Map<string, PropertyMutation>(
      view.getPropertyMutationsForSet(target, originPset).map(([name, edit]) => [name, { ...edit }]),
    );
    const hasSurvivingRows = [...entries.values()].some(edit => edit.operation === 'SET');
    for (const { memberId, oldName } of items) {
      const prior = entries.get(oldName);
      if (prior) {
        const ids = [...new Set([...(prior.removedIds ?? (prior.removedId !== undefined ? [prior.removedId] : [])), memberId])];
        entries.set(oldName, {
          ...prior,
          ...(ids.length === 1 ? { removedId: ids[0] } : { removedIds: ids }),
          renameRemoval: prior.renameRemoval ?? 'member',
        });
      } else {
        entries.set(oldName, { operation: 'DELETE', removedId: memberId, renameRemoval: hasSurvivingRows ? 'member' : 'vacated' });
      }
    }
    const mutation = view.createPropertySet(target, originPset, [], true);
    const after = mutation.setOverlay?.after;
    if (after?.kind !== 'property') throw new Error('Property set creation must journal its set overlay');
    after.created = null;
    after.entries = [...entries].map(([name, edit]) => [propertyKey(target, originPset, name), edit]);
    view.restoreSetOverlay(after);
  }
}
