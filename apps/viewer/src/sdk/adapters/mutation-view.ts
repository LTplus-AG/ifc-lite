/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createModelMutationView } from '@/utils/model-mutation-view';
import { recordSchemaOf } from '@ifc-lite/data';
import { namedEditsAfterClassChange, type MutablePropertyView } from '@ifc-lite/mutations';
import { getAttributeNamesForSchema, normalizeIfcTypeName } from '@ifc-lite/parser';
import type { EntityAttributeData, EntityData } from '@ifc-lite/sdk';
import { getModelForRef, normalizeMutationModelId, LEGACY_MUTATION_MODEL_ID } from './model-compat.js';
import type { StoreApi } from './types.js';

export { LEGACY_MUTATION_MODEL_ID };

export { isLegacyMutationRef, normalizeMutationModelId } from './model-compat.js';

export function getMutationViewForModel(store: Pick<StoreApi, 'getState'>, modelId: string): MutablePropertyView | null {
  const state = store.getState();
  return state.getMutationView?.(normalizeMutationModelId(state, modelId)) ?? null;
}

export function getOrCreateMutationView(store: StoreApi, modelId: string): MutablePropertyView | null {
  const state = store.getState();
  const normalizedModelId = normalizeMutationModelId(state, modelId);
  const existing = state.getMutationView?.(normalizedModelId);
  if (existing) return existing;

  const model = getModelForRef(state, modelId);
  const dataStore = model?.ifcDataStore;
  if (!dataStore) return null;

  const mutationView = createModelMutationView(dataStore, normalizedModelId);

  state.registerMutationView?.(normalizedModelId, mutationView);
  return mutationView;
}

export function applyAttributeMutationsToEntityData(
  store: StoreApi,
  modelId: string,
  expressId: number,
  data: EntityData,
): EntityData {
  const mutationView = getMutationViewForModel(store, modelId);
  if (!mutationView) return data;

  const mutations = mutationView.getAttributeMutationsForEntity(expressId);
  const positional = mutationView.getPositionalMutationsForEntity(expressId);
  const typeEdit = mutationView.getEntityTypeMutation(expressId);
  const retype = typeEdit?.newType;
  if (mutations.length === 0 && !positional?.size && !retype) return data;

  // A queued retype is the entity's class for every read, and names its slots.
  const next = { ...data, type: retype ? normalizeIfcTypeName(retype) : data.type };
  const state = store.getState();
  const dataStore = getModelForRef(state, modelId)?.ifcDataStore;
  const recordSchema = dataStore ? recordSchemaOf(dataStore) : undefined;
  for (const mutation of namedEditsAfterClassChange(mutations, typeEdit, recordSchema)) {
    switch (mutation.name) {
      case 'GlobalId':
        next.globalId = mutation.value;
        break;
      case 'Name':
        next.name = mutation.value;
        break;
      case 'Description':
        next.description = mutation.value;
        break;
      case 'ObjectType':
        next.objectType = mutation.value;
        break;
    }
  }
  if (dataStore && (positional || retype)) {
    // Positional slots are named by the EFFECTIVE class (a queued retype wins
    // over the stored type), exactly as export lays them out.
    const exactType = retype ?? (dataStore.entities.getTypeName(expressId) || data.type);
    const names = getAttributeNamesForSchema(exactType, recordSchema);
    // A retype re-lays the record out by name: a header slot the effective
    // class does not declare is gone from the saved file, so it is gone here.
    if (retype && names.length > 0 && !names.includes('ObjectType')) next.objectType = '';
    for (const [index, value] of positional ?? []) {
      const literal = value !== null && typeof value === 'object' && 'literal' in value && typeof value.literal === 'string'
        ? value.literal : null;
      const trimmed = typeof value === 'string' ? value.trim() : '';
      const unset = literal === null && (value == null || trimmed === '' || trimmed === '$' || trimmed === '*');
      const text = literal !== null ? literal : unset ? '' : typeof value === 'string'
        ? trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")
          ? trimmed.slice(1, -1).replace(/''/g, "'")
          : trimmed
        : null;
      if (text === null) continue;
      if (names[index] === 'GlobalId') next.globalId = text;
      else if (names[index] === 'Name') next.name = text;
      else if (names[index] === 'Description') next.description = text;
      else if (names[index] === 'ObjectType') next.objectType = text;
    }
  }
  return next;
}

export function mergeAttributeMutations(
  baseAttributes: EntityAttributeData[],
  store: StoreApi,
  modelId: string,
  expressId: number,
): EntityAttributeData[] {
  const mutationView = getMutationViewForModel(store, modelId);
  if (!mutationView) return baseAttributes;

  const dataStore = getModelForRef(store.getState(), modelId)?.ifcDataStore;
  const mutations = namedEditsAfterClassChange(
    mutationView.getAttributeMutationsForEntity(expressId), mutationView.getEntityTypeMutation?.(expressId),
    dataStore ? recordSchemaOf(dataStore) : undefined,
  );
  if (mutations.length === 0) return baseAttributes;

  const merged = new Map<string, string | number | boolean>();
  for (const attr of baseAttributes) {
    merged.set(attr.name, attr.value);
  }
  for (const mutation of mutations) {
    merged.set(mutation.name, mutation.value);
  }

  return [...merged.entries()].map(([name, value]) => ({ name, value }));
}
