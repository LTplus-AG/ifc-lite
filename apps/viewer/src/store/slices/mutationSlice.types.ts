/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `MutationSlice` contract: its state and the data, history and reset
 * actions. The geometry actions (move, rotate, split, add, duplicate) are
 * declared in `mutationSlice.geometryTypes.ts`. Implemented by
 * `createMutationSlice` (`mutationSlice.ts`), which re-exports these types
 * and starts from `createMutationSliceState()`.
 */

import type { MutablePropertyView, NewEntity, IfcAttributeValue, StoreEditor } from '@ifc-lite/mutations';
import type { Mutation, ChangeSet, PropertyValue } from '@ifc-lite/mutations';
import type { PropertyValueType, QuantityType } from '@ifc-lite/data';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { AuthoredElement } from './authoredElement.js';
import type { CostUndoMethods } from './mutation-cost-undo.js';
import type { RemovedMeshStash } from './mutation-mesh-stash.js';
import type { MutationGeometryActions } from './mutationSlice.geometryTypes.js';
import type { Refusal } from '@/lib/refusal';
import type { EditPlace } from '@/lib/collab/sent-edits';

/** Tracks georeferencing field mutations per model */
export interface GeorefMutationData {
  projectedCRS?: Partial<ProjectedCRS>;
  mapConversion?: Partial<MapConversion>;
  /** `mapConversion` fields explicitly supplied by the user/caller (e.g. a deliberate 0 height). */
  explicitMapConversion?: readonly (keyof MapConversion)[];
  /** `mapConversion` fields populated by viewer auto-completion or undo residue rather than user entry. */
  implicitMapConversion?: readonly (keyof MapConversion)[];
}

export interface MutationSlice extends CostUndoMethods, MutationGeometryActions {
  // State
  /** Mutation views per model */
  mutationViews: Map<string, MutablePropertyView>;
  /** Per-model StoreEditor caches (created on demand). Keyed by mutation-view modelId. */
  storeEditors: Map<string, StoreEditor>;
  /**
   * Tombstoned overlay entities, keyed by `${modelId}:${expressId}`. Stashed
   * so undo of a `removeEntity` on a freshly-added overlay entity can replay
   * the same NewEntity record back into the view.
   */
  removedNewEntities: Map<string, NewEntity>;
  /**
   * Meshes pruned from `geometryResult` by DELETE_ENTITY / undoing a
   * CREATE_ENTITY, keyed by `${modelId}:${expressId}`. The inverse
   * mutation re-appends them — see `mutation-mesh-stash.ts` (#4925).
   */
  removedMeshes: Map<string, RemovedMeshStash>;
  /** All change sets */
  changeSets: Map<string, ChangeSet>;
  /** Active change set ID */
  activeChangeSetId: string | null;
  /** Undo stack per model */
  undoStacks: Map<string, Mutation[]>;
  /** Redo stack per model */
  redoStacks: Map<string, Mutation[]>;
  /**
   * Maps mutationId → batchId. Mutations created via
   * `setPositionalAttributesBatch` share a single batchId so the
   * undo / redo handlers can pop / push them as one atomic
   * step — important for compound operations like `resizeWall`
   * (4 positional writes) where the user expects one Ctrl+Z to
   * undo the whole resize, not unwind through inconsistent
   * intermediate states.
   *
   * Stored as a side-channel on the slice (vs an extra field on
   * the published `Mutation` interface) so the batching is a
   * viewer-local concern and doesn't ripple through @ifc-lite/
   * mutations consumers.
   */
  mutationBatchTags: Map<string, string>;
  /**
   * Maps mutationId → the mesh translation (metres, renderer axes, before
   * the model's alignment and heading: see `displayedMove`) that
   * accompanied a placement-move mutation (`translateEntity` /
   * `setEntityPosition`). The mutation itself only records the
   * IfcCartesianPoint coordinate change; the rendered mesh moves
   * via a separate `setPendingMeshTranslations` call. Undo / redo
   * of the IFC value alone would leave the 3D mesh stranded at the
   * moved position, so the handlers replay (redo) or negate (undo)
   * the translation recorded here.
   *
   * Side-channel for the same reason as `mutationBatchTags`: keeps
   * the renderer coupling out of the published Mutation interface.
   */
  mutationMeshTranslations: Map<string, { globalId: number; rendererDelta: [number, number, number]; extraGlobalIds?: readonly number[] }>;
  /** Models with unsaved changes */
  dirtyModels: Set<string>;
  /** Version counter to trigger re-renders when mutations change */
  mutationVersion: number;
  /** Georeferencing mutations per model */
  georefMutations: Map<string, GeorefMutationData>;

