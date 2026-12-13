/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Property-set read and write overlay operations for `MutablePropertyView`.
 */

import { PropertyValueType, type Property, type PropertySet } from '@ifc-lite/data';
import { editableOwner } from './base-property-sets.js';
import { computeSetClaims, mutatedMembersForInstance } from './same-name-set-claims.js';
import {
  generateMutationId, propertyKey,
  type Mutation, type PropertyMutation, type PropertyValue, type SetOverlaySnapshot,
} from './types.js';

export interface PropertyOverlayContext {
  modelId: string;
  propertyMutations: Map<string, PropertyMutation>;
  propertyKeysByEntity: Map<number, Set<string>>;
  deletedPsets: Set<string>;
  newPsets: Map<number, Map<string, PropertySet>>;
  resolveBaseEntityId: (entityId: number) => number;
  getBasePropertiesForEntity: (entityId: number) => PropertySet[];
  refusePredefinedSet: (entityId: number, psetName: string, action: string, propName?: string, preferOrdinary?: boolean) => void;
  setPropertyMutation: (entityId: number, key: string, mutation: PropertyMutation, target: readonly [string, string]) => void;
  deletePropertyMutation: (entityId: number, key: string) => void;
  captureSetOverlay: (kind: 'property', entityId: number, setName: string) => SetOverlaySnapshot;
  stampSetOverlay: (mutation: Mutation, before: SetOverlaySnapshot) => void;
  pushHistory: (mutation: Mutation) => void;
}

/** Merge base property sets with overlay mutations and newly created property sets. */
export function readPropertiesForEntity(
  ctx: PropertyOverlayContext,
  entityId: number,
  baseProvider?: (baseId: number) => PropertySet[],
): PropertySet[] {
  const result: PropertySet[] = [];
  const seenPsets = new Set<string>();
  const basePsets = baseProvider
    ? baseProvider(ctx.resolveBaseEntityId(entityId))
    : ctx.getBasePropertiesForEntity(entityId);

  const claims = computeSetClaims(basePsets, pset => pset.properties, pset => !pset.predefined);

  for (const pset of basePsets) {
    if (ctx.deletedPsets.has(`${entityId}:${pset.name}`)) continue;
    seenPsets.add(pset.name);

    const mutatedProperties = mutatedMembersForInstance<PropertySet, Property, PropertyMutation, Property>(
      entityId,
      pset,
      pset.properties,
      claims,
      ctx.propertyMutations,
      ctx.propertyKeysByEntity.get(entityId),
      propertyKey,
      (prop, mutation) => ({
        name: prop.name,
        type: mutation.valueType ?? prop.type,
        value: mutation.value ?? null,
        unit: mutation.unit ?? prop.unit,
        ...((mutation.unit === undefined || mutation.unit === prop.unit) && prop.unitSiScale !== undefined ? { unitSiScale: prop.unitSiScale } : {}),
        ...((mutation.unit === undefined || mutation.unit === prop.unit) && prop.unitSiOffset !== undefined ? { unitSiOffset: prop.unitSiOffset } : {}),
        dataType: mutation.dataType ?? prop.dataType,
      }),
      prop => prop,
      (name, mutation) => ({
        name,
        type: mutation.valueType ?? PropertyValueType.String,
        value: mutation.value ?? null,
        unit: mutation.unit,
        dataType: mutation.dataType,
      }),
    );

    if (mutatedProperties.length > 0) {
      result.push({
        name: pset.name,
        globalId: pset.globalId,
        properties: mutatedProperties,
        ...(pset.predefined ? { predefined: true as const } : {}),
      });
    }
  }

  const newPsetsForEntity = ctx.newPsets.get(entityId);
  if (newPsetsForEntity) {
    for (const [psetName, pset] of newPsetsForEntity) {
      if (!seenPsets.has(psetName)) result.push(pset);
    }
  }

  return result;
}

