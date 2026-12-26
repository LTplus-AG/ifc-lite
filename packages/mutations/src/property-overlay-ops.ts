/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Property-set reads and writes for MutablePropertyView. */
import { attached, isReadOnly, type DetachedSets } from './detached-sets.js';
import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import { appendRestoredSets, projectedMembers, type RestoredSets } from './restored-property-sets.js';
import { editableMember } from './base-property-sets.js';
import { deletedPropertyBefore, propertyHistoryBefore, rowsOfEdit, unitKept, withFileUnit } from './property-history-before.js';
import { overlayRowKey, overlayRowPrefix } from './overlay-row-key.js';
import { computeSetClaims, hiddenIdsForSet, mutatedMembersForInstance } from './same-name-set-claims.js';
import { memberHiddenByRemoval, memberId, preservedRenameRemoval, resolveDeleteMutation, survivingBaseMember, type RenameHiddenIds } from './rename-member-visibility.js';
import { dropReplacedProperties } from './replaced-set-members.js';
import { historyRows, type PropertyRow } from './set-history-rows.js';
import { generateMutationId, type Mutation, type PropertyMutation, type PropertyValue, type SetOverlaySnapshot } from './types.js';

export type OverlayPropertySet = PropertySet & { renamedFrom?: string };

export interface PropertyOverlayContext {
  detachedSets: DetachedSets;
  originalPropertySets(id: number): PropertySet[]; listedInFile(id: number): ReturnType<Parameters<typeof attached>[4]>;
  modelId: string;
  propertyMutations: Map<string, PropertyMutation>;
  propertyTargets: Map<string, readonly [string, string]>;
  propertyKeysByEntity: Map<number, Set<string>>;
  deletedPsets: Set<string>;
  restoredSets?(id: number, base: readonly PropertySet[]): RestoredSets | undefined;
  newPsets: Map<number, Map<string, OverlayPropertySet>>;
  resolveBaseEntityId: (entityId: number) => number;
  getBasePropertiesForEntity: (entityId: number) => PropertySet[];
  hasPropertyBase: () => boolean;
  refuseParameterValues: (entityId: number, name: string, action: string) => void; refusePredefinedSet: (entityId: number, psetName: string, action: string, propName?: string, preferOrdinary?: boolean) => void;
  setPropertyMutation: (entityId: number, key: string, mutation: PropertyMutation, target: readonly [string, string]) => void;
  deletePropertyMutation: (entityId: number, key: string) => void;
  captureSetOverlay: (kind: 'property', entityId: number, setName: string) => SetOverlaySnapshot;
  stampSetOverlay: (mutation: Mutation, before: SetOverlaySnapshot) => void;
  pushHistory: (mutation: Mutation) => void;
}

export function overlayProperty(name: string, mutation: PropertyMutation, base?: Property): Property {
  if (mutation.renamedFrom) return { ...mutation.renamedFrom.property, name };
  const sameUnit = mutation.unit === undefined || mutation.unit === base?.unit;
  return {
    name,
    type: mutation.valueType ?? base?.type ?? PropertyValueType.String,
    value: mutation.value ?? null,
    unit: mutation.unit ?? base?.unit,
    ...(sameUnit && base?.unitSiScale !== undefined ? { unitSiScale: base.unitSiScale } : {}),
    ...(sameUnit && base?.unitSiOffset !== undefined ? { unitSiOffset: base.unitSiOffset } : {}),
    dataType: mutation.dataType ?? base?.dataType,
  };
}

// Whole-set deletion leaves plain tombstones as well as masking its name.
function fromSetDeletion(row: PropertyMutation | undefined): boolean {
  return row?.operation === 'DELETE' && !row.renameRemoval && row.removedId === undefined && !row.removedIds && !row.deleteAll;
}

