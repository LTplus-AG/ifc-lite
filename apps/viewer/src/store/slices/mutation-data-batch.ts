/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared single- and batch-write primitives for `mutationSlice`'s data actions
 * (`setProperty`, `deleteProperty`, `setQuantity`, `setAttribute`).
 *
 * Single-element store actions and bulk writers both execute through these
 * helpers so permission gating, `validatePropertyDataType`, view writes, and
 * collaboration mirroring + inverse-replay metadata can never drift. A batch
 * writes directly to the model's `MutablePropertyView` in order and commits
 * history + dirty flag + change-set entries in ONE `recordMutationBatch`
 * store update, then mirrors the recorded edits in order.
 */

import type { Mutation, PropertyValue } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { validatePropertyDataType } from '@ifc-lite/export';
import { canMutateData } from '../mutation-permission.js';
import { mirroredSession, propertyBefore, rememberPublishedEdit } from './mutation-room-history.js';
import type { ViewerState } from '../index.js';

type CollabSession = NonNullable<ViewerState['collabSession']>;
type ValueTypes = { type: PropertyValueType; dataType?: string };

export type DataMirrorEntry =
  | {
      kind: 'property';
      entityId: number;
      psetName: string;
      propName: string;
      value: PropertyValue;
      valueType: PropertyValueType;
      dataType: string | undefined;
      mutation: Mutation;
      session: CollabSession | null;
      previous: ValueTypes | undefined;
    }
  | {
      kind: 'propertyDelete';
      entityId: number;
      psetName: string;
      propName: string;
      mutation: Mutation;
      session: CollabSession | null;
    }
  | {
      kind: 'attribute';
      entityId: number;
      attrName: string;
      value: string;
      oldValue: string | null | undefined;
      mutation: Mutation;
      session: CollabSession | null;
    };

export interface WrittenDataOp {
  mutation: Mutation;
  mirror?: DataMirrorEntry;
}

export function writePropertyOp(
  state: ViewerState,
  modelId: string,
  entityId: number,
  psetName: string,
  propName: string,
  value: PropertyValue,
  valueType: PropertyValueType = PropertyValueType.String,
  dataType?: string,
): WrittenDataOp | null {
  if (!canMutateData(state, modelId)) return null;
  const view = state.getMutationView(modelId);
  if (!view) return null;

  if (dataType !== undefined) {
    if (value !== null && typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      throw new Error('Explicit property declarations require a scalar value');
    }
    const declaration = validatePropertyDataType(value, dataType);
    dataType = declaration.dataType;
    valueType = declaration.valueType;
  }
  const session = mirroredSession(state, modelId);
  const previous = session ? propertyBefore(view, entityId, psetName, propName) : undefined;
  const mutation = view.setProperty(entityId, psetName, propName, value, valueType, undefined, false, dataType);
  return {
    mutation,
    mirror: { kind: 'property', entityId, psetName, propName, value, valueType, dataType, mutation, session, previous },
  };
}

export function deletePropertyOp(
  state: ViewerState,
  modelId: string,
  entityId: number,
  psetName: string,
  propName: string,
): WrittenDataOp | null {
  if (!canMutateData(state, modelId)) return null;
  const view = state.getMutationView(modelId);
  if (!view) return null;

  const mutation = view.deleteProperty(entityId, psetName, propName);
  if (!mutation) return null;
  const session = mirroredSession(state, modelId);
  return {
    mutation,
    mirror: { kind: 'propertyDelete', entityId, psetName, propName, mutation, session },
  };
}

export function writeQuantityOp(
  state: ViewerState,
  modelId: string,
  entityId: number,
  qsetName: string,
  quantName: string,
  value: number,
  quantityType: QuantityType = QuantityType.Count,
  unit?: string,
): WrittenDataOp | null {
  if (!canMutateData(state, modelId)) return null;
  const view = state.getMutationView(modelId);
  if (!view) return null;

  const mutation = view.setQuantity(entityId, qsetName, quantName, value, quantityType, unit);
  return { mutation };
}

