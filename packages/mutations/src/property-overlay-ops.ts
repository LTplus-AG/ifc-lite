/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Property-set reads and writes for MutablePropertyView. */
import { attached, isReadOnly, withSetRecordId, type DetachedSets } from './detached-sets.js';
import { isBaseSetMasked, recordDeletedSetIds, type DeletedSetRecords } from './deleted-set-records.js';
import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import { editableMember } from './base-property-sets.js';
import { deletedPropertyBefore, propertyHistoryBefore, rowsOfEdit, unitKept, withFileUnit } from './property-history-before.js';
import { collapseDuplicateMember, emptiedBlind, removeCreatedProperty } from './created-set-members.js';
import { findNamedMember, upsertNamedMember } from './overlay-member-index.js';
import { overlayRowKey, overlayRowPrefix } from './overlay-row-key.js';
import { hasLaterAttachment, shownSets, withLaterSets, type LaterSetState } from './later-sets.js';
import { computeSetClaims, hiddenIdsForSet, mutatedMembersForInstance } from './same-name-set-claims.js';
import { memberHiddenByRemoval, memberId, preservedRenameRemoval, resolveDeleteMutation, survivingBaseMember, type RenameHiddenIds } from './rename-member-visibility.js';
import { dropReplacedProperties } from './replaced-set-members.js';
import { editedRenamedProperty, overlayPropertyReader } from './overlay-property.js';
import { historyRows, type PropertyRow } from './set-history-rows.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import { generateMutationId, type Mutation, type PropertyMutation, type PropertyValue, type SetOverlaySnapshot } from './types.js';

export type OverlayPropertySet = PropertySet & { renamedFrom?: string; blindRename?: true; blindCreated?: true; blindDetached?: readonly string[] };

export interface PropertyOverlayContext extends Partial<LaterSetState> {
  detachedSets: DetachedSets;
  originalPropertySets(id: number): PropertySet[]; listedInFile(id: number): ReturnType<Parameters<typeof attached>[4]>;
  modelId: string;
  mutationHistory: Mutation[];
  propertyMutations: Map<string, PropertyMutation>;
  propertyTargets: Map<string, readonly [string, string]>;
  propertyKeysByEntity: Map<number, Set<string>>;
  deletedPsets: Set<string>;
  deletedPsetRecords?: DeletedSetRecords;
  newPsets: Map<number, Map<string, OverlayPropertySet>>;
  resolveBaseEntityId: (entityId: number) => number;
  getBasePropertiesForEntity: (entityId: number, asked?: (setName: string) => boolean) => PropertySet[];
  hasPropertyBase: () => boolean;
  markBlindEntity?: (entityId: number) => void;
  refuseParameterValues: (entityId: number, name: string, action: string) => void; refusePredefinedSet: (entityId: number, psetName: string, action: string, propName?: string, preferOrdinary?: boolean, preloadedBaseSets?: PropertySet[]) => void;
  setPropertyMutation: (entityId: number, key: string, mutation: PropertyMutation, target: readonly [string, string]) => void;
  deletePropertyMutation: (entityId: number, key: string) => void;
  captureSetOverlay: (kind: 'property', entityId: number, setName: string) => SetOverlaySnapshot;
  stampSetOverlay: (mutation: Mutation, before: SetOverlaySnapshot) => void;
  pushHistory: (mutation: Mutation) => void;
}