/** Merge base property sets with overlay mutations and newly created property sets. */
export function readPropertiesForEntity(
  ctx: PropertyOverlayContext,
  entityId: number,
  baseProvider?: (baseId: number) => PropertySet[],
  includeEmpty = false,
): OverlayPropertySet[] {
  const result: OverlayPropertySet[] = [];
  const seenPsets = new Set<string>();
  const basePsets = baseProvider
    ? attached(ctx.detachedSets, entityId, 'property', baseProvider(ctx.resolveBaseEntityId(entityId)), () => ctx.listedInFile(entityId))
    : ctx.getBasePropertiesForEntity(entityId);

  const restored = ctx.restoredSets?.(entityId, basePsets);
  const masked = (set: PropertySet) => ctx.deletedPsets.has(`${entityId}:${set.name}`) && !restored?.has(set);
  const keys = ctx.propertyKeysByEntity.get(entityId);
  const rows = ctx.propertyMutations;
  const hiddenBySet = new Map<string, RenameHiddenIds | undefined>();
  const hiddenForSet = (name: string) => hiddenBySet.has(name) ? hiddenBySet.get(name)
    : hiddenBySet.set(name, setHiddenIds(ctx, entityId, name)).get(name);
  const claims = computeSetClaims(basePsets, pset => pset.properties,
    pset => !pset.predefined && !masked(pset),
    (pset, prop) => memberHiddenByRemoval(readPropertyMutation(rows, entityId, pset.name, prop.name), memberId(prop), pset.name, hiddenForSet(pset.name)));

  for (const pset of basePsets) {
    if (!pset.predefined && restored?.active.has(pset.name)) {
      const projected = projectedMembers(pset, restored);
      if (projected && (includeEmpty || projected.properties.length)) result.push(projected);
      continue;
    }
    const deleted = masked(pset);
    if (deleted && !isReadOnly('property', pset)) continue;
    if (!deleted) seenPsets.add(pset.name);

    const mutatedProperties = mutatedMembersForInstance<PropertySet, Property, PropertyMutation, Property>(
      entityId, pset, pset.properties, claims, rows, keys,
      (prop, mutation) => overlayProperty(prop.name, mutation, prop), prop => prop,
      overlayProperty, hiddenForSet(pset.name),
    );

    if (includeEmpty || mutatedProperties.length > 0) {
      result.push({
        name: pset.name,
        globalId: pset.globalId,
        properties: mutatedProperties,
        ...(pset.predefined ? { predefined: true as const } : {}),
      });
    }
  }

  appendRestoredSets(restored, seenPsets, result);
  const newPsetsForEntity = ctx.newPsets.get(entityId);
  if (newPsetsForEntity) {
    for (const [psetName, pset] of newPsetsForEntity) {
      if (!seenPsets.has(psetName)) result.push(pset);
    }
  }

  return result;
}

function setHiddenIds(ctx: PropertyOverlayContext, entityId: number, setName: string, excludeProp?: string) {
  return hiddenIdsForSet(entityId, setName, ctx.propertyKeysByEntity, ctx.propertyMutations, excludeProp);
}

export function readPropertyMutation(mutations: PropertyOverlayContext['propertyMutations'], entityId: number, psetName: string, propName: string) {
  return mutations.get(overlayRowKey(entityId, psetName, propName));
}

/** Undefined means absent. A present property can have an explicit null value. */
export function readPropertyValue(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  propName: string,
  ignoreClaimProp?: string,
): PropertyValue | undefined {
  if (ctx.deletedPsets.size && ctx.restoredSets?.(entityId, ctx.getBasePropertiesForEntity(entityId))?.active.has(psetName)) {
    return editableMember(readPropertiesForEntity(ctx, entityId).filter(set => set.name === psetName), propName)?.value;
  }
  const mutation = readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName);
  const row = mutation?.operation === 'SET' ? mutation : unwrittenMember(ctx, entityId, psetName, propName, mutation, ignoreClaimProp);
  return row ? (row.value ?? null) : undefined;
}

/** The member that shows without an edit of its own: of a set added in this session, or of the file. */
function unwrittenMember(ctx: PropertyOverlayContext, entityId: number, psetName: string, propName: string, mutation?: PropertyMutation, ignoreClaimProp?: string) {
  const authored = mutation ? undefined : ctx.newPsets.get(entityId)?.get(psetName)?.properties.find(p => p.name === propName);
  if (authored) return { ...authored, authored: true };
  const deleted = ctx.deletedPsets.has(`${entityId}:${psetName}`);
  const base = ctx.getBasePropertiesForEntity(entityId);
  const restored = deleted ? ctx.restoredSets?.(entityId, base) : undefined;
  const baseSets = base.filter(pset => pset.name === psetName && (!deleted || restored?.has(pset) || isReadOnly('property', pset)));
  if (!baseSets.some(pset => pset.properties.some(p => p.name === propName))) return undefined;
  if (deleted && !baseSets.some(set => restored?.has(set))) return editableMember(baseSets, propName);
  const row = deleted && fromSetDeletion(mutation) ? undefined : mutation;
  return survivingBaseMember(baseSets, propName, row, setHiddenIds(ctx, entityId, psetName, ignoreClaimProp));
}