export function writeAttributeOp(
  state: ViewerState,
  modelId: string,
  entityId: number,
  attrName: string,
  value: string,
  oldValue?: string | null,
): WrittenDataOp | null {
  if (!canMutateData(state, modelId)) return null;
  const view = state.getMutationView(modelId);
  if (!view) return null;

  const mutation = view.setAttribute(entityId, attrName, value, oldValue ?? undefined);
  const session = mirroredSession(state, modelId);
  return {
    mutation,
    mirror: { kind: 'attribute', entityId, attrName, value, oldValue, mutation, session },
  };
}

export function flushDataMirror(state: ViewerState, modelId: string, entry: DataMirrorEntry): void {
  switch (entry.kind) {
    case 'property':
      state.mirrorPropertyEdit(modelId, entry.entityId, entry.psetName, entry.propName, entry.value, entry.valueType, entry.dataType);
      if (entry.session) rememberPublishedEdit(entry.mutation, entry.session, { forward: { type: entry.valueType, dataType: entry.dataType }, inverse: entry.previous });
      return;
    case 'propertyDelete':
      state.mirrorPropertyDelete(modelId, entry.entityId, entry.psetName, entry.propName);
      if (entry.session) {
        rememberPublishedEdit(entry.mutation, entry.session, entry.mutation.valueType === undefined
          ? {}
          : { inverse: { type: entry.mutation.valueType, dataType: entry.mutation.dataType } });
      }
      return;
    case 'attribute':
      state.mirrorAttributeEdit(modelId, entry.entityId, entry.attrName, entry.value);
      if (entry.session) rememberPublishedEdit(entry.mutation, entry.session, entry.oldValue === undefined ? {} : { attributePrior: entry.oldValue });
      return;
  }
}

export interface DataMutationBatch {
  readonly count: number;
  setProperty(entityId: number, psetName: string, propName: string, value: PropertyValue, valueType?: PropertyValueType, dataType?: string): Mutation | null;
  deleteProperty(entityId: number, psetName: string, propName: string): Mutation | null;
  setQuantity(entityId: number, qsetName: string, quantName: string, value: number, quantityType?: QuantityType, unit?: string): Mutation | null;
  setAttribute(entityId: number, attrName: string, value: string, oldValue?: string | null): Mutation | null;
  /**
   * Commit every collected mutation in ONE store update via `recordMutationBatch`.
   * Pass `batchId: null` to keep one undo step per mutation (no batch tags);
   * pass a string to join an existing batch; omit to start a new single-step batch.
   */
  commit(batchId?: string | null, options?: { mirror?: boolean }): string | null;
}

export function createDataMutationBatch(get: () => ViewerState, modelId: string): DataMutationBatch {
  const mutations: Mutation[] = [];
  const mirrors: DataMirrorEntry[] = [];

  const collect = (op: WrittenDataOp | null): Mutation | null => {
    if (!op) return null;
    mutations.push(op.mutation);
    if (op.mirror) mirrors.push(op.mirror);
    return op.mutation;
  };

  return {
    get count() { return mutations.length; },
    setProperty: (entityId, psetName, propName, value, valueType, dataType) =>
      collect(writePropertyOp(get(), modelId, entityId, psetName, propName, value, valueType, dataType)),
    deleteProperty: (entityId, psetName, propName) =>
      collect(deletePropertyOp(get(), modelId, entityId, psetName, propName)),
    setQuantity: (entityId, qsetName, quantName, value, quantityType, unit) =>
      collect(writeQuantityOp(get(), modelId, entityId, qsetName, quantName, value, quantityType, unit)),
    setAttribute: (entityId, attrName, value, oldValue) =>
      collect(writeAttributeOp(get(), modelId, entityId, attrName, value, oldValue)),
    commit(batchId, options) {
      if (mutations.length === 0) return null;
      const recorded = mutations.splice(0);
      const pendingMirrors = mirrors.splice(0);
      const committedBatchId = get().recordMutationBatch(modelId, recorded, batchId);
      if (options?.mirror !== false && pendingMirrors.length > 0) {
        const state = get();
        const session = mirroredSession(state, modelId);
        const publishAll = () => {
          for (const entry of pendingMirrors) flushDataMirror(state, modelId, entry);
        };
        if (session) session.transact(publishAll);
        else publishAll();
      }
      return committedBatchId;
    },
  };
}