/** Merge base property sets with overlay mutations and newly created property sets. */
export function readPropertiesForEntity(
  given: PropertyOverlayContext,
  entityId: number,
  baseProvider?: (baseId: number) => PropertySet[],
  includeEmpty = false, asked?: (setName: string) => boolean,
): OverlayPropertySet[] {
  const result: OverlayPropertySet[] = [];
  const seenPsets = new Set<string>();
  const read = baseProvider
    ? attached(given.detachedSets, entityId, 'property', baseProvider(given.resolveBaseEntityId(entityId)), () => given.listedInFile(entityId))
    : given.getBasePropertiesForEntity(entityId, asked);
  const ctx = withLaterSets(given, entityId, undefined, read), basePsets = shownSets(ctx, read);

  const hiddenBySet = new Map<string, RenameHiddenIds | undefined>();
  const hiddenForSet = (name: string) => hiddenBySet.has(name) ? hiddenBySet.get(name)
    : hiddenBySet.set(name, setHiddenIds(ctx, entityId, name)).get(name);
  const claims = computeSetClaims(basePsets, pset => pset.properties,
    pset => !pset.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, pset),
    (pset, prop) => memberHiddenByRemoval(readPropertyMutation(ctx.propertyMutations, entityId, pset.name, prop.name), memberId(prop), pset.name, hiddenForSet(pset.name)));

  const reader = overlayPropertyReader(ctx, entityId);
  for (const pset of basePsets) {
    // A deletion by name is one of the ordinary sets: a read-only one stays (#14924, #14963).
    const deleted = isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, pset);
    if (deleted && !isReadOnly('property', pset)) continue;
    // Only an ordinary set can take the overlay rows of a namesake (#14977).
    if (!deleted && !pset.predefined) seenPsets.add(pset.name);

    const read = reader(pset.name);
    const mutatedProperties = mutatedMembersForInstance<PropertySet, Property, PropertyMutation, Property>(
      entityId, pset, pset.properties, claims, ctx.propertyMutations, ctx.propertyKeysByEntity.get(entityId),
      (prop, mutation) => read(prop.name, mutation, prop), prop => prop,
      read, hiddenForSet(pset.name),
    );

    if (includeEmpty || mutatedProperties.length > 0) {
      result.push(withSetRecordId(pset, {
        name: pset.name,
        globalId: pset.globalId,
        properties: mutatedProperties,
        ...(pset.predefined ? { predefined: true as const } : {}),
      }));
    }
  }

  const newPsetsForEntity = ctx.newPsets.get(entityId);
  if (newPsetsForEntity) {
    for (const [psetName, pset] of newPsetsForEntity) {
      if (!seenPsets.has(psetName) && !emptiedBlind(ctx, pset) && (!asked || asked(psetName))) {
        result.push({ ...pset, properties: pset.properties.map(p => ({ ...p, ...(p.values ? { values: [...p.values] } : {}) })) });
      }
    }
  }

  return asked ? result.filter(set => asked(set.name)) : result;
}

function setHiddenIds(ctx: PropertyOverlayContext, entityId: number, setName: string, excludeProp?: string) {
  return hiddenIdsForSet(entityId, setName, ctx.propertyKeysByEntity, ctx.propertyMutations, excludeProp);
}

export function readPropertyMutation(mutations: PropertyOverlayContext['propertyMutations'], entityId: number, psetName: string, propName: string) {
  return mutations.get(overlayRowKey(entityId, psetName, propName));
}

/** Undefined means absent. A present property can have an explicit null value. */
export function readPropertyValue(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, propName: string,
  ignoreClaimProp?: string, preloadedBaseSets?: PropertySet[],
): PropertyValue | undefined {
  ctx = withLaterSets(ctx, entityId, psetName);
  preloadedBaseSets &&= shownSets(ctx, preloadedBaseSets);
  const mutation = readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName);
  const row = mutation?.operation === 'SET' ? mutation : unwrittenMember(ctx, entityId, psetName, propName, mutation, ignoreClaimProp, preloadedBaseSets);
  return row ? (row.value ?? null) : undefined;
}