  // Actions - Georeferencing Mutations
  /** Set a georeferencing field value */
  setGeorefField: (
    modelId: string,
    entity: 'projectedCRS' | 'mapConversion',
    field: string,
    value: string | number,
    oldValue?: string | number
  ) => Refusal | null;
  /** Set multiple georeferencing field values atomically. Returns why nothing was written, or null once it was. */
  setGeorefFields: (
    modelId: string,
    entity: 'projectedCRS' | 'mapConversion',
    fields: Array<{ field: string; value: string | number; oldValue?: string | number; explicit?: boolean }>,
    /** One undo step with other writes made under the same id (the EPSG pick writes the CRS and its conversion). */
    batch?: string,
    /** A CRS pick converts the offsets and scale. Direct unit edits keep the entered offsets. */
    options?: { keepPlace?: boolean },
  ) => Refusal | null;
  /** Get merged georef mutations for a model */
  getGeorefMutations: (modelId: string) => GeorefMutationData | undefined;

  // Actions - Mutation View Management
  /** Get or create mutation view for a model */
  getMutationView: (modelId: string) => MutablePropertyView | null;
  /** Register a mutation view for a model */
  registerMutationView: (modelId: string, view: MutablePropertyView) => void;
  /** Clear one model or a batch of models in one store commit. */
  /** Drop the views and their history. `keepGeoref` keeps georeference edits (outside the view) unsaved and undoable. */
  clearMutationView: (modelId: string | readonly string[], options?: { keepGeoref?: boolean }) => void;
  /** Exchange a room model's data through `install`, keeping the edits the room does not hold. Names those that went. */
  rebuildRoomModel: (modelId: string, install: () => void) => string[];