function ensureEntityPsets(ctx: PropertyOverlayContext, entityId: number): Map<string, OverlayPropertySet> {
  let entityPsets = ctx.newPsets.get(entityId);
  if (!entityPsets) ctx.newPsets.set(entityId, entityPsets = new Map());
  return entityPsets;
}

/** Set or create a single property value. A `null` unit drops one set in this session, so that the file's own shows again. */
export function writePropertyOverlay(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  propName: string,
  value: PropertyValue,
  valueType: PropertyValueType,
  givenUnit: string | null | undefined,
  skipHistory: boolean,
  dataType: string | undefined,
  renamedFrom?: PropertyMutation['renamedFrom'], renameDestination = false,
): Mutation {
  ctx.refusePredefinedSet(entityId, psetName, 'edit', propName, skipHistory);
  const key = overlayRowKey(entityId, psetName, propName);
  const prior = readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName);
  const old = prior?.operation === 'SET' ? prior : unwrittenMember(ctx, entityId, psetName, propName, prior), unit = givenUnit === undefined && !renamedFrom ? unitKept(prior) : givenUnit ?? undefined;

  const basePsets = ctx.getBasePropertiesForEntity(entityId);
  const deleted = ctx.deletedPsets.has(`${entityId}:${psetName}`);
  const restored = deleted ? ctx.restoredSets?.(entityId, basePsets) : undefined;
  const setMasked = deleted && !basePsets.some(set => set.name === psetName && restored?.has(set));
  const psetExistsInBase = !setMasked && basePsets.some(p => p.name === psetName);
  const psetExistsInNew = ctx.newPsets.get(entityId)?.has(psetName);

  // A subsequent value edit still needs the original member's Unit and enumeration.
  if (!renamedFrom && prior?.renamedFrom) {
    dataType ??= prior.dataType; // kept and named like the unit
    const original = givenUnit === null ? withFileUnit(prior.renamedFrom, [...basePsets, ...ctx.originalPropertySets(entityId)]) : prior.renamedFrom;
    const property = overlayProperty(original.property.name, { operation: 'SET', value, valueType, unit, dataType }, original.property);
    renamedFrom = { ...original, property, edited: true, unitChanged: original.unitChanged || unit !== undefined };
  }
  const newProp = renamedFrom ? { ...renamedFrom.property, name: propName }
    : { name: propName, type: valueType, value, unit, dataType };
  const preserved = preservedRenameRemoval(prior, renamedFrom, { psetName, propName, renameDestination: renameDestination && !setMasked });
  if (!psetExistsInBase && !psetExistsInNew) {
    ensureEntityPsets(ctx, entityId).set(psetName, { name: psetName, globalId: `new_${generateMutationId()}`, properties: [newProp] });
  } else if (psetExistsInNew) {
    const pset = ctx.newPsets.get(entityId)!.get(psetName)!;
    const existingPropIndex = pset.properties.findIndex(p => p.name === propName);
    if (existingPropIndex >= 0) pset.properties[existingPropIndex] = newProp;
    else pset.properties.push(newProp);
  }

  ctx.setPropertyMutation(entityId, key, {
    operation: 'SET',
    ...preserved,
    ...(renamedFrom && { renamedFrom }), ...((renameDestination || prior?.renameDestination) && { renameDestination: true as const }),
    value,
    valueType,
    unit,
    dataType,
  }, [psetName, propName]);

  // A renamed property edit without a named unit inherits the file's unit (or its absence, e.g. project unit)
  // from `renamedFrom`; a named-unit edit records its kept SI scale/offset or `unitUnscaled` so replay never guesses (#14989).
  const inheritedFileUnit = unit === undefined && renamedFrom !== undefined && !renamedFrom.unitChanged;
  const fileUnit = inheritedFileUnit ? renamedFrom?.property.unit : undefined;
  const namedScale = unit !== undefined && !renameDestination && renamedFrom !== undefined
    ? (renamedFrom.property.unitSiScale !== undefined
      ? { unitSiScale: renamedFrom.property.unitSiScale, ...(renamedFrom.property.unitSiOffset !== undefined && { unitSiOffset: renamedFrom.property.unitSiOffset }) }
      : { unitUnscaled: true as const })
    : {};

  const mutation: Mutation = {
    id: generateMutationId(),
    type: old ? 'UPDATE_PROPERTY' : 'CREATE_PROPERTY',
    ...((renamedFrom || renameDestination || prior?.renameDestination) && { propertyRename: true }),
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
    propName,
    oldValue: old?.value ?? null,
    newValue: value,
    valueType,
    ...(unit !== undefined ? { unit, ...namedScale } : inheritedFileUnit ? { ...(fileUnit !== undefined && { unit: fileUnit }), unitFromFile: true as const } : {}), ...(givenUnit === null && { unitRemoved: true }), ...(!skipHistory && rowsOfEdit(prior, ctx.propertyMutations.get(key))),
    ...(dataType !== undefined ? { dataType } : {}),
    ...(old && propertyHistoryBefore(old, !prior && !psetExistsInNew)),
  };

  if (!skipHistory) ctx.pushHistory(mutation);
  return mutation;
}