/** Read a single effective property value (overlay override -> newPsets -> base). */
export function readPropertyValue(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  propName: string,
): PropertyValue | null {
  const key = propertyKey(entityId, psetName, propName);
  const mutation = ctx.propertyMutations.get(key);
  if (mutation) {
    return mutation.operation === 'DELETE' ? null : (mutation.value ?? null);
  }

  const newPset = ctx.newPsets.get(entityId)?.get(psetName);
  if (newPset) {
    const prop = newPset.properties.find(p => p.name === propName);
    if (prop) return prop.value;
  }

  const owner = editableOwner(
    ctx.getBasePropertiesForEntity(entityId).filter(pset => pset.name === psetName),
    propName,
  );
  return owner?.properties.find(p => p.name === propName)?.value ?? null;
}

/** Set or create a single property value in the overlay, returning the recorded Mutation. */
export function writePropertyOverlay(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  propName: string,
  value: PropertyValue,
  valueType: PropertyValueType,
  unit: string | undefined,
  skipHistory: boolean,
  dataType: string | undefined,
): Mutation {
  ctx.refusePredefinedSet(entityId, psetName, 'edit', propName, skipHistory);
  const key = propertyKey(entityId, psetName, propName);
  const oldValue = readPropertyValue(ctx, entityId, psetName, propName);
  const prior = ctx.propertyMutations.get(key);
  const oldDataType = prior?.dataType;

  const basePsets = ctx.getBasePropertiesForEntity(entityId);
  const psetExistsInBase = basePsets.some(p => p.name === psetName);
  const psetExistsInNew = ctx.newPsets.get(entityId)?.has(psetName);

  const maskedInSession = ctx.deletedPsets.has(`${entityId}:${psetName}`) || prior?.operation === 'DELETE';
  const propExistedBefore =
    oldValue !== null ||
    (!maskedInSession && basePsets.some(p => p.name === psetName && p.properties.some(prop => prop.name === propName))) ||
    !!ctx.newPsets.get(entityId)?.get(psetName)?.properties.some(p => p.name === propName);

  const newProp = { name: propName, type: valueType, value, unit, dataType };
  if (!psetExistsInBase && !psetExistsInNew) {
    let entityPsets = ctx.newPsets.get(entityId);
    if (!entityPsets) {
      entityPsets = new Map();
      ctx.newPsets.set(entityId, entityPsets);
    }
    entityPsets.set(psetName, { name: psetName, globalId: `new_${generateMutationId()}`, properties: [newProp] });
  } else if (psetExistsInNew) {
    const pset = ctx.newPsets.get(entityId)!.get(psetName)!;
    const existingPropIndex = pset.properties.findIndex(p => p.name === propName);
    if (existingPropIndex >= 0) pset.properties[existingPropIndex] = newProp;
    else pset.properties.push(newProp);
  }

  ctx.setPropertyMutation(entityId, key, {
    operation: 'SET',
    value,
    valueType,
    unit,
    dataType,
  }, [psetName, propName]);

  const mutation: Mutation = {
    id: generateMutationId(),
    type: propExistedBefore ? 'UPDATE_PROPERTY' : 'CREATE_PROPERTY',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
    propName,
    oldValue,
    newValue: value,
    valueType,
    ...(dataType !== undefined ? { dataType } : {}),
    ...(oldDataType !== undefined ? { oldDataType } : {}),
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
): Mutation | null {
  ctx.refusePredefinedSet(entityId, psetName, 'delete from', propName);
  const key = propertyKey(entityId, psetName, propName);
  const oldValue = readPropertyValue(ctx, entityId, psetName, propName);
  const row = skipHistory
    ? undefined
    : editableOwner(readPropertiesForEntity(ctx, entityId).filter(set => set.name === psetName), propName)
      ?.properties.find(prop => prop.name === propName);

  const inNewPset = !!ctx.newPsets.get(entityId)?.get(psetName)?.properties.some(p => p.name === propName);
  if (oldValue === null && !inNewPset) return null;

  const basePsets = ctx.getBasePropertiesForEntity(entityId);
  const propExistsInBase = basePsets.some(
    p => !p.predefined && p.name === psetName && p.properties.some(prop => prop.name === propName),
  );
  if (propExistsInBase) {
    ctx.setPropertyMutation(entityId, key, { operation: 'DELETE' }, [psetName, propName]);
  } else {
    ctx.deletePropertyMutation(entityId, key);
  }

  const entityPsets = ctx.newPsets.get(entityId);
  const newPset = entityPsets?.get(psetName);
  if (entityPsets && newPset) {
    newPset.properties = newPset.properties.filter(p => p.name !== propName);
    if (newPset.properties.length === 0) {
      entityPsets.delete(psetName);
      if (entityPsets.size === 0) ctx.newPsets.delete(entityId);
    }
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'DELETE_PROPERTY',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
    propName,
    oldValue,
    newValue: null,
    valueType: row?.type,
    dataType: row?.dataType,
    unit: row?.unit,
  };

  if (!skipHistory) ctx.pushHistory(mutation);
  return mutation;
}

/** Create a new property set in the overlay and stamp before/after snapshots for undo. */
export function createPropertySetOverlay(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
  properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string }>,
): Mutation {
  ctx.refusePredefinedSet(entityId, psetName, 'replace');
  const before = ctx.captureSetOverlay('property', entityId, psetName);
  let entityPsets = ctx.newPsets.get(entityId);
  if (!entityPsets) {
    entityPsets = new Map();
    ctx.newPsets.set(entityId, entityPsets);
  }

  const pset: PropertySet = {
    name: psetName,
    globalId: `new_${generateMutationId()}`,
    properties: properties.map(p => ({
      name: p.name,
      type: p.type ?? PropertyValueType.String,
      value: p.value,
      unit: p.unit,
      ...(p.dataType !== undefined ? { dataType: p.dataType } : {}),
    })),
  };
  entityPsets.set(psetName, pset);

  for (const prop of properties) {
    const key = propertyKey(entityId, psetName, prop.name);
    ctx.setPropertyMutation(entityId, key, {
      operation: 'SET',
      value: prop.value,
      valueType: prop.type ?? PropertyValueType.String,
      unit: prop.unit,
      ...(prop.dataType !== undefined ? { dataType: prop.dataType } : {}),
    }, [psetName, prop.name]);
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'CREATE_PROPERTY_SET',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
    newValue: properties as unknown as PropertyValue,
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}

/** Delete an entire property set from in-session newPsets and mask any base occurrences. */
export function deletePropertySetOverlay(
  ctx: PropertyOverlayContext,
  entityId: number,
  psetName: string,
): Mutation {
  ctx.refusePredefinedSet(entityId, psetName, 'delete');
  const before = ctx.captureSetOverlay('property', entityId, psetName);

  const entityPsets = ctx.newPsets.get(entityId);
  const inSessionPset = entityPsets?.get(psetName);
  if (entityPsets && inSessionPset) {
    entityPsets.delete(psetName);
    if (entityPsets.size === 0) ctx.newPsets.delete(entityId);
    for (const prop of inSessionPset.properties) {
      ctx.deletePropertyMutation(entityId, propertyKey(entityId, psetName, prop.name));
    }
  }

  for (const pset of ctx.getBasePropertiesForEntity(entityId)) {
    if (pset.name !== psetName) continue;
    ctx.deletedPsets.add(`${entityId}:${psetName}`);
    for (const prop of pset.properties) {
      ctx.setPropertyMutation(entityId, propertyKey(entityId, psetName, prop.name), { operation: 'DELETE' }, [psetName, prop.name]);
    }
  }

  const mutation: Mutation = {
    id: generateMutationId(),
    type: 'DELETE_PROPERTY_SET',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName,
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}