  // Actions - Property Mutations
  /** Set a property value */
  setProperty: (
    modelId: string,
    entityId: number,
    psetName: string,
    propName: string,
    value: PropertyValue,
    valueType?: PropertyValueType, dataType?: string
  ) => Mutation | null;
  /** Delete a property */
  deleteProperty: (
    modelId: string,
    entityId: number,
    psetName: string,
    propName: string
  ) => Mutation | null;
  /** Create a new property set */
  createPropertySet: (
    modelId: string,
    entityId: number,
    psetName: string,
    properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType }>
  ) => Mutation | null;
  /** Delete a property set */
  deletePropertySet: (
    modelId: string,
    entityId: number,
    psetName: string
  ) => Mutation | null;

  // Actions - Quantity Mutations
  /** Set a quantity value */
  setQuantity: (
    modelId: string,
    entityId: number,
    qsetName: string,
    quantName: string,
    value: number,
    quantityType?: QuantityType,
    unit?: string
  ) => Mutation | null;
  /** Create a new quantity set */
  createQuantitySet: (
    modelId: string,
    entityId: number,
    qsetName: string,
    quantities: Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>
  ) => Mutation | null;

  // Actions - Attribute Mutations
  /** Set an entity attribute value */
  setAttribute: (
    modelId: string,
    entityId: number,
    attrName: string,
    value: string,
    /** The value before the edit, which undo restores (null: it was unset); omitted when the caller does not know it. */
    oldValue?: string | null
  ) => Mutation | null;

  /**
   * Reassign an entity's IFC class in place ("retype"). The expressId is
   * unchanged, so geometry / placement / representation and every IfcRel*
   * reference carry over; the exporter re-lays-out attributes against the
   * target class. Materializes on STEP export. Returns the recorded mutation.
   */
  setEntityType: (
    modelId: string,
    entityId: number,
    newType: string,
    predefinedType?: string | null
  ) => Mutation | null;

  // Actions - Store-Level Mutations (raw STEP entity edits)
  /**
   * Edit a positional STEP argument by zero-based index. Used by the Raw
   * STEP editor for non-IfcRoot entities (profile dimensions, cartesian
   * point coords, etc.) where the attribute has no symbolic name.
   */
  setPositionalAttribute: (
    modelId: string,
    entityId: number,
    index: number,
    value: IfcAttributeValue
  ) => Mutation | null;
  /**
   * Atomic batch of positional writes — undo / redo treat the
   * whole list as one operation. Each entry produces a primitive
   * `UPDATE_POSITIONAL_ATTRIBUTE` mutation under the hood (same
   * shape as `setPositionalAttribute` so the undo handler stays
   * uniform), but all entries share a batchId via
   * `mutationBatchTags` so a single Ctrl+Z reverts the entire
   * batch.
   *
   * Used by compound operations like `resizeWall` (4 coordinated
   * positional writes) so the user doesn't have to press Ctrl+Z
   * four times to undo one resize. Returns the batchId so callers
   * can correlate; empty input is a no-op (returns null). Pass `batchId`
   * to extend an earlier batch instead of starting one.
   */
  setPositionalAttributesBatch: (
    modelId: string,
    updates: Array<{ entityId: number; index: number; value: IfcAttributeValue }>,
    batchId?: string,
  ) => string | null;
  /**
   * Run `action`, which edits many elements, with one store update instead of
   * one per edit. It has to be synchronous and edit through `setProperty`,
   * `deleteProperty`, `setQuantity` and `setAttribute` only: other actions
   * enter history at once, ahead of the edits waiting here. A transaction or
   * another `editTogether` inside it throws before it writes. Register the
   * models' mutation views before it: a view's first use updates the store.
   * Undo steps stay as they are; `tagMutationBatch` joins them.
   */
  editTogether: <T>(action: () => T) => T;
  /** Tag already-recorded mutations as one undo batch (SDK `bim.mutate.batch`). */
  tagMutationBatch: (mutationIds: readonly string[], batchId: string) => void;
  /**
   * Record mutations a bulk writer already applied to the model's view
   * (Bulk editor, CSV import) as ONE undo step: one batch id, redo cleared,
   * model marked dirty, one store update. Returns the batch id (null if empty); pass it back for a later chunk.
   */
  recordMutationBatch: (modelId: string, mutations: readonly Mutation[], batchId?: string) => string | null;
  /**
   * Tombstone an entity (existing source entity) or forget it (overlay-only).
   * Returns true if the entity was known to the store or overlay.
   */
  removeEntity: (modelId: string, expressId: number, opts?: { mirror?: boolean }) => boolean;
  /**
   * Book an element another writer (the SDK `bim.store.add*` adapter) has
   * already built into the overlay: spatial tree, 3D mesh, undo entry, dirty
   * flag and `mutationVersion` — everything `addColumn` & co. do after their
   * builder runs, minus collab mirroring, which that writer owns.
   */
  recordAuthoredElement: (modelId: string, storeyExpressId: number, entityId: number, element: AuthoredElement, options?: { historyRecorded?: boolean }) => void;
  /**
   * Book a removal another writer (the SDK `bim.store.removeEntity` adapter)
   * already applied: prune the mesh, stash the overlay record for undo, push
   * the undo entry. Collab mirroring stays with that writer.
   */
  recordEntityRemoval: (modelId: string, expressId: number, overlayRecord: NewEntity | null | undefined, historyRecorded?: boolean) => void;

  // Actions - Undo/Redo
  /** Undo last mutation for a model */
  undo: (modelId: string) => void;
  /** Redo last undone mutation for a model */
  redo: (modelId: string) => void;
  /** Check if undo is available */
  canUndo: (modelId: string) => boolean;
  /** Check if redo is available */
  canRedo: (modelId: string) => boolean;
  /** Clears history for a peer-edited entity (#5223): only what wrote the value at `place`, when the peer changed one (#14874). */ invalidateHistoryForEntity: (modelId: string, entityId: number, place?: EditPlace) => void;

  // Actions - Change Sets
  /** Create a new change set */
  createChangeSet: (name: string) => string;
  /** Get active change set */
  getActiveChangeSet: () => ChangeSet | null;
  /** Set the change set new edits land in (null: the next edit starts "Unsaved changes"). */
  setActiveChangeSet: (id: string | null) => void;
  /** Export change set as JSON */
  exportChangeSet: (id: string) => string | null;
  /** Rename a change set. */
  renameChangeSet: (id: string, name: string) => void;
  /** Drop a change set (the edits stay in the model); clears it as the active set. */
  deleteChangeSet: (id: string) => void;
  /** Add a change set from an exported file. Returns its id, or null when the text is not a change set. */
  importChangeSet: (json: string) => string | null;

  // Actions - Query
  /** Check if a model has unsaved changes */
  hasChanges: (modelId: string) => boolean;
  /** Get all mutations for a model */
  getMutationsForModel: (modelId: string) => Mutation[];
  /** Get count of modified entities across all models */
  getModifiedEntityCount: () => number;

  // Actions - Reset
  /** Clear all mutations for a model */
  clearMutations: (modelId: string) => void;
  /** Clear all mutations */
  clearAllMutations: () => void;
  /** Manually bump mutation version (for bulk operations that bypass store) */
  bumpMutationVersion: () => void;
  /**
   * Mark models as having unsaved changes, and bump the mutation version, in
   * ONE update.
   *
   * For bulk writers that go straight to a model's `MutablePropertyView`
   * (zone write-back, #2508). Those cannot drive the per-mutation actions
   * above: each of them copies the model's whole undo stack, so calling one
   * per element is quadratic. `bumpMutationVersion` alone is not enough  - 
   * without the dirty flag the model reports no unsaved changes while its
   * overlay holds thousands of them.
   */
  markModelsDirty: (modelIds: readonly string[]) => void;
}

/** The slice's own state, without its actions. */
type MutationSliceState = Pick<MutationSlice,
  | 'mutationViews' | 'storeEditors' | 'removedNewEntities' | 'removedMeshes'
  | 'changeSets' | 'activeChangeSetId' | 'undoStacks' | 'redoStacks'
  | 'mutationBatchTags' | 'mutationMeshTranslations' | 'dirtyModels'
  | 'mutationVersion' | 'georefMutations'>;

/** Fresh initial state for `createMutationSlice`: empty history, nothing dirty, version 0. */
export function createMutationSliceState(): MutationSliceState {
  return {
    mutationViews: new Map(),
    storeEditors: new Map(),
    removedNewEntities: new Map(),
    removedMeshes: new Map(),
    changeSets: new Map(),
    activeChangeSetId: null,
    undoStacks: new Map(),
    redoStacks: new Map(),
    mutationBatchTags: new Map(),
    mutationMeshTranslations: new Map(),
    dirtyModels: new Set(),
    mutationVersion: 0,
    georefMutations: new Map(),
  };
}