/** The member that shows without an edit of its own: of a set added in this session, or of the file. */
function unwrittenMember(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, propName: string,
  mutation?: PropertyMutation, ignoreClaimProp?: string, preloadedBaseSets?: PropertySet[],
) {
  const authored = mutation ? undefined : findNamedMember(ctx.newPsets.get(entityId)?.get(psetName)?.properties, propName);
  if (authored) return { ...authored, authored: true };
  const allBase = preloadedBaseSets ?? ctx.getBasePropertiesForEntity(entityId, name => name === psetName);
  const baseSets = allBase.filter(pset => pset.name === psetName && (!isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, pset) || isReadOnly('property', pset)));
  if (!baseSets.some(pset => pset.properties.some(p => p.name === propName))) return undefined;
  const anyUnmasked = baseSets.some(pset => !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, pset));
  return !anyUnmasked ? editableMember(baseSets, propName) : survivingBaseMember(baseSets, propName, mutation, setHiddenIds(ctx, entityId, psetName, ignoreClaimProp));
}

function ensureEntityPsets(ctx: PropertyOverlayContext, entityId: number): Map<string, OverlayPropertySet> {
  let entityPsets = ctx.newPsets.get(entityId);
  if (!entityPsets) ctx.newPsets.set(entityId, entityPsets = new Map());
  return entityPsets;
}