/** Delete a single property from base (via DELETE marker) or in-session newPsets. */
export function removePropertyOverlay(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  propName: string,
  skipHistory: boolean,
  renameRemoval?: PropertyMutation['renameRemoval'],
  ignoreClaimProp?: string,
): Mutation | null {
  ctx.refusePredefinedSet(entityId, psetName, 'delete from', propName);
  const oldValue = readPropertyValue(ctx, entityId, psetName, propName, ignoreClaimProp);
  if (oldValue === undefined) return null;
  const key = overlayRowKey(entityId, psetName, propName);
  const recorded = readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName);
  const deleted = ctx.deletedPsets.has(`${entityId}:${psetName}`);
  const base = ctx.getBasePropertiesForEntity(entityId);
  const restored = deleted ? ctx.restoredSets?.(entityId, base) : undefined;
  const baseSets = base.filter(set => set.name === psetName && !set.predefined && (!deleted || restored?.has(set)));
  const prior = deleted && baseSets.length && fromSetDeletion(recorded) ? undefined : recorded;
  const hidden = setHiddenIds(ctx, entityId, psetName, ignoreClaimProp);
  const claimedElsewhere = setHiddenIds(ctx, entityId, psetName, propName)?.claimed;
  const baseMember = survivingBaseMember(baseSets, propName, prior, hidden);
  const row = skipHistory ? undefined
    : (prior?.operation === 'SET' ? undefined : baseMember)
      ?? editableMember(readPropertiesForEntity(ctx, entityId).filter(set => set.name === psetName), propName);
  const removal = renameRemoval && { renameRemoval };
  const next = resolveDeleteMutation(baseSets, psetName, propName, prior, hidden, claimedElsewhere, renameRemoval);
  // A member explicitly removed from a restored set must keep its own tombstone.
  const restoredMemberId = deleted && baseMember && !renameRemoval ? memberId(baseMember) : undefined;
  if (next && restoredMemberId !== undefined && !next.deleteAll) next.removedId = restoredMemberId;
  if (next) ctx.setPropertyMutation(entityId, key, next, [psetName, propName]);
  else ctx.deletePropertyMutation(entityId, key);

  const entityPsets = ctx.newPsets.get(entityId), newPset = entityPsets?.get(psetName);
  if (entityPsets && newPset) {
    newPset.properties = newPset.properties.filter(p => p.name !== propName);
    if (newPset.properties.length === 0) {
      entityPsets.delete(psetName);
      if (entityPsets.size === 0) ctx.newPsets.delete(entityId);
    }
  }

  const mutation: Mutation = {
    id: generateMutationId(), type: 'DELETE_PROPERTY', ...removal, timestamp: Date.now(), modelId: ctx.modelId, entityId, psetName, propName,
    oldValue, newValue: null, valueType: row?.type, dataType: row?.dataType, unit: row?.unit,
    ...deletedPropertyBefore(prior, newPset !== undefined), ...(!skipHistory && rowsOfEdit(recorded, next)),
  };

  if (!skipHistory) ctx.pushHistory(mutation);
  return mutation;
}

