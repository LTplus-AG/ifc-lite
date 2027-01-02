/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { DetachedSet } from './detached-sets.js';
import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import type { AttributeMutation, EntityTypeMutation, IfcAttributeValue, Mutation, NewEntity, PropertyMutation, QuantityMutation } from './types.js';

export type PropertySnapshotRow = [number, string, string, PropertyMutation];
export type QuantitySnapshotRow = [number, string, string, QuantityMutation];

/** Package-owned rows retained when a created entity is deleted, for undo. */
export interface ForgottenEntityOverlayV1 {
  properties: PropertySnapshotRow[];
  quantities: QuantitySnapshotRow[];
  attributes: Array<[number, string, AttributeMutation]>;
  positional: Array<[number, IfcAttributeValue]>;
  retype: EntityTypeMutation | null;
  createdSets: { property: PropertySet[]; quantity: QuantitySet[] };
  detachedSets?: DetachedSet[];
  deletedSets: { property: string[]; quantity: string[] };
  /** Creation body stashed at deletion for copy-on-write isolation (#15403).
   * Older V1 snapshot DTOs omit this field and still load cleanly, though they
   * cannot recover an absent creation body from `CREATE_ENTITY` alone. */
  createdEntity?: NewEntity;
  journal: Mutation[];
}

/** Host-owned undo state. GPU resources and Revert registries are excluded. */
export interface OverlaySnapshotHistory {
  undo: string[];
  redo: string[];
  groups: Array<[string, string]>;
  parked: NewEntity[];
}

/** Stable logical rows; private map keys and derived indices are not persisted. */
export interface OverlaySnapshotV1 {
  format: 'ifc-lite/overlay-snapshot';
  version: 1;
  source: { contentHash: string; schema?: string };
  createdAt: string;
  /** First unallocated EXPRESS ID (the public allocator cursor). */
  nextExpressId: number;
  state: {
    /** Attribute rows are the live overlay, including independent edits that can overlap after a retype. */
    attributeRows?: 'effective';
    /** Older V1 writers could lose a renamed member's row or its copied SI metadata. */
    propertyRows?: 'aligned';
    properties: PropertySnapshotRow[];
    quantities: QuantitySnapshotRow[];
    attributes: Array<[number, string, AttributeMutation]>;
    positional: Array<[number, number, IfcAttributeValue]>;
    retypes: Array<[number, EntityTypeMutation]>;
    createdSets: { property: Array<[number, PropertySet]>; quantity: Array<[number, QuantitySet]> };
    detachedSets?: Array<[number, DetachedSet]>;
    deletedSets: { property: Array<[number, string]>; quantity: Array<[number, string]> };
    deletedSetRecords?: { property: Array<[number, string, number[]]>; quantity: Array<[number, string, number[]]> };
    createdEntities: NewEntity[];
    /** Places in creation order (EXPRESS id, position) of created or forgotten
     * entities, where they differ from the id. Merged records get negative ones.
     * An older version ignores the list, and drops it when it saves the state. */
    creationPositions?: Array<[number, number]>;
    blindPropertyEntities?: number[];
    tombstones: number[];
    aliases: Array<[number, number]>;
    forgotten: Array<{ expressId: number; rows: ForgottenEntityOverlayV1 | null }>;
  };
  journal: Mutation[];
  history?: OverlaySnapshotHistory;
}

export interface OverlaySnapshotOptions {
  /** Digest of ALL source bytes, computed by the caller; sampled cache keys are unsuitable. */
  sourceContentHash: string;
  schema?: string;
  history?: OverlaySnapshotHistory;
}
export interface OverlayRestoreOptions {
  sourceContentHash: string;
  replace?: boolean;
  /** UTF-8 input limit, checked before JSON.parse; defaults to 64 MiB. */
  maxBytes?: number;
}
export interface OverlayRestoreResult {
  history?: OverlaySnapshotHistory;
  historyDroppedReason?: string;
}