/** Set or create a single property value. A `null` unit drops one set in this session, so that the file's own shows again. */
export function writePropertyOverlay(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, propName: string,
  value: PropertyValue,
  valueType: PropertyValueType,
  givenUnit: string | null | undefined,
  skipHistory: boolean,
  dataType: string | undefined,
  renamedFrom?: PropertyMutation['renamedFrom'], renameDestination = false, blindRename = false, blindFrom?: readonly [string, string], blindDetached?: readonly string[],
): Mutation {
  ctx = withLaterSets(ctx, entityId, psetName);
  const basePsets = ctx.getBasePropertiesForEntity(entityId, name => name === psetName);
  ctx.refusePredefinedSet(entityId, psetName, 'edit', propName, skipHistory, basePsets);
  if (!ctx.hasPropertyBase()) ctx.markBlindEntity?.(entityId);
  const key = overlayRowKey(entityId, psetName, propName);
  const prior = readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName);
  const old = prior?.operation === 'SET' ? prior : unwrittenMember(ctx, entityId, psetName, propName, prior, undefined, basePsets);
  let unit = givenUnit === undefined && !renamedFrom ? unitKept(prior) : givenUnit ?? undefined;

  const psetExistsInBase = basePsets.some(p => p.name === psetName && !p.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, p));
  const setMasked = !psetExistsInBase && ctx.deletedPsets.has(`${entityId}:${psetName}`);
  const existingNewPset = ctx.newPsets.get(entityId)?.get(psetName);

  // A subsequent value edit still needs the original member's Unit and enumeration.
  if (!renamedFrom && prior?.renamedFrom) {
    ({ renamedFrom, unit, dataType } = editedRenamedProperty(ctx, entityId, psetName, prior, prior.renamedFrom,
      { value, valueType, givenUnit, unit, dataType }, basePsets,
      givenUnit === null ? withFileUnit(prior.renamedFrom, []).property : prior.renamedFrom.property));
  }
  const newProp = renamedFrom ? { ...renamedFrom.property, name: propName }
    : { name: propName, type: valueType, value, unit, dataType };
  const preserved = preservedRenameRemoval(prior, renamedFrom, { psetName, propName, renameDestination: renameDestination && !setMasked });
  if (!psetExistsInBase && !existingNewPset) {
    const blindDetached = !ctx.hasPropertyBase() && !setMasked
      ? [...ctx.detachedSets.get(entityId)?.values() ?? []].filter(d => d.kind === 'property' && d.name === psetName).map(d => d.globalId) : undefined;
    ensureEntityPsets(ctx, entityId).set(psetName, {
      name: psetName, globalId: `new_${generateMutationId()}`, properties: [newProp],
      ...(!ctx.hasPropertyBase() && !setMasked && { blindCreated: true as const }),
      ...(blindDetached?.length && { blindDetached }),
    });
  } else if (existingNewPset) {
    collapseDuplicateMember(existingNewPset, propName);
    upsertNamedMember(existingNewPset.properties, newProp);
  }

  const carriedBlindFrom = blindFrom ?? prior?.blindFrom;
  const carriedBlindDetached = blindDetached ?? prior?.blindDetached;
  ctx.setPropertyMutation(entityId, key, {
    operation: 'SET',
    ...preserved,
    ...(renamedFrom && { renamedFrom }), ...((renameDestination || prior?.renameDestination) && { renameDestination: true as const }),
    ...((blindRename || carriedBlindFrom || (renameDestination && !ctx.hasPropertyBase()) || prior?.blindRename) && { blindRename: true as const }),
    ...(carriedBlindFrom && { blindFrom: carriedBlindFrom }), ...(carriedBlindDetached?.length && { blindDetached: carriedBlindDetached }),
    value,
    valueType,
    unit,
    dataType,
  }, [psetName, propName]);

  // A renamed property edit without a named unit inherits the file's unit (or its absence, e.g. project unit)
  // from `renamedFrom`, or records `unitDropped` when a change of kind left it without one; a named-unit edit
  // records its kept SI scale/offset or `unitUnscaled` so replay never guesses (#14989, #14996).
  const inheritedFileUnit = unit === undefined && renamedFrom !== undefined && !renamedFrom.unitChanged;
  const droppedFileUnit = unit === undefined && renamedFrom?.unitChanged === true && renamedFrom.property.unit === undefined;
  const fileUnit = inheritedFileUnit ? renamedFrom?.property.unit : undefined;
  const namedScale = unit !== undefined && !renameDestination && renamedFrom !== undefined
    ? (renamedFrom.property.unitSiScale !== undefined
      ? { unitSiScale: renamedFrom.property.unitSiScale, ...(renamedFrom.property.unitSiOffset !== undefined && { unitSiOffset: renamedFrom.property.unitSiOffset }) }
      : { unitUnscaled: true as const })
    : {};

  const mutation: Mutation = {
    id: generateMutationId(),
    type: old ? 'UPDATE_PROPERTY' : 'CREATE_PROPERTY',
    ...((renamedFrom || renameDestination || prior?.renameDestination) && { propertyRename: true }), ...(!ctx.hasPropertyBase() && { blind: true as const }),
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
    propName,
    oldValue: snapshotAttributeValue(old?.value ?? null),
    newValue: snapshotAttributeValue(value), // An unrecorded edit returns this row unfrozen (#15628).
    valueType,
    ...(unit !== undefined ? { unit, ...namedScale } : inheritedFileUnit ? { ...(fileUnit !== undefined && { unit: fileUnit }), unitFromFile: true as const } : droppedFileUnit ? { unitDropped: true as const } : {}), ...(givenUnit === null && { unitRemoved: true }), ...(!skipHistory && rowsOfEdit(prior, ctx.propertyMutations.get(key))),
    ...(dataType !== undefined ? { dataType } : {}),
    ...(old && propertyHistoryBefore(old, !prior && !existingNewPset)),
  };

  if (!skipHistory) ctx.pushHistory(mutation);
  return mutation;
}