/** Create a new property set in the overlay and stamp before/after snapshots for undo. `besidePredefined` lets
 * a name pass that a predefined set also has: only for a copy, which puts the set's own rows back right after. */
export function createPropertySetOverlay(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  properties: PropertyRow[],
  rename?: { name?: string; maskBase?: boolean; origins: Map<string, PropertyMutation['renamedFrom']> }, besidePredefined = false,
): Mutation {
  if (besidePredefined) ctx.refuseParameterValues(entityId, psetName, 'replace'); else ctx.refusePredefinedSet(entityId, psetName, 'replace');
  const preserved = properties.map(prop => {
    const prior = rename?.maskBase ? undefined : readPropertyMutation(ctx.propertyMutations, entityId, psetName, prop.name);
    return preservedRenameRemoval(prior, rename?.origins.get(prop.name), { psetName, propName: prop.name });
  });
  const before = ctx.captureSetOverlay('property', entityId, psetName);
  if (!rename) dropReplacedProperties(ctx, entityId, psetName);
  // Mask a vacated base row only after capturing the original destination.
  if (rename?.maskBase) ctx.deletedPsets.add(`${entityId}:${psetName}`);

  const pset: OverlayPropertySet = {
    ...(rename?.name && { renamedFrom: rename.name }),
    name: psetName,
    globalId: `new_${generateMutationId()}`,
    properties: properties.map(p => ({
      ...rename?.origins.get(p.name)?.property,
      name: p.name,
      type: p.type ?? PropertyValueType.String,
      value: p.value,
      unit: p.unit,
      ...(p.dataType !== undefined ? { dataType: p.dataType } : {}),
    })),
  };
  ensureEntityPsets(ctx, entityId).set(psetName, pset);

  for (const [i, prop] of properties.entries()) {
    const key = overlayRowKey(entityId, psetName, prop.name);
    const renamedFrom = rename?.origins.get(prop.name);
    ctx.setPropertyMutation(entityId, key, {
      operation: 'SET',
      ...preserved[i],
      ...(renamedFrom && { renamedFrom }), ...(rename && { renameDestination: true as const }),
      value: prop.value,
      valueType: prop.type ?? PropertyValueType.String,
      unit: prop.unit,
      ...(prop.dataType !== undefined ? { dataType: prop.dataType } : {}),
    }, [psetName, prop.name]);
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'CREATE_PROPERTY_SET',
    ...(rename && { propertyRename: true }),
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
    newValue: historyRows(properties),
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}

/** Delete an entire property set from in-session newPsets and mask any base occurrences.
 * `besidePredefined` accepts a name that a predefined set also has, which then stays. */
export function deletePropertySetOverlay(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, besidePredefined?: true,
): Mutation {
  if (besidePredefined) ctx.refuseParameterValues(entityId, psetName, 'delete'); else ctx.refusePredefinedSet(entityId, psetName, 'delete');
  const baseSets = ctx.getBasePropertiesForEntity(entityId).filter(set => set.name === psetName && !set.predefined);
  const before = ctx.captureSetOverlay('property', entityId, psetName);

  const entityPsets = ctx.newPsets.get(entityId);
  if (entityPsets?.delete(psetName) && entityPsets.size === 0) ctx.newPsets.delete(entityId);

  // Clear both base overrides and members created in this session.
  const prefix = overlayRowPrefix(entityId, psetName);
  for (const key of ctx.propertyKeysByEntity.get(entityId) ?? []) if (key.startsWith(prefix)) ctx.deletePropertyMutation(entityId, key);
  if (baseSets.length) ctx.deletedPsets.add(`${entityId}:${psetName}`);
  for (const pset of baseSets) {
    for (const prop of pset.properties) ctx.setPropertyMutation(entityId, prefix + prop.name, { operation: 'DELETE' }, [psetName, prop.name]);
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'DELETE_PROPERTY_SET',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName, ...(besidePredefined && { besidePredefined }),
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}
