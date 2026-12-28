/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { authoredText } from '@/utils/authoredText';
import { createModelMutationView } from '@/utils/model-mutation-view';
import { validatePropertyDataType } from '@ifc-lite/export';
import { PROPERTY_TYPE_NAMES } from '@ifc-lite/ifcx';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { IfcAttributeValue, Property, PropertyValue } from '@ifc-lite/data';
import { MutablePropertyView, StoreEditor, type Mutation } from '@ifc-lite/mutations';
import { roomSymbolicSource } from './room-symbolic-source';
import { RoomExportQuantities, type RoomQuantityGroup } from './room-export-quantities';
import { propertyValueTypeFor } from './mutation-bridge';
import { conflictingSharedCoOwners, placementIntoSource, turnedAncestorAffectedEntities } from './placement-into-file';
import { referenceList, refusedReferenceListText, roomListSourceMembers } from './attribute-edit-wire';
import { decodeRoomSlotValue } from './entity-reference-wire';
import { attributeNamesForStore, listAttributeSlotsForStore, referenceAttributeSlotsForStore, roomSlotAttributeValue } from './schema-attribute-names';

interface AttributeOmission { id: number; name: string; references: boolean; reason: string }

export interface RoomStepExportSource {
  dataStore: IfcDataStore;
  mutationView?: MutablePropertyView;
  toSourceIds(ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined;
  /** Elements that stand where they were when the model was shared, because their place is not certain. */
  omittedPlacements?: readonly string[];
  /** Unowned relative followers that stayed on a split shared placement (#15403). */
  stayedFollowers?: readonly string[];
  /** Quantities that are not in the file as they are in the room, each with its reason. */
  omittedQuantities: readonly string[];
  quantityGroups?: readonly RoomQuantityGroup[];
  attributeOmissions?: readonly AttributeOmission[];
  attributeWarnings: readonly string[];
  resources?: { modelPath?: string; resources: ReadonlyMap<string, Uint8Array> };
}

function valuesEqual(left: PropertyValue, right: PropertyValue): boolean {
  if (!Array.isArray(left) || !Array.isArray(right)) return left === right;
  return left.length === right.length && left.every((value, index) => valuesEqual(value, right[index]!));
}

function propertyEqual(left: Property, right: Property): boolean {
  if (Array.isArray(right.value) && typeof left.value === 'string') {
    return left.value === JSON.stringify(right.value);
  }
  return valuesEqual(left.value, right.value) && (left.dataType ?? PROPERTY_TYPE_NAMES[left.type])?.toUpperCase() === (right.dataType ?? PROPERTY_TYPE_NAMES[right.type])?.toUpperCase();
}

/** The room and its portable STEP source number the same roots differently.
 * A flat list of references is the only named list the writer accepts. */
function sourceList(value: PropertyValue | undefined, ids: ReadonlyMap<number, number>, sourceMembers?: readonly boolean[]): PropertyValue | undefined;
function sourceList(value: IfcAttributeValue[], ids: ReadonlyMap<number, number>, sourceMembers: readonly boolean[]): IfcAttributeValue[];
function sourceList(value: IfcAttributeValue | undefined, ids: ReadonlyMap<number, number>, sourceMembers?: readonly boolean[]) {
  const refs = typeof value === 'string' ? referenceList(value.trim()) : value;
  if (!Array.isArray(refs)) return value;
  const mapped = refs.map((item, index) => {
    // An unseeded resource (such as a geometric context) has no room path.
    // Its source number may coincide with an unrelated reconstructed root.
    if (sourceMembers?.[index]) return item;
    if (typeof item !== 'string' || !/^#\d+$/.test(item)) return item;
    const id = ids.get(Number(item.slice(1)));
    return id === undefined ? item : `#${id}`;
  });
  return typeof value === 'string' ? `(${mapped.join(',')})` : mapped;
}

function sourceEdit(mutation: Mutation, file: IfcDataStore, ids: ReadonlyMap<number, number>, view?: MutablePropertyView): Mutation {
  const entityId = ids.get(mutation.entityId)!;
  const edit = { ...mutation, entityId };
  if (mutation.type !== 'UPDATE_ATTRIBUTE' && mutation.type !== 'UPDATE_POSITIONAL_ATTRIBUTE') return edit;
  const type = view?.getEntityTypeMutation(mutation.entityId)?.newType ?? file.entities.getTypeName(entityId);
  const name = mutation.attributeName ?? '';
  const index = name.startsWith('@') ? Number(name.slice(1)) : attributeNamesForStore(file, type).indexOf(name);
  if (listAttributeSlotsForStore(file, type)[index] && referenceAttributeSlotsForStore(file, type)[index]) {
    edit.newValue = sourceList(mutation.newValue, ids, roomListSourceMembers(view, mutation));
  }
  return edit;
}

function snapshotView(
  roomStore: IfcDataStore,
  portable: NonNullable<ReturnType<typeof roomSymbolicSource>>,
  modelId: string,
  unplaced: string[],
  localNamedEdits: ReadonlySet<string>,
  stayed: string[],
  sourceIdByRoomId: ReadonlyMap<number, number>,
): { view: MutablePropertyView; quantities: RoomExportQuantities; attributeWarnings: string[]; attributeOmissions: AttributeOmission[] } {
  const attributeOmissions: AttributeOmission[] = [];
  const attributeWarnings: string[] = [];
  const view = createModelMutationView(portable.dataStore, modelId);
  const quantities = new RoomExportQuantities(roomStore, portable.dataStore, view);
  const editor = new StoreEditor(portable.dataStore, view);
  const turnedAncestorAffected = turnedAncestorAffectedEntities(portable, view, editor);
  const sharedCoOwnerConflicts = conflictingSharedCoOwners(portable, view, editor);
  const stayedIds = new Set<number>();
  const omittedIds = new Set<number>();
  const attrs = [
    ['Name', (id: number) => portable.dataStore.entities.getName(id)],
    ['Description', (id: number) => portable.dataStore.entities.getDescription(id)],
    ['ObjectType', (id: number) => portable.dataStore.entities.getObjectType(id)],
    ['Tag', (id: number) => portable.dataStore.entities.getTag?.(id) ?? ''],
  ] as const;
  for (const [sourceId, roomId] of portable.ownerIds) {
    const roomAttributes = portable.structuredAttributes.get(sourceId) ?? {};
    const type = portable.dataStore.entities.getTypeName(sourceId);
    const slotNames = attributeNamesForStore(portable.dataStore, type);
    // A late join has only the current room value. Replay a string as a
    // named edit so a refusal keeps the file's list and reports the loss.
    for (const [key, value] of Object.entries(roomAttributes)) {
      if (!key.startsWith('bsi::ifc::prop::')) continue;
      const name = key.slice('bsi::ifc::prop::'.length), index = slotNames.indexOf(name);
      if (index < 0 || localNamedEdits.has(`${sourceId}:${name}`)) continue;
      if (!listAttributeSlotsForStore(portable.dataStore, type)[index]) continue;
      const named = typeof value === 'string' ? value : refusedReferenceListText(portable.dataStore, type, index, value);
      if (named !== undefined) {
        view.setAttribute(sourceId, name, named);
      } else if (value === null) {
        editor.setPositionalAttribute(sourceId, index, null);
      } else if (Array.isArray(value)) {
        const decoded = decodeRoomSlotValue(roomStore, type, index, value, undefined, portable.dataStore);
        if (!decoded.ok) {
          // Leave the source slot untouched, as room hydration does for invalid data.
          attributeOmissions.push({ id: sourceId, name, references: decoded.expectedReferences === true, reason: decoded.reason });
          attributeWarnings.push(`entity #${sourceId}: attribute ${name} not written - ${decoded.reason}`);
          continue;
        }
        if (Array.isArray(decoded.value)) {
          // Lists such as IfcSite.RefLatitude need no room-to-file ID translation.
          const list = referenceAttributeSlotsForStore(portable.dataStore, type)[index]
            ? sourceList(decoded.value, sourceIdByRoomId, value.map(item => typeof item === 'string'))
            : decoded.value;
          editor.setPositionalAttribute(sourceId, index, list ?? null);
        }
      }
    }
    for (const [name, original] of attrs) {
      // A newer local edit in `roomView` is replayed below; do not shadow it with a snapshot write.
      if (localNamedEdits.has(`${sourceId}:${name}`)) continue;
      const value = roomAttributes[`bsi::ifc::prop::${name}`];
      const originalValue = original(sourceId);
      const index = slotNames.indexOf(name);
      if (value === undefined || value === null) {
        // `null` was cleared in the room. The table does not have every Description and ObjectType of the file.
        if (value === undefined && !originalValue) continue;
        if (index >= 0) editor.setPositionalAttribute(sourceId, index, null);
      } else {
        const text = authoredText(value);
        if (typeof text !== 'string' || text === originalValue) continue;
        // Keep ordinary strings on the named path; use positional only when a typed literal marker is required.
        const slotValue = index >= 0 ? roomSlotAttributeValue(portable.dataStore, type, index, text, true) : text;
        if (index >= 0 && typeof slotValue !== 'string') {
          editor.setPositionalAttribute(sourceId, index, slotValue as Parameters<StoreEditor['setPositionalAttribute']>[2]);
        } else {
          view.setAttribute(sourceId, name, text);
        }
      }
    }

    const originalPsets = portable.dataStore.getProperties(sourceId);
    const originalPsetsByName = new Map(originalPsets.map(pset => [pset.name, pset]));
    const roomPsets = portable.structuredPsets.get(sourceId) ?? {};
    for (const pset of originalPsets) {
      const current = roomPsets[pset.name];
      if (!current) {
        view.deletePropertySet(sourceId, pset.name);
        continue;
      }
      for (const prop of pset.properties) {
        if (!(prop.name in current)) view.deleteProperty(sourceId, pset.name, prop.name);
      }
    }
    for (const [psetName, properties] of Object.entries(roomPsets)) for (const [propName, value] of Object.entries(properties)) {
      const original = originalPsetsByName.get(psetName)?.properties.find(item => item.name === propName);
      const scalar = value.value;
      let declaration: ReturnType<typeof validatePropertyDataType> | undefined;
      if (scalar === null || typeof scalar === 'string' || typeof scalar === 'number' || typeof scalar === 'boolean') {
        try { declaration = validatePropertyDataType(scalar, value.type); }
        catch { console.warn('Rejected room export property with an invalid IFC declaration'); continue; }
      }
      const current: Property = { name: propName, type: declaration?.valueType ?? propertyValueTypeFor(value.type), value: scalar, unit: value.unit, dataType: declaration?.dataType };
      if (original && propertyEqual(current, original)) continue;
      view.setProperty(
        sourceId,
        psetName,
        propName,
        value.value,
        declaration?.valueType ?? original?.type ?? current.type,
        original?.unit ?? value.unit,
        false,
        declaration?.dataType,
      );
    }

    quantities.takeRoom(sourceId, roomId, portable.structuredQuantities.get(sourceId) ?? {}, portable.quantityNotes);

    const placement = portable.placements.get(sourceId);
    if (placement && !placementIntoSource(portable, view, editor, sourceId, placement, portable.baselines.get(sourceId), portable.points?.has(sourceId) === true, turnedAncestorAffected, sharedCoOwnerConflicts, stayedIds)) {
      omittedIds.add(sourceId);
      const name = authoredText(roomAttributes['bsi::ifc::prop::Name']) ?? portable.dataStore.entities.getName(sourceId);
      unplaced.push(typeof name === 'string' && name ? `${name} (#${sourceId})` : `#${sourceId}`);
    }
  }
  for (const id of [...stayedIds].sort((a, b) => a - b)) {
    if (omittedIds.has(id)) continue;
    const roomName = authoredText(portable.structuredAttributes.get(id)?.['bsi::ifc::prop::Name']);
    const name = typeof roomName === 'string' && roomName ? roomName : portable.dataStore.entities.getName(id);
    stayed.push(typeof name === 'string' && name ? `${name} (#${id})` : `#${id}`);
  }
  return { view, quantities, attributeWarnings, attributeOmissions };
}

/** The person's edits, without the ones undone. */
const editsInEffect = (roomView: MutablePropertyView | undefined): Mutation[] => (roomView?.getMutations() ?? []).filter(({ undone }) => !undone);

/**
 * True only while the portable source covers every root in the live room.
 * The strong question; `stepSkipReason` asks only whether a source is
 * registered, and says there why.
 */
export function canExportRoomAsStep(
  roomStore: IfcDataStore,
  roomView?: MutablePropertyView,
): boolean {
  const portable = roomSymbolicSource(roomStore);
  if (!portable) return false;
  if (portable.ownerIds.size !== portable.seededIds.size) return false;
  const portableRoomIds = new Set(portable.ownerIds.values());
  if (portableRoomIds.size !== roomStore.entities.expressId.length) return false;
  if (!roomStore.entities.expressId.every(roomId => portableRoomIds.has(roomId))) return false;
  if (!roomView) return true;
  return editsInEffect(roomView).every(mutation => portableRoomIds.has(mutation.entityId));
}

/**
 * Recover a room slot's complete STEP model for ordinary IFC export. Room
 * mutations address the reconstructed IFCX ids, so replay them under the
 * source ids matched by GlobalId before handing the model to StepExporter.
 */
export function roomStepExportSource(
  roomStore: IfcDataStore,
  roomView: MutablePropertyView | undefined,
  modelId: string,
): RoomStepExportSource | null {
  const known = roomSymbolicSource(roomStore);
  if (!known || !canExportRoomAsStep(roomStore, roomView)) return null;
  const portable = known.current ? known.current() : known;
  if (!portable) return null;

  const sourceIdByRoomId = new Map<number, number>();
  for (const [sourceId, roomId] of portable.ownerIds) sourceIdByRoomId.set(roomId, sourceId);
  const toSourceIds = (ids: ReadonlySet<number> | null | undefined): Set<number> | null | undefined => {
    if (ids === null || ids === undefined) return ids;
    const out = new Set<number>();
    for (const roomId of ids) {
      const sourceId = sourceIdByRoomId.get(roomId);
      if (sourceId === undefined) throw new Error(`Room entity #${roomId} is outside the portable IFC source.`);
      out.add(sourceId);
    }
    return out;
  };
  const omittedPlacements: string[] = [];
  const stayedFollowers: string[] = [];
  const liveEdits = editsInEffect(roomView);
  const localNamedEdits = new Set<string>();
  for (const mutation of liveEdits) {
    if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
      const sourceId = sourceIdByRoomId.get(mutation.entityId);
      if (sourceId !== undefined) localNamedEdits.add(`${sourceId}:${mutation.attributeName}`);
    }
  }
  const { view, quantities, attributeWarnings, attributeOmissions } = snapshotView(roomStore, portable, modelId, omittedPlacements, localNamedEdits, stayedFollowers, sourceIdByRoomId);
  const mutations: Mutation[] = quantities.takeEdits(roomView, liveEdits, sourceIdByRoomId).map(({ setExpressId: _roomRecord, ...mutation }) => ({
    // A detachment also pins the room's own set record. In the source file that
    // id is another record, so the set's GlobalId alone selects it (#14641).
    ...sourceEdit(mutation, portable.dataStore, sourceIdByRoomId, roomView),
    modelId,
  }));
  view.applyMutations(mutations);
  const omittedQuantities = quantities.settle();
  return {
    dataStore: portable.dataStore,
    mutationView: view.hasPendingChanges() ? view : undefined,
    toSourceIds,
    omittedPlacements,
    stayedFollowers,
    quantityGroups: quantities.groups(),
    attributeOmissions,
    omittedQuantities,
    attributeWarnings,
    resources: portable.resources,
  };
}