/** Delete a single property from base (via DELETE marker) or in-session newPsets. */
export function removePropertyOverlay(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, propName: string,
  skipHistory: boolean,
  renameRemoval?: PropertyMutation['renameRemoval'],
  ignoreClaimProp?: string,
): Mutation | null {
  ctx = withLaterSets(ctx, entityId, psetName);
  const basePsets = ctx.getBasePropertiesForEntity(entityId, name => name === psetName);
  ctx.refusePredefinedSet(entityId, psetName, 'delete from', propName, false, basePsets);
  const oldValue = readPropertyValue(ctx, entityId, psetName, propName, ignoreClaimProp, basePsets);
  if (oldValue === undefined) return null;
  if (!ctx.hasPropertyBase()) ctx.markBlindEntity?.(entityId);
  const key = overlayRowKey(entityId, psetName, propName);
  const prior = readPropertyMutation(ctx.propertyMutations, entityId, psetName, propName);
  const baseSets = basePsets.filter(set => set.name === psetName && !set.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, set));
  const masked = !baseSets.length && ctx.deletedPsets.has(`${entityId}:${psetName}`);
  const hidden = setHiddenIds(ctx, entityId, psetName, ignoreClaimProp);
  const claimedElsewhere = setHiddenIds(ctx, entityId, psetName, propName)?.claimed;
  const row = skipHistory ? undefined
    : (prior?.operation === 'SET' ? undefined : survivingBaseMember(baseSets, propName, prior, hidden))
      ?? editableMember(readPropertiesForEntity({ ...ctx, getBasePropertiesForEntity: () => basePsets }, entityId, undefined, false, name => name === psetName).filter(set => set.name === psetName), propName);
  const removal = renameRemoval && { renameRemoval, ...(!ctx.hasPropertyBase() && { blindRename: true as const }) };
  const next = resolveDeleteMutation(baseSets, psetName, propName, prior, hidden, claimedElsewhere, renameRemoval) // Without a reader the file may hold it too; a masked name only needs a mark when a later write may have attached a set (#15377). An undo leaves no mark.
    ?? (skipHistory || ctx.hasPropertyBase() || (masked && !hasLaterAttachment(ctx, entityId, psetName))
      ? undefined : { operation: 'DELETE' as const, ...removal, ...(masked && { laterSet: true as const }) });
  if (next) ctx.setPropertyMutation(entityId, key, next, [psetName, propName]);
  else ctx.deletePropertyMutation(entityId, key);

  const hadCreatedSet = removeCreatedProperty(ctx.newPsets, entityId, psetName, propName, () => ctx.hasPropertyBase());

  const mutation: Mutation = {
    id: generateMutationId(), type: 'DELETE_PROPERTY', ...removal, ...(!ctx.hasPropertyBase() && { blind: true as const }), timestamp: Date.now(), modelId: ctx.modelId, entityId, psetName, propName,
    oldValue, newValue: null, valueType: row?.type, dataType: row?.dataType, unit: row?.unit,
    ...deletedPropertyBefore(prior, hadCreatedSet), ...(!skipHistory && rowsOfEdit(prior, next)),
  };

  if (!skipHistory) ctx.pushHistory(mutation);
  return mutation;
}

/** Create a new property set in the overlay and stamp before/after snapshots for undo. `besidePredefined` lets
 * a name pass that a predefined set also has: only for a copy, which puts the set's own rows back right after. */
export function createPropertySetOverlay(
  ctx: PropertyOverlayContext, entityId: number, psetName: string, properties: PropertyRow[],
  rename?: { name?: string; maskBase?: boolean; origins: Map<string, PropertyMutation['renamedFrom']>; blind?: boolean; blindOrigins?: ReadonlyMap<string, { from: readonly [string, string]; detached?: readonly string[] }>; detachedAtRename?: readonly string[] }, besidePredefined = false,
): Mutation {
  if (!rename) ctx = withLaterSets(ctx, entityId, psetName);
  let basePsets: PropertySet[] | undefined;
  if (besidePredefined) ctx.refuseParameterValues(entityId, psetName, 'replace');
  else { basePsets = ctx.getBasePropertiesForEntity(entityId, name => name === psetName); ctx.refusePredefinedSet(entityId, psetName, 'replace', undefined, false, basePsets); }
  const seenNames = new Set<string>();
  for (const prop of properties) {
    if (seenNames.has(prop.name)) throw new Error(`Duplicate property names in "${psetName}" on #${entityId}`);
    seenNames.add(prop.name);
  }
  if (!ctx.hasPropertyBase() && !besidePredefined) ctx.markBlindEntity?.(entityId);
  const preserved = properties.map(prop => {
    const prior = rename?.maskBase ? undefined : readPropertyMutation(ctx.propertyMutations, entityId, psetName, prop.name);
    return preservedRenameRemoval(prior, rename?.origins.get(prop.name), { psetName, propName: prop.name });
  });
  const before = ctx.captureSetOverlay('property', entityId, psetName);
  if (!rename) dropReplacedProperties(ctx, entityId, psetName, basePsets);
  // Mask a vacated base row only after capturing the original destination.
  if (rename?.maskBase) ctx.deletedPsets.add(`${entityId}:${psetName}`);

  const pset: OverlayPropertySet = {
    ...(rename?.name && { renamedFrom: rename.name }), ...(rename?.blind && { blindRename: true as const }),
    ...(rename?.blind && rename.detachedAtRename?.length && { blindDetached: [...rename.detachedAtRename] }),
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
    const carried = rename?.blindOrigins?.get(prop.name);
    const blindFrom = carried?.from ?? (rename?.blind && !renamedFrom && rename.name ? [rename.name, prop.name] as const : undefined);
    const blindDetached = carried ? carried.detached : (blindFrom && rename?.detachedAtRename?.length ? rename.detachedAtRename : undefined);
    ctx.setPropertyMutation(entityId, key, {
      operation: 'SET',
      ...preserved[i],
      ...(renamedFrom && { renamedFrom }), ...(rename && { renameDestination: true as const }),
      ...((blindFrom || (rename?.blind && !renamedFrom)) && { blindRename: true as const }),
      ...(blindFrom && { blindFrom }), ...(blindDetached?.length && { blindDetached }),
      value: prop.value,
      valueType: prop.type ?? PropertyValueType.String,
      unit: prop.unit,
      ...(prop.dataType !== undefined ? { dataType: prop.dataType } : {}),
    }, [psetName, prop.name]);
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'CREATE_PROPERTY_SET', ...(besidePredefined && { besidePredefined: true as const }),
    ...(rename && { propertyRename: true }), ...(!ctx.hasPropertyBase() && !besidePredefined && { blind: true as const }),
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
  let allBaseSets: PropertySet[];
  if (besidePredefined) { ctx.refuseParameterValues(entityId, psetName, 'delete'); allBaseSets = ctx.getBasePropertiesForEntity(entityId, name => name === psetName); }
  else { allBaseSets = ctx.getBasePropertiesForEntity(entityId, name => name === psetName); ctx.refusePredefinedSet(entityId, psetName, 'delete', undefined, false, allBaseSets); }
  if (!ctx.hasPropertyBase() && !besidePredefined) ctx.markBlindEntity?.(entityId);
  const baseSets = allBaseSets.filter(set => set.name === psetName && !set.predefined && !isBaseSetMasked(ctx.deletedPsets, ctx.deletedPsetRecords, entityId, set));
  const before = ctx.captureSetOverlay('property', entityId, psetName);

  const entityPsets = ctx.newPsets.get(entityId);
  if (entityPsets?.delete(psetName) && entityPsets.size === 0) ctx.newPsets.delete(entityId);

  // Clear both base overrides and members created in this session.
  const prefix = overlayRowPrefix(entityId, psetName);
  for (const key of ctx.propertyKeysByEntity.get(entityId) ?? []) if (key.startsWith(prefix)) ctx.deletePropertyMutation(entityId, key);
  if (baseSets.length || !ctx.hasPropertyBase()) {
    ctx.deletedPsets.add(`${entityId}:${psetName}`);
    if (!recordDeletedSetIds(ctx.deletedPsetRecords, entityId, psetName, baseSets)) {
      for (const pset of baseSets) {
        for (const prop of pset.properties) ctx.setPropertyMutation(entityId, prefix + prop.name, { operation: 'DELETE' }, [psetName, prop.name]);
      }
    }
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'DELETE_PROPERTY_SET', ...(!ctx.hasPropertyBase() && !besidePredefined && { blind: true as const }),
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName, ...(besidePredefined && { besidePredefined }),
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}
